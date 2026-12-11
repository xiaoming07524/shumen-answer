/* =========================================================================
 * background.js — MV3 service worker
 * 负责：题库 / 缓存 / 必应搜索 / OpenAI 兼容接口调用 / 统计
 * ========================================================================= */
importScripts('lib/core.js');

const STORE_SETTINGS = 'aa_settings_v1';
const STORE_BANK = 'aa_bank_v1';
const STORE_CACHE = 'aa_cache_v1';
const STORE_STATS = 'aa_stats_v1';
const STORE_DUAL_AUTO = 'aa_dual_auto_v1';

const DEFAULT_SETTINGS = {
  mode: 'auto', // auto | ai | search | bank
  ai: {
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: '',
    model: 'deepseek-chat',
    temperature: 0,
    timeout: 45000,
    useSearch: true,
    jsonMode: true
  },
  aiB: {
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: '',
    model: 'deepseek-chat',
    temperature: 0,
    timeout: 45000,
    jsonMode: true
  },
  dual: { enabled: true },
  search: { enabled: true, limit: 8, timeout: 15000 },
  behavior: {
    concurrency: 3,
    autoFill: true,
    skipAnswered: true,
    overwrite: false,
    autoSubmit: false,
    autoSubmitDelay: 8,
    saveToBank: true,
    cache: true,
    cacheDays: 30
  },
  panel: { collapsed: false }
};

const MAX_BANK = 3000;
const MAX_CACHE = 1500;

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function mergeSettings(base, extra) {
  const out = clone(base || DEFAULT_SETTINGS);
  if (!extra || typeof extra !== 'object') return out;
  Object.keys(extra).forEach(function (key) {
    const val = extra[key];
    if (val && typeof val === 'object' && !Array.isArray(val) && out[key] && typeof out[key] === 'object') {
      out[key] = Object.assign({}, out[key], val);
    } else if (val !== undefined) {
      out[key] = val;
    }
  });
  return out;
}

async function getSettings() {
  try {
    const data = await chrome.storage.local.get([STORE_SETTINGS, STORE_DUAL_AUTO]);
    const settings = mergeSettings(DEFAULT_SETTINGS, data[STORE_SETTINGS]);
    if (!data[STORE_DUAL_AUTO]) {
      // 1.0.5 起默认自动勾选双模型；只迁移一次，之后尊重用户手动关闭
      if (!settings.dual || typeof settings.dual !== 'object') settings.dual = { enabled: true };
      else settings.dual.enabled = true;
      await chrome.storage.local.set({
        [STORE_SETTINGS]: settings,
        [STORE_DUAL_AUTO]: true
      });
    }
    return settings;
  } catch (e) {
    return clone(DEFAULT_SETTINGS);
  }
}

async function saveSettings(settings) {
  await chrome.storage.local.set({ [STORE_SETTINGS]: settings });
}

/* ------------------------------- 题库与缓存 ------------------------------- */

let bankMem = null;
let cacheMem = null;
let cacheTimer = null;

async function getBank() {
  if (bankMem) return bankMem;
  const data = await chrome.storage.local.get(STORE_BANK);
  bankMem = Array.isArray(data[STORE_BANK]) ? data[STORE_BANK] : [];
  return bankMem;
}

async function setBank(bank) {
  bankMem = Array.isArray(bank) ? bank.slice(0, MAX_BANK) : [];
  await chrome.storage.local.set({ [STORE_BANK]: bankMem });
}

async function addToBank(q, result) {
  try {
    if (!result || result.confidence < 0.5) return;
    const bank = await getBank();
    const hash = AA.questionHash(q);
    if (bank.some(function (it) { return it.hash === hash; })) return;
    bank.unshift({
      hash: hash,
      type: q.type,
      stem: q.stem,
      options: (q.options || []).map(function (o) { return { key: o.key, text: o.text }; }),
      answer: result.answer,
      confidence: result.confidence,
      source: result.source,
      updatedAt: Date.now()
    });
    await setBank(bank.slice(0, MAX_BANK));
  } catch (e) {
    console.warn('[AA] addToBank failed', e);
  }
}

async function getCache() {
  if (cacheMem) return cacheMem;
  const data = await chrome.storage.local.get(STORE_CACHE);
  cacheMem = data[STORE_CACHE] && typeof data[STORE_CACHE] === 'object' ? data[STORE_CACHE] : {};
  return cacheMem;
}

