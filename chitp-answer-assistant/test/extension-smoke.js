'use strict';
/* 真实扩展冒烟测试：连接到 Edge/Chrome 的 service worker，验证后台解题链路。
 * 用法：node test/extension-smoke.js <cdp-port>
 */
const port = process.argv[2] || '9338';

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function getTargets() {
  for (let i = 0; i < 20; i++) {
    try {
      const res = await fetch('http://127.0.0.1:' + port + '/json/list');
      const list = await res.json();
      if (list && list.length) return list;
    } catch (e) { /* retry */ }
    await sleep(400);
  }
  throw new Error('无法连接 CDP');
}

function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const pending = new Map();
    let seq = 0;
    ws.onopen = () => resolve({
      send(method, params) {
        return new Promise((res, rej) => {
          const id = ++seq;
          pending.set(id, { res, rej });
          ws.send(JSON.stringify({ id, method, params: params || {} }));
        });
      },
      close() { try { ws.close(); } catch (e) { /* ignore */ } }
    });
    ws.onerror = (e) => reject(new Error('WS 连接失败'));
    ws.onmessage = (e) => {
      let msg;
      try { msg = JSON.parse(e.data); } catch (err) { return; }
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) p.rej(new Error(JSON.stringify(msg.error)));
        else p.res(msg.result);
      }
    };
  });
}

(async () => {
  const targets = await getTargets();
  const optPage = targets.find((t) => t.type === 'page' && /\/options\/options\.html$/.test(t.url));
  const extId = optPage ? new URL(optPage.url).host : '';
  const sw = targets.find((t) => t.type === 'service_worker' && /\/background\.js$/.test(t.url) && (!extId || t.url.indexOf(extId) >= 0));
  if (!sw) {
    console.error('找不到扩展 service worker。当前 targets:');
    targets.forEach((t) => console.error(' -', t.type, t.url));
    process.exit(2);
  }
  console.log('找到 service worker:', sw.url);
  const cdp = await connect(sw.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');

  const expression = `(async () => {
    const settings = {
      mode: 'bank',
      ai: { baseUrl: 'https://api.deepseek.com/v1', apiKey: '', model: 'deepseek-chat', temperature: 0, timeout: 45000, useSearch: false, jsonMode: true },
      search: { enabled: false, limit: 8, timeout: 15000 },
      behavior: { concurrency: 2, autoFill: true, skipAnswered: false, overwrite: true, autoSubmit: false, autoSubmitDelay: 8, saveToBank: false, cache: false, cacheDays: 30 },
      panel: { collapsed: false }
    };
    await chrome.storage.local.set({
      aa_settings_v1: settings,
      aa_bank_v1: [
        { type: 1, stem: '中国的首都是？', options: [{ key: 'A', text: '北京' }, { key: 'B', text: '上海' }], answer: 'A', source: 'test' },
        { type: 2, stem: '下列哪些属于水果？', options: [{ key: 'A', text: '苹果' }, { key: 'B', text: '白菜' }, { key: 'C', text: '香蕉' }], answer: 'AC', source: 'test' },
        { type: 3, stem: '请填写中国的首都：______，中国最大的城市：______。', options: [], answer: ['北京', '上海'], source: 'test' }
      ]
    });
    const single = await solveOne({ id: 't1', type: 1, stem: '中国的首都是？', options: [{ key: 'A', text: '北京' }, { key: 'B', text: '上海' }], blanks: 0 });
    const multi = await solveOne({ id: 't2', type: 2, stem: '下列哪些属于水果？', options: [{ key: 'A', text: '苹果' }, { key: 'B', text: '白菜' }, { key: 'C', text: '香蕉' }], blanks: 0 });
    const fill = await solveOne({ id: 't3', type: 3, stem: '请填写中国的首都：______，中国最大的城市：______。', options: [], blanks: 2 });
    return {
      manifest: chrome.runtime.getManifest(),
      single: single,
      multi: multi,
      fill: fill
    };
  })()`;

  const out = await cdp.send('Runtime.evaluate', {
    expression: expression,
    awaitPromise: true,
    returnByValue: true
  });

  if (out.exceptionDetails) {
    console.error('执行异常:', JSON.stringify(out.exceptionDetails, null, 2));
    process.exit(3);
  }

  const value = out.result && out.result.value;
  if (!value) {
    console.error('没有返回值:', JSON.stringify(out, null, 2));
    process.exit(3);
  }

  console.log('扩展名称:', value.manifest.name, value.manifest.version);
  console.log('单选题:', JSON.stringify(value.single));
  console.log('多选题:', JSON.stringify(value.multi));
  console.log('填空题:', JSON.stringify(value.fill));

  // 再通过扩展页面发消息，验证 runtime 消息链路
  const opt = targets.find((t) => t.type === 'page' && /\/options\/options\.html$/.test(t.url));
  let ui = null;
  if (opt) {
    const cdp2 = await connect(opt.webSocketDebuggerUrl);
    await cdp2.send('Runtime.enable');
    const uiOut = await cdp2.send('Runtime.evaluate', {
      expression: `(async () => {
        const call = (m) => new Promise((res, rej) => chrome.runtime.sendMessage(m, (r) => chrome.runtime.lastError ? rej(new Error(chrome.runtime.lastError.message)) : res(r)));
        const state = await call({ type: 'AA_GET_STATE' });
        const solved = await call({ type: 'AA_SOLVE', question: { id: 'm1', type: 1, stem: '中国的首都是？', options: [{ key: 'A', text: '北京' }, { key: 'B', text: '上海' }], blanks: 0 } });
        let form = null;
        let formError = '';
        try { form = collectForm(); } catch (e) { formError = String(e && e.message || e); }
        return {
          title: document.title,
          modeRadios: document.querySelectorAll('input[name="mode"]').length,
          hasSaveBtn: !!document.querySelector('#btnSave'),
          hasDualToggle: !!document.querySelector('#dualEnabled'),
          hasModelB: !!document.querySelector('#baseUrlB') && !!document.querySelector('#modelB'),
          formError: formError,
          formDual: form ? form.dual.enabled : null,
          formModelB: form ? form.aiB.model : null,
          state: state,
          solved: solved
        };
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    if (uiOut.exceptionDetails) {
      console.error('设置页执行异常:', JSON.stringify(uiOut.exceptionDetails, null, 2));
    } else {
      ui = uiOut.result && uiOut.result.value;
      console.log('设置页:', JSON.stringify(ui));
    }
    cdp2.close();
  } else {
    console.error('没有找到 options 页面，跳过消息链路测试');
  }

  const ok = value.single && value.single.ok && value.single.answer === 'A' && value.single.source === 'bank' &&
    value.multi && value.multi.ok && value.multi.answer === 'AC' &&
    value.fill && value.fill.ok && Array.isArray(value.fill.answer) && value.fill.answer.join('|') === '北京|上海' &&
    ui && ui.state && ui.state.ok && ui.state.version === '1.0.5' && ui.state.settings.dual.enabled === true && ui.formDual === true && ui.solved && ui.solved.answer === 'A' && ui.modeRadios === 4 && ui.hasSaveBtn && ui.hasDualToggle && ui.hasModelB && !ui.formError;

  cdp.close();
  if (!ok) {
    console.error('RESULT: FAIL');
    process.exit(1);
  }
  console.log('RESULT: PASS');
})().catch((e) => {
  console.error('FAIL', e && e.stack ? e.stack : e);
  process.exit(1);
});
