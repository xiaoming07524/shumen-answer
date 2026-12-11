'use strict';
/* 真实扩展 + 真实 content script 的端到端测试（需要先启动 test/serve.js 和加载 test/ext-build 的 Edge）
 * 用法：node test/content-e2e.js <cdp-port>
 */
const port = process.argv[2] || '9341';
const TEST_URL_PART = 'mock-exam-ext.html';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getTargets() {
  for (let i = 0; i < 25; i++) {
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
    const events = [];
    let seq = 0;
    ws.onopen = () => resolve({
      send(method, params) {
        return new Promise((res, rej) => {
          const id = ++seq;
          pending.set(id, { res, rej });
          ws.send(JSON.stringify({ id, method, params: params || {} }));
        });
      },
      events,
      close() { try { ws.close(); } catch (e) { /* ignore */ } }
    });
    ws.onerror = () => reject(new Error('WS 连接失败'));
    ws.onmessage = (e) => {
      let msg;
      try { msg = JSON.parse(e.data); } catch (err) { return; }
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) p.rej(new Error(JSON.stringify(msg.error)));
        else p.res(msg.result);
      } else if (msg.method) {
        events.push(msg);
      }
    };
  });
}

async function evalIn(cdp, expression, contextId) {
  const out = await cdp.send('Runtime.evaluate', {
    expression: expression,
    contextId: contextId,
    awaitPromise: true,
    returnByValue: true
  });
  if (out.exceptionDetails) throw new Error('页面执行异常: ' + JSON.stringify(out.exceptionDetails));
  return out.result && out.result.value;
}

(async () => {
  const targets = await getTargets();
  // 机器上可能还有别的扩展也叫 background.js，用我们自己的 options 页反查扩展 ID
  const optPage = targets.find((t) => t.type === 'page' && /\/options\/options\.html$/.test(t.url));
  const extId = optPage ? new URL(optPage.url).host : '';
  const sw = targets.find((t) => t.type === 'service_worker' && /\/background\.js$/.test(t.url) && (!extId || t.url.indexOf(extId) >= 0));
  if (!sw) throw new Error('找不到扩展 service worker');

  // 1. 预置题库与设置，避免测试走网络
  const swCdp = await connect(sw.webSocketDebuggerUrl);
  await swCdp.send('Runtime.enable');
  const seeded = await evalIn(swCdp, `(async () => {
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
        { type: 1, stem: '中国的首都是？', options: [{ key: 'A', text: '北京' }, { key: 'B', text: '上海' }, { key: 'C', text: '广州' }], answer: 'A', source: 'test' },
        { type: 2, stem: '下列哪些属于水果？', options: [{ key: 'A', text: '苹果' }, { key: 'B', text: '白菜' }, { key: 'C', text: '香蕉' }], answer: 'AC', source: 'test' },
        { type: 3, stem: '请填写中国的首都：______，中国最大的城市：______。', options: [], answer: ['北京', '上海'], source: 'test' },
        { type: 4, stem: '请简述你选择这个答案的理由。', options: [], answer: '这是简答题的模拟答案。', source: 'test' }
      ]
    });
    return 'seeded';
  })()`);
  console.log('题库预置:', seeded);
  swCdp.close();

  // 2. 找到页面
  let page = targets.find((t) => t.type === 'page' && t.url.indexOf(TEST_URL_PART) >= 0);
  for (let i = 0; !page && i < 20; i++) {
    await sleep(500);
    const list = await getTargets();
    page = list.find((t) => t.type === 'page' && t.url.indexOf(TEST_URL_PART) >= 0);
  }
  if (!page) throw new Error('找不到模拟答题页。targets: ' + targets.map((t) => t.type + ' ' + t.url).join(' | '));
  console.log('页面:', page.url);

  const cdp = await connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await sleep(1200);

  // 3. 找到 content script 所在的 isolated world
  let contextId = null;
  for (let attempt = 0; attempt < 20 && !contextId; attempt++) {
    const created = cdp.events.filter((e) => e.method === 'Runtime.executionContextCreated');
    for (const ev of created) {
      const ctx = ev.params.context;
      try {
        const t = await evalIn(cdp, 'typeof window.__AA_TEST__', ctx.id);
        if (t === 'object') {
          contextId = ctx.id;
          console.log('isolated world:', ctx.name, ctx.origin);
          break;
        }
      } catch (e) { /* context may be gone */ }
    }
    if (!contextId) {
      await sleep(500);
      const again = await cdp.send('Runtime.enable');
      void again;
    }
  }
  if (!contextId) throw new Error('找不到 content script 的 isolated world（__AA_TEST__ 未暴露）');

  // 4. 扫描 → 解题 → 填入，全部在 isolated world 中执行
  const result = await evalIn(cdp, `(async () => {
    const t = window.__AA_TEST__;
    const qs = t.scan();
    t.solveAll();
    const start = Date.now();
    while (Date.now() - start < 25000) {
      const r = t.getResults();
      const vals = Object.keys(r).map((k) => r[k]);
      const finished = vals.length >= 4 && vals.every((v) => v.status === 'done' || v.status === 'error');
      if (finished && !t.isBusy()) break;
      await new Promise((res) => setTimeout(res, 180));
    }
    await t.fillAll();
    await new Promise((res) => setTimeout(res, 350));
    const q1 = document.querySelector('input[name="q101"]:checked');
    const q4 = document.querySelector('.short-input');
    return {
      questions: qs.map((q) => ({ type: q.type, blanks: q.blanks, stem: q.stem })),
      results: t.getResults(),
      dom: {
        q1: q1 ? q1.value : '',
        q2: Array.prototype.slice.call(document.querySelectorAll('input[name="q102"]:checked')).map((x) => x.value).sort().join(''),
        q3: Array.prototype.slice.call(document.querySelectorAll('textarea.question-input')).map((x) => x.value),
        q4: q4 ? q4.value : '',
        host: !!document.getElementById('aa-assist-host'),
        shadow: !!(document.getElementById('aa-assist-host') && document.getElementById('aa-assist-host').shadowRoot)
      }
    };
  })()`, contextId);

  console.log('题目:', JSON.stringify(result.questions));
  console.log('答案:', JSON.stringify(result.results));
  console.log('页面:', JSON.stringify(result.dom));

  const results = result.results || {};
  const allDone = Object.keys(results).length === 4 && Object.keys(results).every((k) => results[k].status === 'done');
  const ok = result.questions.length === 4 &&
    result.questions.map((q) => q.type).join(',') === '1,2,3,4' &&
    allDone &&
    result.dom.q1 === 'A' &&
    result.dom.q2 === 'AC' &&
    result.dom.q3[0] === '北京' && result.dom.q3[1] === '上海' &&
    result.dom.q4.indexOf('模拟答案') >= 0 &&
    result.dom.host && result.dom.shadow;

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