function scheduleCacheSave() {
  if (cacheTimer) clearTimeout(cacheTimer);
  cacheTimer = setTimeout(async function () {
    cacheTimer = null;
    try {
      if (cacheMem) await chrome.storage.local.set({ [STORE_CACHE]: cacheMem });
    } catch (e) { /* ignore */ }
  }, 600);
}

async function pruneCache(settings) {
  const cache = await getCache();
  const now = Date.now();
  const days = Math.max(1, Number(settings.behavior.cacheDays) || 30);
  const ttl = days * 86400000;
  const keys = Object.keys(cache);
  let changed = false;
  keys.forEach(function (k) {
    if (!cache[k] || now - cache[k].ts > ttl) {
      delete cache[k];
      changed = true;
    }
  });
  const remain = Object.keys(cache);
  if (remain.length > MAX_CACHE) {
    remain.sort(function (a, b) { return (cache[b].ts || 0) - (cache[a].ts || 0); });
    remain.slice(MAX_CACHE).forEach(function (k) { delete cache[k]; });
    changed = true;
  }
  if (changed) scheduleCacheSave();
}

/* --------------------------------- 统计 --------------------------------- */

function todayKey() {
  const d = new Date();
  return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
}

async function bumpStats(patch) {
  try {
    const data = await chrome.storage.local.get(STORE_STATS);
    const stats = Object.assign(
      { solved: 0, ai: 0, search: 0, cache: 0, errors: 0, today: 0, day: todayKey(), lastAt: 0 },
      data[STORE_STATS] || {}
    );
    if (stats.day !== todayKey()) {
      stats.day = todayKey();
      stats.today = 0;
    }
    Object.keys(patch || {}).forEach(function (k) {
      stats[k] = (Number(stats[k]) || 0) + patch[k];
    });
    stats.lastAt = Date.now();
    await chrome.storage.local.set({ [STORE_STATS]: stats });
  } catch (e) { /* ignore */ }
}

/* --------------------------------- 网络 --------------------------------- */

async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(function () { controller.abort(); }, timeoutMs);
  try {
    return await fetch(url, Object.assign({}, options, { signal: controller.signal }));
  } finally {
    clearTimeout(timer);
  }
}

function friendlyNetworkError(err) {
  if (!err) return '未知错误';
  if (err.name === 'AbortError') return '请求超时';
  const msg = String(err.message || err);
  if (/Failed to fetch|NetworkError|ENOTFOUND|ECONNREFUSED/i.test(msg)) return '网络连接失败';
  return msg;
}

async function searchWeb(q, settings, queriesOverride) {
  if (!settings.search.enabled) return { snippets: [], queries: [], warning: '搜索已关闭' };
  const queries = queriesOverride || AA.buildSearchQueries(q);
  const snippets = [];
  const seen = new Set();
  const errors = [];
  const limit = Math.max(2, Math.min(12, Number(settings.search.limit) || 8));
  const timeout = Math.max(5000, Math.min(30000, Number(settings.search.timeout) || 15000));

  for (let i = 0; i < Math.min(queries.length, 2); i++) {
    const query = queries[i];
    const url = 'https://cn.bing.com/search?q=' + encodeURIComponent(query) +
      '&format=rss&mkt=zh-CN&setlang=zh-CN';
    try {
      const res = await fetchWithTimeout(url, {
        method: 'GET',
        credentials: 'omit',
        headers: {
          'Accept': 'application/rss+xml, application/xml, text/xml, */*',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.6'
        }
      }, timeout);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const xml = await res.text();
      const items = AA.parseBingRss(xml);
      items.forEach(function (it) {
        const key = (it.link || '') + '|' + it.title;
        if (seen.has(key)) return;
        seen.add(key);
        snippets.push(it);
      });
    } catch (e) {
      errors.push(friendlyNetworkError(e));
    }
  }

  return {
    snippets: snippets.slice(0, limit),
    queries: queries,
    warning: snippets.length ? '' : (errors[0] || '没有搜到相关内容')
  };
}

/* --------------------------------- AI --------------------------------- */

