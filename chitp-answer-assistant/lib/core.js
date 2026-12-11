/* =========================================================================
 * core.js — 纯函数核心（无 DOM、无 chrome API）
 * 被 content script、service worker、Node 单元测试共同使用。
 * ========================================================================= */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AA = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const TYPE_NAME = { 1: '单选题', 2: '多选题', 3: '填空题', 4: '简答题' };
  const TYPE_SHORT = { 1: '单选', 2: '多选', 3: '填空', 4: '简答' };

  const ENTITIES = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
    ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', hellip: '…', mdash: '—', ndash: '–'
  };

  function decodeEntities(input) {
    return String(input == null ? '' : input).replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, function (m, body) {
      if (body.charAt(0) === '#') {
        const hex = body.charAt(1).toLowerCase() === 'x';
        const code = parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
        if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
          try { return String.fromCodePoint(code); } catch (e) { return m; }
        }
        return m;
      }
      const key = body.toLowerCase();
      return Object.prototype.hasOwnProperty.call(ENTITIES, key) ? ENTITIES[key] : m;
    });
  }

  function stripHtml(input) {
    let s = String(input == null ? '' : input);
    s = s.replace(/<script[\s\S]*?<\/script>/gi, ' ');
    s = s.replace(/<style[\s\S]*?<\/style>/gi, ' ');
    s = s.replace(/<br\s*\/?>/gi, '\n');
    s = s.replace(/<\/(p|div|li|tr|h[1-6]|td|th)>/gi, '\n');
    s = s.replace(/<[^>]+>/g, ' ');
    return decodeEntities(s).replace(/\u00a0/g, ' ');
  }

  /** 去掉题号、题型标签、多余空白，保留题干内容 */
  function cleanStem(input) {
    let s = stripHtml(input).replace(/\u00a0/g, ' ');
    s = s.replace(/^\s*(?:第\s*[0-9一二三四五六七八九十百]{1,4}\s*题\s*[、.．:：]?|[(（]\s*\d{1,3}\s*[)）]|\d{1,3}\s*[、.．)）])\s*/, '');
    s = s.replace(/[【\[(（]\s*(?:单项选择|单选|多项选择|多选|不定项选择|判断|填空|简答|论述|分析|计算|名词解释)\s*题?\s*[】\])）]/g, ' ');
    s = s.replace(/^\s*(?:单项选择题|单项选择|单选题|单选|多项选择题|多项选择|多选题|多选|不定项选择题|判断题|填空题|简答题|论述题|分析题|计算题|名词解释)\s*[:：、.．]?\s*/, '');
    return s.replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, ' ').trim();
  }

  /** 用于相似度比较：去空白、标点、大小写 */
  function normalizeText(input) {
    return stripHtml(input)
      .toLowerCase()
      .replace(/[\s\u00a0\u3000]+/g, '')
      .replace(/[，。；：、！？""''‘’“”（）()【】\[\]《》<>.,;:!?'"`~·—–\-_/\\|]+/g, '');
  }

  function clamp(n, min, max) {
    n = Number(n);
    if (!Number.isFinite(n)) return min;
    return Math.max(min, Math.min(max, n));
  }

  function bigrams(s) {
    const map = new Map();
    for (let i = 0; i < s.length - 1; i++) {
      const g = s.slice(i, i + 2);
      map.set(g, (map.get(g) || 0) + 1);
    }
    return map;
  }

  /** Dice 系数；对包含关系做加权，适合中文短文本 */
  function similarity(a, b) {
    const x = normalizeText(a);
    const y = normalizeText(b);
    if (!x || !y) return 0;
    if (x === y) return 1;
    // 中文口语虚词差异（“中国的首都” / “中国首都”）不应拉低匹配
    const lx = x.replace(/[的了呢吗呀啊吧么]/g, '');
    const ly = y.replace(/[的了呢吗呀啊吧么]/g, '');
    if (lx && lx === ly) return 0.97;
    const minLen = Math.min(x.length, y.length);
    const maxLen = Math.max(x.length, y.length);
    if (minLen >= 4 && (x.indexOf(y) >= 0 || y.indexOf(x) >= 0)) {
      return Math.max(0.86, 0.95 * (minLen / maxLen));
    }
    if (lx.length >= 4 && (lx.indexOf(ly) >= 0 || ly.indexOf(lx) >= 0)) {
      return Math.max(0.84, 0.93 * (Math.min(lx.length, ly.length) / Math.max(lx.length, ly.length)));
    }
    if (minLen < 2) return 0;
    const ma = bigrams(x);
    const mb = bigrams(y);
    let inter = 0;
    let total = 0;
    ma.forEach(function (v, k) {
      total += v;
      const w = mb.get(k);
      if (w) inter += Math.min(v, w);
    });
    mb.forEach(function (v) { total += v; });
    return total ? (2 * inter) / total : 0;
  }

  /** FNV-1a 32 位，返回 8 位十六进制 */
  function hashString(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
    }
    return ('0000000' + h.toString(16)).slice(-8);
  }

  function optionSignature(q) {
    return (q.options || []).map(function (o) {
      return String(o.key || '').toUpperCase() + ':' + normalizeText(o.text);
    }).join('|');
  }

  function questionHash(q) {
    const raw = [q.type || 0, normalizeText(q.stem), optionSignature(q)].join('#');
    return hashString(raw) + '-' + normalizeText(q.stem).length.toString(36);
  }

  function optionKeys(q) {
    return (q.options || []).map(function (o) { return String(o.key || '').toUpperCase(); }).filter(Boolean);
  }

  function lettersFrom(value, keys) {
    let s;
    if (Array.isArray(value)) s = value.join('');
    else s = String(value == null ? '' : value);
    s = s.toUpperCase();
    const out = [];
    for (let i = 0; i < s.length; i++) {
      const ch = s.charAt(i);
      if (keys.indexOf(ch) >= 0 && out.indexOf(ch) < 0) out.push(ch);
    }
    out.sort();
    return out;
  }

  function splitFill(value) {
    if (Array.isArray(value)) {
      return value.map(function (v) { return String(v == null ? '' : v).trim(); });
    }
    let s = String(value == null ? '' : value).trim();
    if (!s) return [];
    s = s.replace(/^["'“”‘’]+|["'“”‘’]+$/g, '');
    const parts = s.split(/\r?\n|\||；|;/).map(function (p) {
      return p
        .replace(/^\s*(?:第\s*\d+\s*空|填空\s*\d+|\d+\s*[.、)）:：])\s*/, '')
        .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
        .trim();
    });
    while (parts.length && !parts[0]) parts.shift();
    while (parts.length && !parts[parts.length - 1]) parts.pop();
    return parts;
  }

  /**
   * 校验/规范化模型或题库给出的答案。
   * 返回 { answer, confidence, reason } 或 null。
   */
  function validateAnswer(q, raw) {
    if (!raw || typeof raw !== 'object') return null;
    const type = Number(q.type) || 1;
    const keys = optionKeys(q);
    const confidence = clamp(raw.confidence == null ? 0.55 : raw.confidence, 0, 1);
    const reason = String(raw.reason || raw.analysis || '').slice(0, 500);

    if (type === 1 || type === 2) {
      const letters = lettersFrom(raw.answer != null ? raw.answer : raw.answers, keys);
      if (!letters.length) return null;
      return {
        answer: type === 1 ? letters[0] : letters.join(''),
        confidence: confidence,
        reason: reason
      };
    }

    if (type === 3) {
      let arr = [];
      if (Array.isArray(raw.answers)) arr = splitFill(raw.answers);
      else if (Array.isArray(raw.answer)) arr = splitFill(raw.answer);
      else arr = splitFill(raw.answer);
      arr = arr.map(function (v) { return String(v == null ? '' : v).trim(); });
      const blanks = Number(q.blanks) || arr.length || 1;
      if (arr.length > blanks) {
        // 多出来的部分并入最后一空，避免丢内容
        const head = arr.slice(0, blanks - 1);
        const tail = arr.slice(blanks - 1).filter(Boolean).join('；');
        arr = head.concat([tail]);
      }
      while (arr.length < blanks) arr.push('');
      if (!arr.some(function (v) { return v; })) return null;
      return { answer: arr, confidence: confidence, reason: reason };
    }

    let text = '';
    if (typeof raw.answer === 'string') text = raw.answer;
    else if (typeof raw.answer === 'number') text = String(raw.answer);
    else if (Array.isArray(raw.answers)) text = raw.answers.filter(Boolean).join('\n');
    else if (Array.isArray(raw.answer)) text = raw.answer.filter(Boolean).join('\n');
    text = String(text || '').trim();
    if (!text) return null;
    return { answer: text.slice(0, 4000), confidence: confidence, reason: reason };
  }

  function answerText(q, result) {
    if (!result) return '';
    const type = Number(q.type) || 1;
    const a = result.answer;
    if (type === 1 || type === 2) return Array.isArray(a) ? a.join('') : String(a || '');
    if (type === 3) {
      const arr = Array.isArray(a) ? a : splitFill(a);
      return arr.map(function (v, i) { return (arr.length > 1 ? '第' + (i + 1) + '空：' : '') + (v || '（空）'); }).join('；');
    }
    return String(a == null ? '' : a);
  }

  function answerChip(q, result) {
    if (!result) return '';
    const type = Number(q.type) || 1;
    if (type === 1 || type === 2) {
      return (Array.isArray(result.answer) ? result.answer.join('') : String(result.answer || '')).toUpperCase();
    }
    if (type === 3) {
      const arr = Array.isArray(result.answer) ? result.answer : splitFill(result.answer);
      return arr.map(function (v) { return v || '空'; }).join(' | ');
    }
    const s = String(result.answer == null ? '' : result.answer);
    return s.length > 18 ? s.slice(0, 18) + '…' : s;
  }

  function canonicalAnswer(q, result) {
    const type = Number(q.type) || 1;
    const value = result && typeof result === 'object' && Object.prototype.hasOwnProperty.call(result, 'answer')
      ? result.answer
      : result;
    if (type === 1 || type === 2) return lettersFrom(value, optionKeys(q)).join('');
    if (type === 3) {
      return splitFill(value).map(function (v) { return normalizeText(v); });
    }
    return normalizeText(value);
  }

  /** 判断两个模型给出的答案是否算一致（选择题严格，简答题允许轻微措辞差异） */
  function answersEqual(q, a, b) {
    const type = Number(q.type) || 1;
    const ca = canonicalAnswer(q, a);
    const cb = canonicalAnswer(q, b);
    if (type === 1 || type === 2) return !!ca && ca === cb;
    if (type === 3) {
      if (!Array.isArray(ca) || !Array.isArray(cb) || !ca.length || ca.length !== cb.length) return false;
      if (!ca.some(Boolean) || !cb.some(Boolean)) return false;
      return ca.every(function (v, i) { return v === cb[i]; });
    }
    if (!ca || !cb) return false;
    if (ca === cb) return true;
    return similarity(ca, cb) >= 0.9;
  }

  /** 两个答案一致时选哪个作为最终答案：优先高置信度；简答题优先更完整的文本 */
  function pickBetterAnswer(q, a, b) {
    const type = Number(q.type) || 1;
    const confA = Number(a && a.confidence) || 0;
    const confB = Number(b && b.confidence) || 0;
    if (type === 4) {
      const lenA = String((a && a.answer) || '').length;
      const lenB = String((b && b.answer) || '').length;
      if (lenB > lenA && confB >= confA - 0.05) return b;
    }
    return confB > confA ? b : a;
  }

  /** 从题库里找最接近的一条 */
  function matchBank(bank, q, threshold) {
    if (!Array.isArray(bank) || !bank.length) return null;
    const th = threshold == null ? 0.82 : threshold;
    const hash = questionHash(q);
    let best = null;

    for (let i = 0; i < bank.length; i++) {
      const item = bank[i];
      if (!item || !item.stem) continue;
      if (item.hash && item.hash === hash) return { item: item, score: 1 };
      const stemScore = similarity(q.stem, item.stem);
      if (stemScore < 0.55) continue;

      let optScore = 1;
      const aOpts = (q.options || []).map(function (o) { return o.text; });
      const bOpts = (item.options || []).map(function (o) { return o.text || (typeof o === 'string' ? o : ''); });
      if (aOpts.length && bOpts.length) {
        const n = Math.min(aOpts.length, bOpts.length);
        let sum = 0;
        for (let j = 0; j < n; j++) sum += similarity(aOpts[j], bOpts[j]);
        optScore = sum / n;
      }
      let score = stemScore * 0.85 + optScore * 0.15;
      if (Number(item.type) && Number(item.type) !== Number(q.type)) score -= 0.04;
      if (score > th && (!best || score > best.score)) best = { item: item, score: score };
    }
    return best;
  }

  /** 从页面 Vue 数据里的 correct / correctArray 提取答案 */
  function fromPlatform(q, obj) {
    if (!obj) return null;
    const type = Number(q.type) || 1;
    let raw = null;
    if (type === 1 || type === 4) {
      if (obj.correct != null && String(obj.correct).trim()) {
        raw = { answer: stripHtml(obj.correct), confidence: 0.99, reason: '平台题目数据' };
      } else if (Array.isArray(obj.correctArray) && obj.correctArray.length) {
        raw = { answer: obj.correctArray[0], confidence: 0.99, reason: '平台题目数据' };
      }
    } else if (type === 2) {
      if (Array.isArray(obj.correctArray) && obj.correctArray.length) {
        raw = { answer: obj.correctArray.join(''), confidence: 0.99, reason: '平台题目数据' };
      } else if (obj.correct != null) {
        raw = { answer: obj.correct, confidence: 0.99, reason: '平台题目数据' };
      }
    } else if (type === 3) {
      if (Array.isArray(obj.correctArray) && obj.correctArray.length) {
        raw = { answers: obj.correctArray, confidence: 0.99, reason: '平台题目数据' };
      } else if (obj.correct != null && String(obj.correct).trim()) {
        raw = { answer: stripHtml(obj.correct), confidence: 0.99, reason: '平台题目数据' };
      }
    }
    return raw ? validateAnswer(q, raw) : null;
  }

  /* ------------------------- 搜索查询与结果解析 ------------------------- */

  function buildSearchQueries(q) {
    const stem = cleanStem(q.stem).replace(/\s+/g, ' ').slice(0, 70);
    if (!stem) return [];
    const typeName = TYPE_NAME[q.type] || '';
    const qs = [];

    if (q.type === 1 || q.type === 2) {
      qs.push('"' + stem + '" 正确答案');
      qs.push(stem + ' 答案');
      const first = (q.options || []).slice(0, 2).map(function (o) { return o.text; }).join(' ');
      if (first && stem.length < 40) qs.push(stem + ' ' + first + ' 答案');
    } else {
      qs.push('"' + stem + '" 参考答案');
      qs.push(stem + ' ' + typeName + ' 答案');
    }
    return qs.slice(0, 3);
  }

  function parseBingRss(xml) {
    const out = [];
    if (!xml) return out;
    const items = String(xml).match(/<item>[\s\S]*?<\/item>/gi) || [];
    items.forEach(function (block) {
      function pick(tag) {
        const m = block.match(new RegExp('<' + tag + '>([\\s\\S]*?)<\\/' + tag + '>', 'i'));
        if (!m) return '';
        return stripHtml(m[1].replace(/^<!\[CDATA\[/, '').replace(/\]\]>$/, '')).trim();
      }
      const title = pick('title');
      const snippet = pick('description');
      const link = pick('link');
      if (title || snippet) out.push({ title: title, snippet: snippet, link: link });
    });
    return out;
  }

  function explicitLetters(text, keys) {
    const src = String(text || '');
    const votes = {};
    const re = /(?:正确答案|参考答案|标准答案|答案|选)\s*(?:是|为|[:：])?\s*([A-H](?:\s*[,，、/和]\s*[A-H]){0,4})/gi;
    let m;
    while ((m = re.exec(src))) {
      const got = lettersFrom(m[1], keys);
      if (got.length) {
        got.forEach(function (ch) { votes[ch] = (votes[ch] || 0) + 1; });
      }
    }
    return votes;
  }

  function explicitText(text) {
    const re = /(?:正确答案|参考答案|标准答案|答案)\s*(?:是|为|[:：])\s*([^\n。；;]{1,180})/i;
    const m = String(text || '').match(re);
    if (!m) return '';
    const val = m[1].trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, '');
    if (!val || /^[A-H](?:\s*[,，、/]\s*[A-H])*$/i.test(val)) return '';
    return val;
  }

  /** 仅凭搜索摘要做启发式判断；置信度天然偏低 */
  function heuristicAnswer(q, snippets) {
    const text = (snippets || []).map(function (s) { return (s.title || '') + ' ' + (s.snippet || ''); }).join('\n');
    if (!text.trim()) return null;
    const type = Number(q.type) || 1;
    const keys = optionKeys(q);
    const norm = normalizeText(text);

    if (type === 1 || type === 2) {
      const votes = explicitLetters(text, keys);
      const entries = Object.keys(votes).sort(function (a, b) { return votes[b] - votes[a]; });
      if (entries.length) {
        let chosen = entries;
        if (type === 1) chosen = entries.slice(0, 1);
        else chosen = entries.filter(function (k) { return votes[k] === votes[entries[0]]; });
        return {
          answer: chosen.sort().join(''),
          confidence: clamp(0.58 + 0.03 * votes[entries[0]], 0.58, 0.75),
          reason: '搜索结果中的“答案：' + chosen.sort().join('') + '”'
        };
      }

      // 备选：选项原文在摘要中出现的次数
      const scores = (q.options || []).map(function (o) {
        const n = normalizeText(o.text);
        if (n.length < 2) return { key: o.key, score: 0 };
        let count = 0;
        let pos = 0;
        while ((pos = norm.indexOf(n, pos)) >= 0) { count++; pos += n.length; }
        return { key: String(o.key).toUpperCase(), score: count };
      }).sort(function (a, b) { return b.score - a.score; });
      if (scores.length && scores[0].score >= 1 && scores[0].score > (scores[1] ? scores[1].score : 0)) {
        return {
          answer: scores[0].key,
          confidence: 0.46,
          reason: '搜索结果中选项原文出现次数最多'
        };
      }
      return null;
    }

    const val = explicitText(text);
    if (!val) return null;
    if (type === 3) {
      const arr = splitFill(val);
      return validateAnswer(q, { answers: arr, confidence: 0.55, reason: '搜索摘要中的答案原文' });
    }
    return validateAnswer(q, { answer: val, confidence: 0.52, reason: '搜索摘要中的答案原文' });
  }

  /* ------------------------------ AI 输出解析 ------------------------------ */

  function parseAIJson(text) {
    let s = String(text == null ? '' : text).trim();
    if (!s) return null;
    s = s.replace(/^\uFEFF/, '').replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
    s = s.replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
    let start = s.indexOf('{');
    let end = s.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    let body = s.slice(start, end + 1);
    try {
      return JSON.parse(body);
    } catch (e) {
      body = body.replace(/,\s*([}\]])/g, '$1');
      try { return JSON.parse(body); } catch (e2) { return null; }
    }
  }

  function typeName(type) {
    return TYPE_NAME[type] || '题目';
  }

  function truncate(s, n) {
    s = String(s == null ? '' : s);
    return s.length > n ? s.slice(0, n) + '…' : s;
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  return {
    TYPE_NAME: TYPE_NAME,
    TYPE_SHORT: TYPE_SHORT,
    decodeEntities: decodeEntities,
    stripHtml: stripHtml,
    cleanStem: cleanStem,
    normalizeText: normalizeText,
    clamp: clamp,
    similarity: similarity,
    hashString: hashString,
    questionHash: questionHash,
    optionKeys: optionKeys,
    lettersFrom: lettersFrom,
    splitFill: splitFill,
    validateAnswer: validateAnswer,
    answerText: answerText,
    answerChip: answerChip,
    canonicalAnswer: canonicalAnswer,
    answersEqual: answersEqual,
    pickBetterAnswer: pickBetterAnswer,
    matchBank: matchBank,
    fromPlatform: fromPlatform,
    buildSearchQueries: buildSearchQueries,
    parseBingRss: parseBingRss,
    explicitLetters: explicitLetters,
    explicitText: explicitText,
    heuristicAnswer: heuristicAnswer,
    parseAIJson: parseAIJson,
    typeName: typeName,
    truncate: truncate,
    escapeHtml: escapeHtml
  };
});
