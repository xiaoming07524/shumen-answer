'use strict';
/* 生成面板截图：node test/screenshot.js <cdp-port> <out.png> */
const fs = require('fs');
const path = require('path');
const port = process.argv[2] || '9345';
const outFile = process.argv[3] || path.join(__dirname, '..', 'assets', 'panel.png');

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
      } else if (msg.method) events.push(msg);
    };
  });
}

async function evalIn(cdp, expression, contextId) {
  const out = await cdp.send('Runtime.evaluate', { expression, contextId, awaitPromise: true, returnByValue: true });
  if (out.exceptionDetails) throw new Error(JSON.stringify(out.exceptionDetails));
  return out.result && out.result.value;
}

(async () => {
  const targets = await getTargets();
  const optPage = targets.find((t) => t.type === 'page' && /\/options\/options\.html$/.test(t.url));
  const extId = optPage ? new URL(optPage.url).host : '';
  const sw = targets.find((t) => t.type === 'service_worker' && /\/background\.js$/.test(t.url) && (!extId || t.url.indexOf(extId) >= 0));
  if (sw) {
    const swCdp = await connect(sw.webSocketDebuggerUrl);
    await swCdp.send('Runtime.enable');
    await evalIn(swCdp, `(async () => {
      await chrome.storage.local.set({
        aa_settings_v1: {
          mode: 'bank',
          ai: { baseUrl: 'https://api.deepseek.com/v1', apiKey: '', model: 'deepseek-chat', temperature: 0, timeout: 45000, useSearch: false, jsonMode: true },
          search: { enabled: false, limit: 8, timeout: 15000 },
          behavior: { concurrency: 2, autoFill: true, skipAnswered: false, overwrite: true, autoSubmit: false, autoSubmitDelay: 8, saveToBank: false, cache: false, cacheDays: 30 },
          panel: { collapsed: false }
        },
        aa_bank_v1: [
          { type: 1, stem: '中国的首都是？', options: [{ key: 'A', text: '北京' }, { key: 'B', text: '上海' }, { key: 'C', text: '广州' }], answer: 'A', source: 'demo' },
          { type: 2, stem: '下列哪些属于水果？', options: [{ key: 'A', text: '苹果' }, { key: 'B', text: '白菜' }, { key: 'C', text: '香蕉' }], answer: 'AC', source: 'demo' },
          { type: 3, stem: '请填写中国的首都：______，中国最大的城市：______。', options: [], answer: ['北京', '上海'], source: 'demo' },
          { type: 4, stem: '请简述你选择这个答案的理由。', options: [], answer: '这是简答题的模拟答案。', source: 'demo' }
        ]
      });
      return true;
    })()`);
    swCdp.close();
  }

  const page = targets.find((t) => t.type === 'page' && /mock-exam-ext\.html/.test(t.url));
  if (!page) throw new Error('找不到模拟页');
  const cdp = await connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await sleep(1200);

  let contextId = null;
  for (let attempt = 0; attempt < 20 && !contextId; attempt++) {
    for (const ev of cdp.events.filter((e) => e.method === 'Runtime.executionContextCreated')) {
      const ctx = ev.params.context;
      try {
        if (await evalIn(cdp, 'typeof window.__AA_TEST__', ctx.id) === 'object') { contextId = ctx.id; break; }
      } catch (e) { /* ignore */ }
    }
    if (!contextId) await sleep(500);
  }
  if (!contextId) throw new Error('找不到 content script world');

  await evalIn(cdp, `(async () => {
    const t = window.__AA_TEST__;
    t.scan();
    t.solveAll();
    const start = Date.now();
    while (Date.now() - start < 25000) {
      const r = t.getResults();
      const vals = Object.keys(r).map((k) => r[k]);
      if (vals.length >= 4 && vals.every((v) => v.status === 'done' || v.status === 'error') && !t.isBusy()) break;
      await new Promise((res) => setTimeout(res, 150));
    }
    await new Promise((res) => setTimeout(res, 3200));
    return true;
  })()`, contextId);

  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, Buffer.from(shot.data, 'base64'));
  console.log('screenshot saved:', outFile);
  cdp.close();
})().catch((e) => {
  console.error('FAIL', e && e.stack ? e.stack : e);
  process.exit(1);
});