function buildMessages(q, snippets) {
  const type = Number(q.type) || 1;
  const options = (q.options || []).map(function (o) {
    return String(o.key).toUpperCase() + '. ' + AA.stripHtml(o.text).replace(/\s+/g, ' ').trim();
  }).join('\n');

  let task = '';
  let shape = '';
  if (type === 1) {
    task = '这是单选题，请从选项中选出唯一正确答案。answer 填选项字母，例如 "A"。';
    shape = '{"answer":"A","confidence":0.95,"reason":"简要依据"}';
  } else if (type === 2) {
    task = '这是多选题，请选出所有正确选项。answer 填字母串（按字母顺序，不要分隔符），例如 "AC"。';
    shape = '{"answer":"AC","confidence":0.9,"reason":"简要依据"}';
  } else if (type === 3) {
    task = '这是填空题，共 ' + (q.blanks || 1) + ' 个空。answers 必须是数组，按空的顺序每项一个答案，不要带“第1空”等前缀。';
    shape = '{"answers":["答案1","答案2"],"confidence":0.9,"reason":"简要依据"}';
  } else {
    task = '这是简答题，请给出条理清晰、可直接提交的答案，控制在 300 字以内。answer 填答案正文。';
    shape = '{"answer":"答案正文","confidence":0.85,"reason":"简要依据"}';
  }

  let ref = '';
  if (snippets && snippets.length) {
    ref = '\n\n以下是网络搜索结果，只能作为参考，可能与题目无关；如与题目矛盾，以你的知识为准：\n' +
      snippets.slice(0, 5).map(function (s, i) {
        return '[' + (i + 1) + '] ' + AA.truncate(s.title, 80) + '：' + AA.truncate(s.snippet, 260);
      }).join('\n');
  }

  const user = [
    '题型：' + AA.typeName(type),
    '题目：' + AA.stripHtml(q.stem).replace(/\s+/g, ' ').trim(),
    options ? '选项：\n' + options : '',
    '',
    task,
    '要求：只输出一个 JSON 对象，不要 Markdown、不要解释文字。格式：' + shape,
    '不确定时请给出最佳猜测，并把 confidence 降到 0.6 以下；不要编造不存在的选项字母。',
    ref
  ].filter(Boolean).join('\n');

  return [
    {
      role: 'system',
      content: '你是一名严谨的答题助手，擅长根据题目与选项给出准确答案。你只输出 JSON，不输出任何其他内容。'
    },
    { role: 'user', content: user }
  ];
}

async function callChat(ai, messages, maxTokens) {
  const base = String(ai.baseUrl || '').trim().replace(/\/+$/, '');
  if (!base) throw new Error('未填写 API 地址');
  const endpoint = /\/chat\/completions$/.test(base) ? base : base + '/chat/completions';
  const timeout = Math.max(8000, Math.min(120000, Number(ai.timeout) || 45000));

  const body = {
    model: ai.model || 'deepseek-chat',
    messages: messages,
    temperature: Number(ai.temperature) || 0,
    max_tokens: maxTokens || 900,
    stream: false
  };
  if (ai.jsonMode) body.response_format = { type: 'json_object' };

  async function doFetch(payload) {
    return fetchWithTimeout(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + (ai.apiKey || '')
      },
      body: JSON.stringify(payload)
    }, timeout);
  }

  let res = await doFetch(body);
  if (!res.ok && body.response_format && (res.status === 400 || res.status === 422)) {
    // 部分兼容接口不支持 response_format，去掉后重试一次
    delete body.response_format;
    res = await doFetch(body);
  }

  if (!res.ok) {
    let detail = '';
    try {
      const txt = await res.text();
      const json = JSON.parse(txt);
      detail = (json.error && (json.error.message || json.error.type)) || json.message || txt.slice(0, 200);
    } catch (e) { /* ignore */ }
    const map = {
      401: 'API Key 无效或已过期',
      403: '没有访问该模型的权限',
      404: '接口地址或模型名不正确',
      402: '账户余额不足',
      429: '请求过于频繁（429），请降低并发或稍后再试',
      500: 'AI 服务内部错误',
      502: 'AI 服务网关错误',
      503: 'AI 服务暂不可用'
    };
    const msg = map[res.status] || ('AI 接口返回 HTTP ' + res.status);
    throw new Error(msg + (detail ? '：' + AA.truncate(detail, 160) : ''));
  }

  const data = await res.json();
  const choice = data && data.choices && data.choices[0];
  const content = choice && choice.message && (choice.message.content || choice.message.reasoning_content);
  if (!content) throw new Error('AI 返回内容为空');
  return { content: content, finish: choice.finish_reason || '' };
}

