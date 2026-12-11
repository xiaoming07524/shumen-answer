'use strict';

const $ = (id) => document.getElementById(id);
const AA = window.AA;

const DEFAULTS = {
  mode: 'auto',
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

const PRESETS = {
  deepseek: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  dashscope: { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  zhipu: { baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash' },
  moonshot: { baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k' },
  openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  siliconflow: { baseUrl: 'https://api.siliconflow.cn/v1', model: 'deepseek-ai/DeepSeek-V3' },
  custom: null
};

let state = { settings: null, bank: [] };
let toastTimer = null;

function findPreset(baseUrl) {
  const val = String(baseUrl || '').trim().replace(/\/+$/, '');
  return Object.keys(PRESETS).find(function (k) {
    return PRESETS[k] && PRESETS[k].baseUrl === val;
  }) || '';
}

function send(message) {
  return new Promise((resolve, reject) => {
    try {
      chrome.runtime.sendMessage(message, (res) => {
        const err = chrome.runtime.lastError;
        if (err) reject(new Error(err.message || '扩展通信失败'));
        else resolve(res);
      });
    } catch (e) {
      reject(e);
    }
  });
}

function toast(message, type) {
  const el = $('toast');
  el.textContent = message;
  el.className = 'toast show' + (type ? ' ' + type : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = 'toast'; }, 2800);
}

function setSaveStatus(text, ok) {
  const el = $('saveStatus');
  el.textContent = text;
  el.style.color = ok === false ? '#fecaca' : '#dcfce7';
  clearTimeout(setSaveStatus._t);
  setSaveStatus._t = setTimeout(() => { el.textContent = ''; }, 3200);
}

/* ------------------------------ 设置表单 ------------------------------ */

function fillForm(s) {
  const mode = document.querySelector('input[name="mode"][value="' + (s.mode || 'auto') + '"]');
  if (mode) mode.checked = true;
  const b = s.aiB || {};
  const dual = s.dual || {};
  $('baseUrl').value = s.ai.baseUrl || '';
  $('apiKey').value = s.ai.apiKey || '';
  $('model').value = s.ai.model || '';
  $('temperature').value = s.ai.temperature == null ? 0 : s.ai.temperature;
  $('timeout').value = Math.round((Number(s.ai.timeout) || 45000) / 1000);
  $('jsonMode').checked = !!s.ai.jsonMode;
  $('useSearch').checked = !!s.ai.useSearch;

  $('dualEnabled').checked = !!dual.enabled;
  $('baseUrlB').value = b.baseUrl || 'https://api.deepseek.com/v1';
  $('apiKeyB').value = b.apiKey || '';
  $('modelB').value = b.model || '';
  $('timeoutB').value = Math.round((Number(b.timeout) || 45000) / 1000);
  $('preset').value = findPreset($('baseUrl').value) || 'custom';
  $('presetB').value = findPreset($('baseUrlB').value) || 'custom';

  $('searchEnabled').checked = !!s.search.enabled;
  $('searchLimit').value = s.search.limit || 8;
  $('searchTimeout').value = Math.round((Number(s.search.timeout) || 15000) / 1000);

  $('concurrency').value = s.behavior.concurrency || 3;
  $('autoFill').checked = !!s.behavior.autoFill;
  $('skipAnswered').checked = !!s.behavior.skipAnswered;
  $('overwrite').checked = !!s.behavior.overwrite;
  $('autoSubmit').checked = !!s.behavior.autoSubmit;
  $('autoSubmitDelay').value = s.behavior.autoSubmitDelay || 8;
  $('saveToBank').checked = !!s.behavior.saveToBank;
  $('cache').checked = !!s.behavior.cache;
  $('cacheDays').value = s.behavior.cacheDays || 30;
}

function collectForm() {
  const modeEl = document.querySelector('input[name="mode"]:checked');
  const s = JSON.parse(JSON.stringify(DEFAULTS));
  s.mode = modeEl ? modeEl.value : 'auto';
  s.ai.baseUrl = $('baseUrl').value.trim().replace(/\/+$/, '');
  s.ai.apiKey = $('apiKey').value.trim();
  s.ai.model = $('model').value.trim();
  s.ai.temperature = Number($('temperature').value) || 0;
  s.ai.timeout = Math.max(10, Math.min(120, Number($('timeout').value) || 45)) * 1000;
  s.ai.jsonMode = $('jsonMode').checked;
  s.ai.useSearch = $('useSearch').checked;

  s.dual.enabled = $('dualEnabled').checked;
  s.aiB.baseUrl = $('baseUrlB').value.trim().replace(/\/+$/, '');
  s.aiB.apiKey = $('apiKeyB').value.trim();
  s.aiB.model = $('modelB').value.trim();
  s.aiB.timeout = Math.max(10, Math.min(120, Number($('timeoutB').value) || 45)) * 1000;

  s.search.enabled = $('searchEnabled').checked;
  s.search.limit = Math.max(2, Math.min(12, Number($('searchLimit').value) || 8));
  s.search.timeout = Math.max(5, Math.min(30, Number($('searchTimeout').value) || 15)) * 1000;

  s.behavior.concurrency = Math.max(1, Math.min(5, Number($('concurrency').value) || 3));
  s.behavior.autoFill = $('autoFill').checked;
  s.behavior.skipAnswered = $('skipAnswered').checked;
  s.behavior.overwrite = $('overwrite').checked;
  s.behavior.autoSubmit = $('autoSubmit').checked;
  s.behavior.autoSubmitDelay = Math.max(3, Math.min(60, Number($('autoSubmitDelay').value) || 8));
  s.behavior.saveToBank = $('saveToBank').checked;
  s.behavior.cache = $('cache').checked;
  s.behavior.cacheDays = Math.max(1, Math.min(365, Number($('cacheDays').value) || 30));
  return s;
}

function showTest(text, ok, which) {
  const el = which === 'B' ? $('testResultB') : $('testResult');
  el.textContent = text;
  el.className = 'test-result ' + (ok ? 'ok' : 'err');
}

async function testAI(which) {
  const all = collectForm();
  const ai = which === 'B' ? all.aiB : all.ai;
  const btn = which === 'B' ? $('btnTestB') : $('btnTest');
  if (!ai.apiKey) { showTest('请先填写 API Key', false, which); return; }
  btn.disabled = true;
  btn.textContent = '测试中…';
  showTest('正在连接 ' + ai.model + ' …', true, which);
  try {
    const res = await send({ type: 'AA_TEST_AI', ai: ai });
    if (res && res.ok) showTest('连接正常 · ' + res.model + ' · ' + res.latency + 'ms', true, which);
    else showTest('失败：' + ((res && res.error) || '未知错误'), false, which);
  } catch (e) {
    showTest('失败：' + e.message, false, which);
  } finally {
    btn.disabled = false;
    btn.textContent = which === 'B' ? '测试连接 B' : '测试连接';
  }
}

async function save() {
  const s = collectForm();
  const btn = $('btnSave');
  btn.disabled = true;

  // 自定义 AI 地址需要该域名的网络权限，否则会被浏览器拦截。
  // 注意：permissions.request 必须在用户手势内调用，所以这里先同步发起，再 await。
  try {
    const origins = [];
    [s.ai.baseUrl, s.aiB.baseUrl].forEach(function (base) {
      try {
        const origin = new URL(base).origin + '/*';
        if (origins.indexOf(origin) < 0) origins.push(origin);
      } catch (e) { /* 空地址跳过 */ }
    });
    if (origins.length && chrome.permissions && chrome.permissions.request) {
      const req = chrome.permissions.request({ origins: origins });
      const granted = await req;
      if (!granted) toast('未授予 AI 域名的网络权限，调用可能失败', 'err');
    }
  } catch (e) { /* 地址为空或非法时交给后台报错 */ }

  try {
    const res = await send({ type: 'AA_SET_SETTINGS', settings: s });
    if (res && res.ok) {
      state.settings = res.settings;
      setSaveStatus('已保存', true);
      if (s.dual.enabled && (!s.ai.apiKey || !s.aiB.apiKey)) {
        toast('双模型已开启，但模型 A/B 的 Key 不完整，将回退单模型', 'err');
      } else if (s.dual.enabled) {
        toast('双模型已启用：一致自动填入，不一致显示两个答案', 'ok');
      } else {
        toast('设置已保存', 'ok');
      }
      await loadState();
    } else {
      setSaveStatus('保存失败', false);
      toast((res && res.error) || '保存失败', 'err');
    }
  } catch (e) {
    setSaveStatus('保存失败', false);
    toast('保存失败：' + e.message, 'err');
  } finally {
    btn.disabled = false;
  }
}

/* ------------------------------ 题库 ------------------------------ */

function inferType(answer, stem) {
  if (Array.isArray(answer)) return 3;
  const a = String(answer == null ? '' : answer).trim();
  if (/\|/.test(a) || /\n/.test(a)) return 3;
  if (/^[A-Ha-h]{1,4}$/.test(a)) return a.length > 1 ? 2 : 1;
  if (/_{2,}|（\s*）|\(\s*\)/.test(stem)) return 3;
  return 4;
}

function normalizeOptions(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.map((o, i) => {
      if (typeof o === 'string') return { key: String.fromCharCode(65 + i), text: o };
      return {
        key: String(o.key || o.prefix || String.fromCharCode(65 + i)).toUpperCase(),
        text: String(o.text || o.content || o.value || '')
      };
    }).filter((o) => o.text);
  }
  if (typeof raw === 'object') {
    return Object.keys(raw).map((k) => ({ key: k.toUpperCase(), text: String(raw[k] || '') })).filter((o) => o.text);
  }
  return [];
}

function normalizeBankItem(raw) {
  if (!raw) return null;
  if (typeof raw === 'string') {
    const parts = raw.split(/\s*[|\t]\s*/);
    if (parts.length < 2) return null;
    raw = { stem: parts[0], answer: parts.slice(1).join('|') };
  }
  const stem = String(raw.stem || raw.question || raw.title || '').trim();
  if (!stem) return null;
  let answer = raw.answer != null ? raw.answer : raw.answers;
  if (answer == null) return null;
  const type = Number(raw.type) || inferType(answer, stem);
  const options = normalizeOptions(raw.options || raw.items || raw.choices);
  if (type === 3 && !Array.isArray(answer)) answer = AA.splitFill(String(answer));
  if (type === 1 || type === 2) answer = String(Array.isArray(answer) ? answer.join('') : answer).toUpperCase().replace(/[^A-H]/g, '');
  if (type === 4) answer = String(Array.isArray(answer) ? answer.join('\n') : answer);
  const item = {
    type: type,
    stem: stem,
    options: options,
    answer: answer,
    source: String(raw.source || '导入'),
    updatedAt: Date.now()
  };
  item.hash = AA.questionHash(item);
  return item;
}

function parseImport(text) {
  const raw = String(text || '').trim();
  if (!raw) return [];
  let list = [];
  if (raw.charAt(0) === '[' || raw.charAt(0) === '{') {
    const json = JSON.parse(raw);
    list = Array.isArray(json) ? json : (Array.isArray(json.items) ? json.items : [json]);
  } else {
    list = raw.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && line.charAt(0) !== '#');
  }
  return list.map(normalizeBankItem).filter(Boolean);
}

function renderBank() {
  const box = $('bankPreview');
  const bank = state.bank || [];
  $('statBank').textContent = String(bank.length);
  if (!bank.length) {
    box.innerHTML = '<div class="bank-empty">题库为空。答题后会自动积累，也可以在上方粘贴导入。</div>';
    return;
  }
  box.innerHTML = bank.slice(0, 14).map((it, i) => {
    const ans = Array.isArray(it.answer) ? it.answer.join(' | ') : String(it.answer || '');
    return '<div class="bank-item">' +
      '<span class="k">' + (i + 1) + '.</span>' +
      '<span class="q" title="' + AA.escapeHtml(ans) + '">' + AA.escapeHtml(AA.truncate(it.stem, 54)) +
      ' <span style="color:#9ca3af">[' + AA.escapeHtml(AA.TYPE_NAME[it.type] || '题') + ' · ' + AA.escapeHtml(AA.truncate(ans, 20)) + ']</span></span>' +
      '</div>';
  }).join('') + (bank.length > 14 ? '<div class="bank-empty">仅显示前 14 条，共 ' + bank.length + ' 条</div>' : '');
}

async function loadBank() {
  try {
    const res = await send({ type: 'AA_GET_BANK' });
    state.bank = (res && res.bank) || [];
  } catch (e) {
    state.bank = [];
  }
  renderBank();
}

async function importBank() {
  const text = $('bankInput').value;
  let items;
  try {
    items = parseImport(text);
  } catch (e) {
    toast('解析失败：' + e.message, 'err');
    return;
  }
  if (!items.length) {
    toast('没有解析到有效题目。格式：题目|答案，或 JSON 数组', 'err');
    return;
  }
  const map = new Map();
  (state.bank || []).forEach((it) => map.set(it.hash || AA.questionHash(it), it));
  let added = 0;
  items.forEach((it) => {
    if (map.has(it.hash)) return;
    map.set(it.hash, it);
    added++;
  });
  const merged = Array.from(map.values()).slice(0, 3000);
  try {
    await send({ type: 'AA_SET_BANK', bank: merged });
    state.bank = merged;
    $('bankInput').value = '';
    renderBank();
    toast('已导入 ' + added + ' 条，题库共 ' + merged.length + ' 条', 'ok');
  } catch (e) {
    toast('保存题库失败：' + e.message, 'err');
  }
}

function csvCell(v) {
  const s = String(v == null ? '' : v).replace(/\r?\n/g, ' ⏎ ');
  return '"' + s.replace(/"/g, '""') + '"';
}

function download(filename, text, mime) {
  const blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function exportJson() {
  if (!state.bank.length) { toast('题库为空', 'err'); return; }
  download('题库-' + new Date().toISOString().slice(0, 10) + '.json',
    JSON.stringify(state.bank, null, 2), 'application/json;charset=utf-8');
  toast('已导出 JSON', 'ok');
}

function exportCsv() {
  if (!state.bank.length) { toast('题库为空', 'err'); return; }
  const rows = [['题型', '题干', '选项', '答案', '来源', '更新时间'].map(csvCell).join(',')];
  state.bank.forEach((it) => {
    const opts = (it.options || []).map((o) => o.key + '. ' + o.text).join(' | ');
    const ans = Array.isArray(it.answer) ? it.answer.join(' | ') : String(it.answer || '');
    rows.push([
      csvCell(AA.TYPE_NAME[it.type] || '题目'),
      csvCell(it.stem),
      csvCell(opts),
      csvCell(ans),
      csvCell(it.source || ''),
      csvCell(it.updatedAt ? new Date(it.updatedAt).toLocaleString('zh-CN') : '')
    ].join(','));
  });
  download('题库-' + new Date().toISOString().slice(0, 10) + '.csv',
    '\ufeff' + rows.join('\r\n'), 'text/csv;charset=utf-8');
  toast('已导出 CSV（Excel 可直接打开）', 'ok');
}

async function clearBank() {
  if (!state.bank.length) return;
  if (!confirm('确定清空本地题库？共 ' + state.bank.length + ' 条，不可撤销。')) return;
  await send({ type: 'AA_SET_BANK', bank: [] });
  state.bank = [];
  renderBank();
  toast('题库已清空', 'ok');
}

/* ------------------------------ 初始化 ------------------------------ */

async function loadState() {
  try {
    const res = await send({ type: 'AA_GET_STATE' });
    if (!res || !res.ok) throw new Error((res && res.error) || '读取失败');
    state.settings = res.settings;
    fillForm(state.settings);
    $('statBank').textContent = String(res.bankCount || 0);
    $('statCache').textContent = String(res.cacheCount || 0);
    const stats = res.stats || {};
    $('statToday').textContent = String(stats.today || 0);
    $('statAI').textContent = String(stats.ai || 0);
  } catch (e) {
    fillForm(DEFAULTS);
    toast('读取设置失败：' + e.message, 'err');
  }
  await loadBank();
}

function bind() {
  $('btnSave').addEventListener('click', save);
  $('btnTest').addEventListener('click', () => testAI('A'));
  $('btnTestB').addEventListener('click', () => testAI('B'));
  $('btnImport').addEventListener('click', importBank);
  $('btnExportJson').addEventListener('click', exportJson);
  $('btnExportCsv').addEventListener('click', exportCsv);
  $('btnClearBank').addEventListener('click', clearBank);
  $('btnOpenSite').addEventListener('click', () => {
    chrome.tabs.create({ url: 'https://stu.chitp.harbourmooc.com/#/homework' });
  });

  $('toggleKey').addEventListener('click', () => {
    const input = $('apiKey');
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    $('toggleKey').textContent = show ? '隐藏' : '显示';
  });
  $('toggleKeyB').addEventListener('click', () => {
    const input = $('apiKeyB');
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    $('toggleKeyB').textContent = show ? '隐藏' : '显示';
  });

  $('preset').addEventListener('change', () => {
    const p = PRESETS[$('preset').value];
    if (!p) return;
    $('baseUrl').value = p.baseUrl;
    $('model').value = p.model;
  });
  $('presetB').addEventListener('change', () => {
    const p = PRESETS[$('presetB').value];
    if (!p) return;
    $('baseUrlB').value = p.baseUrl;
    $('modelB').value = p.model;
  });

  $('btnClearCache').addEventListener('click', async () => {
    try {
      await send({ type: 'AA_CLEAR_CACHE' });
      toast('答案缓存已清除', 'ok');
      await loadState();
    } catch (e) {
      toast('清除失败：' + e.message, 'err');
    }
  });

  $('btnReset').addEventListener('click', async () => {
    if (!confirm('恢复默认设置？API Key、题库不会被删除。')) return;
    await send({ type: 'AA_SET_SETTINGS', settings: DEFAULTS });
    await loadState();
    toast('已恢复默认设置', 'ok');
  });

  // 自动识别当前配置对应的预设
  $('baseUrl').addEventListener('input', () => {
    $('preset').value = findPreset($('baseUrl').value) || 'custom';
  });
  $('baseUrlB').addEventListener('input', () => {
    $('presetB').value = findPreset($('baseUrlB').value) || 'custom';
  });
}

document.addEventListener('DOMContentLoaded', async () => {
  bind();
  await loadState();
});