async function solveWithAI(q, snippets, settings, aiConfig) {
  const ai = aiConfig || settings.ai;
  if (!ai.apiKey) throw new Error('尚未配置 AI API Key');
  const messages = buildMessages(q, snippets);
  let out = await callChat(ai, messages, q.type === 4 ? 1200 : 700);

  if (out.finish === 'length') {
    out = await callChat(ai, messages, 1600);
  }

  let parsed = AA.parseAIJson(out.content);
  if (!parsed) {
    const repair = messages.concat([
      { role: 'assistant', content: out.content.slice(0, 1200) },
      { role: 'user', content: '上面的回答不是合法 JSON。请只输出题目要求的 JSON 对象，不要任何其他文字。' }
    ]);
    const second = await callChat(ai, repair, 700);
    parsed = AA.parseAIJson(second.content);
  }
  if (!parsed) throw new Error('AI 返回格式无法解析');

  const result = AA.validateAnswer(q, parsed);
  if (!result) throw new Error('AI 返回的答案与题目不匹配（选项字母或空数不对）');
  result.source = 'AI';
  return result;
}

/** 两个模型并行作答，再比较结果 */
async function solveDualAI(q, snippets, settings) {
  const configs = [
    { label: 'A', labelName: '模型A', ai: settings.ai },
    { label: 'B', labelName: '模型B', ai: settings.aiB }
  ];

  const models = await Promise.all(configs.map(function (cfg) {
    return solveWithAI(q, snippets, settings, cfg.ai).then(function (r) {
      return {
        ok: true,
        label: cfg.label,
        labelName: cfg.labelName,
        model: cfg.ai.model,
        answer: r.answer,
        confidence: r.confidence,
        reason: r.reason || ''
      };
    }).catch(function (e) {
      return {
        ok: false,
        label: cfg.label,
        labelName: cfg.labelName,
        model: cfg.ai.model,
        error: (e && e.message) ? e.message : String(e)
      };
    });
  }));

  const good = models.filter(function (m) { return m.ok; });

  if (good.length === 2) {
    const a = good[0];
    const b = good[1];
    if (AA.answersEqual(q, a, b)) {
      const better = AA.pickBetterAnswer(q, a, b);
      return {
        agreed: true,
        answer: better.answer,
        confidence: Math.min(Number(a.confidence) || 0, Number(b.confidence) || 0) || 0.7,
        source: 'dual',
        sourceName: '双模型一致',
        reason: '模型A与模型B答案一致',
        models: models
      };
    }
    return {
      conflict: true,
      agreed: false,
      answer: null,
      source: 'dual-conflict',
      sourceName: '答案不一致',
      reason: '两个模型答案不一致，请选择一个',
      models: models
    };
  }

  if (good.length === 1) {
    const one = good[0];
    const failed = models.filter(function (m) { return !m.ok; })[0];
    return {
      single: true,
      agreed: false,
      answer: one.answer,
      confidence: one.confidence,
      source: 'dual-single',
      sourceName: '仅一个模型',
      reason: one.reason || '',
      warning: failed.labelName + '失败：' + (failed.error || '未知错误'),
      models: models
    };
  }

  throw new Error('两个模型都失败：' + models.map(function (m) {
    return m.labelName + ' ' + (m.error || '未知错误');
  }).join('；'));
}

/* --------------------------------- 解题 --------------------------------- */

function sourceName(src) {
  return ({ platform: '平台', bank: '题库', cache: '缓存', ai: 'AI', search: '搜索' })[src] || src;
}

async function solveOne(q, override) {
  const settings = mergeSettings(DEFAULT_SETTINGS, await getSettings());
  if (override) Object.assign(settings, override);
  const behavior = settings.behavior;
  const hash = AA.questionHash(q);

  // 1. 页面数据里直接带正确答案
  if (q.platformAnswer) {
    const v = AA.validateAnswer(q, q.platformAnswer);
    if (v) {
      return {
        ok: true,
        answer: v.answer,
        confidence: 0.99,
        source: 'platform',
        sourceName: '平台',
        reason: '题目数据中自带答案'
      };
    }
  }

  // 2. 缓存
  if (behavior.cache) {
    await pruneCache(settings);
    const cache = await getCache();
    const hit = cache[hash];
    if (hit && Date.now() - hit.ts < (Number(behavior.cacheDays) || 30) * 86400000) {
      const v = AA.validateAnswer(q, hit);
      if (v) {
        await bumpStats({ solved: 1, cache: 1, today: 1 });
        return {
          ok: true,
          answer: v.answer,
          confidence: v.confidence,
          source: 'cache',
          sourceName: hit.models ? '缓存 · 双模型' : '缓存',
          reason: hit.reason || '本地缓存',
          models: Array.isArray(hit.models) ? hit.models : [],
          agreed: !!(hit.models && hit.models.length >= 2)
        };
      }
    }
  }

  // 3. 本地题库
  const bank = await getBank();
  const bankHit = AA.matchBank(bank, q);
  if (bankHit) {
    const v = AA.validateAnswer(q, bankHit.item);
    if (v) {
      await bumpStats({ solved: 1, today: 1 });
      return {
        ok: true,
        answer: v.answer,
        confidence: Math.min(0.98, 0.75 + bankHit.score * 0.25),
        source: 'bank',
        sourceName: '题库',
        reason: '本地题库匹配度 ' + Math.round(bankHit.score * 100) + '%'
      };
    }
  }

  if (settings.mode === 'bank') {
    return { ok: false, error: '本地题库没有匹配到这道题' };
  }

  // 4. 搜索
  let search = { snippets: [], queries: [], warning: '' };
  if (settings.search.enabled && settings.mode !== 'bank') {
    const needSearch = settings.mode === 'search' || settings.mode === 'auto' || (settings.mode === 'ai' && settings.ai.useSearch);
    if (needSearch) {
      search = await searchWeb(q, settings);
      await bumpStats({ search: 1 });
    }
  }

  const heuristic = AA.heuristicAnswer(q, search.snippets);

  if (settings.mode === 'search') {
    if (heuristic) {
      const v = AA.validateAnswer(q, heuristic);
      if (v) {
        v.source = 'search';
        await bumpStats({ solved: 1, today: 1 });
        await saveResult(q, v, behavior);
        return {
          ok: true,
          answer: v.answer,
          confidence: v.confidence,
          source: 'search',
          sourceName: '搜索',
          reason: v.reason,
          snippets: search.snippets.slice(0, 4)
        };
      }
    }
    return { ok: false, error: search.warning || '搜索结果中没有找到可靠答案，请改用 AI 模式' };
  }

  // 5. AI（单模型 / 双模型对比）
  let aiError = '';
  const dualOn = !!(settings.dual && settings.dual.enabled);
  const hasA = !!(settings.ai && settings.ai.apiKey);
  const hasB = !!(settings.aiB && settings.aiB.apiKey);
  const dualReady = dualOn && hasA && hasB;

  if (dualReady) {
    try {
      const dual = await solveDualAI(q, search.snippets, settings);
      if (dual.conflict || dual.single) {
        await bumpStats({ ai: 2 });
        return Object.assign({ ok: true, snippets: search.snippets.slice(0, 4) }, dual);
      }
      // 两个模型一致，才允许缓存/入题库/自动填入
      await bumpStats({ solved: 1, ai: 2, today: 1 });
      await saveResult(q, dual, behavior);
      return Object.assign({ ok: true, snippets: search.snippets.slice(0, 3) }, dual);
    } catch (e) {
      aiError = e && e.message ? e.message : String(e);
      await bumpStats({ ai: 2, errors: 1 });
    }
  } else if (hasA) {
    try {
      const v = await solveWithAI(q, search.snippets, settings, settings.ai);
      await bumpStats({ solved: 1, ai: 1, today: 1 });
      await saveResult(q, v, behavior);
      return {
        ok: true,
        answer: v.answer,
        confidence: v.confidence,
        source: 'ai',
        sourceName: 'AI',
        reason: v.reason,
        warning: dualOn ? '双模型未配置完整，已回退单模型' : '',
        snippets: search.snippets.slice(0, 3)
      };
    } catch (e) {
      aiError = e && e.message ? e.message : String(e);
    }
  } else {
    aiError = '尚未配置 AI API Key';
  }

  if (heuristic) {
    const v = AA.validateAnswer(q, heuristic);
    if (v) {
      v.source = 'search';
      await bumpStats({ solved: 1, today: 1 });
      await saveResult(q, v, behavior);
      return {
        ok: true,
        answer: v.answer,
        confidence: v.confidence,
        source: 'search',
        sourceName: '搜索',
        reason: v.reason + (aiError ? '（AI 未使用：' + aiError + '）' : ''),
        warning: aiError,
        snippets: search.snippets.slice(0, 4)
      };
    }
  }

  await bumpStats({ errors: 1 });
  return { ok: false, error: aiError || search.warning || '没有找到答案' };
}

async function saveResult(q, result, behavior) {
  if (behavior.cache) {
    const cache = await getCache();
    const hash = AA.questionHash(q);
    cache[hash] = {
      answer: result.answer,
      confidence: result.confidence,
      reason: result.reason,
      source: result.source,
      type: q.type,
      ts: Date.now(),
      models: Array.isArray(result.models) ? result.models : null
    };
    scheduleCacheSave();
  }
  if (behavior.saveToBank) {
    await addToBank(q, result);
  }
}

/* -------------------------------- 测试 AI -------------------------------- */

async function testAI(aiOverride) {
  const settings = mergeSettings(DEFAULT_SETTINGS, await getSettings());
  const ai = Object.assign({}, settings.ai, aiOverride || {});
  if (!ai.apiKey) return { ok: false, error: '请先填写 API Key' };
  const started = Date.now();
  try {
    const out = await callChat(ai, [
      { role: 'system', content: '你是连接测试助手。' },
      { role: 'user', content: '请只回复两个字：正常' }
    ], 20);
    return {
      ok: true,
      latency: Date.now() - started,
      model: ai.model,
      reply: AA.truncate(out.content.trim(), 80)
    };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e), latency: Date.now() - started };
  }
}

/* ------------------------------ 消息路由 ------------------------------ */

chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (!msg || typeof msg !== 'object' || !msg.type) return false;

  (async function () {
    try {
      switch (msg.type) {
        case 'AA_PING':
          sendResponse({ ok: true, version: chrome.runtime.getManifest().version });
          break;

        case 'AA_SOLVE': {
          const result = await solveOne(msg.question, msg.settings);
          sendResponse(result);
          break;
        }

        case 'AA_SEARCH': {
          const settings = mergeSettings(DEFAULT_SETTINGS, await getSettings());
          const out = await searchWeb(msg.question, settings, msg.queries);
          sendResponse({ ok: true, snippets: out.snippets, queries: out.queries, warning: out.warning });
          break;
        }

        case 'AA_TEST_AI': {
          sendResponse(await testAI(msg.ai));
          break;
        }

        case 'AA_GET_STATE': {
          const settings = await getSettings();
          const bank = await getBank();
          const data = await chrome.storage.local.get([STORE_STATS, STORE_CACHE]);
          sendResponse({
            ok: true,
            version: chrome.runtime.getManifest().version,
            settings: settings,
            bankCount: bank.length,
            cacheCount: Object.keys(data[STORE_CACHE] || {}).length,
            stats: data[STORE_STATS] || null
          });
          break;
        }

        case 'AA_SET_SETTINGS': {
          const merged = mergeSettings(DEFAULT_SETTINGS, msg.settings);
          await saveSettings(merged);
          sendResponse({ ok: true, settings: merged });
          break;
        }

        case 'AA_GET_BANK': {
          sendResponse({ ok: true, bank: await getBank() });
          break;
        }

        case 'AA_SET_BANK': {
          await setBank(msg.bank || []);
          sendResponse({ ok: true, count: (msg.bank || []).length });
          break;
        }

        case 'AA_CLEAR_CACHE': {
          cacheMem = {};
          await chrome.storage.local.set({ [STORE_CACHE]: {} });
          sendResponse({ ok: true });
          break;
        }

        case 'AA_RESET_STATS': {
          await chrome.storage.local.set({ [STORE_STATS]: null });
          sendResponse({ ok: true });
          break;
        }

        default:
          sendResponse({ ok: false, error: '未知消息类型: ' + msg.type });
      }
    } catch (e) {
      sendResponse({ ok: false, error: (e && e.message) || String(e) });
    }
  })();

  return true; // 异步响应
});

chrome.storage.onChanged.addListener(function (changes, area) {
  if (area !== 'local') return;
  if (changes[STORE_BANK]) bankMem = null;
  if (changes[STORE_CACHE] && !cacheTimer) cacheMem = null;
});

chrome.runtime.onInstalled.addListener(async function (details) {
  if (details.reason === 'install') {
    const settings = await getSettings();
    await saveSettings(settings);
    try {
      chrome.runtime.openOptionsPage();
    } catch (e) { /* ignore */ }
  }
});

chrome.commands.onCommand.addListener(function (command, tab) {
  if (command !== 'toggle-panel' || !tab || !tab.id) return;
  chrome.tabs.sendMessage(tab.id, { type: 'AA_TOGGLE' }, function () {
    void chrome.runtime.lastError;
  });
});
