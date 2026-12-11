'use strict';
/* AI 调用链路测试：需要先启动 mock-ai.js 和加载 test/ext-build 的 Edge
 * 用法：node test/ai-e2e.js <cdp-port>
 */
const port = process.argv[2] || '9342';
const AI_PORT = 8125;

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
    ws.onerror = () => reject(new Error('WS 连接失败'));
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
  if (!sw) throw new Error('找不到扩展 service worker');
  const cdp = await connect(sw.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');

  const out = await cdp.send('Runtime.evaluate', {
    expression: `(async () => {
      const ai = { baseUrl: 'http://127.0.0.1:${AI_PORT}/v1', apiKey: 'test-key', model: 'mock-model', temperature: 0, timeout: 15000, useSearch: false, jsonMode: true };
      const settings = {
        mode: 'ai',
        ai: ai,
        search: { enabled: false, limit: 8, timeout: 15000 },
        behavior: { concurrency: 1, autoFill: false, skipAnswered: false, overwrite: true, autoSubmit: false, autoSubmitDelay: 8, saveToBank: false, cache: false, cacheDays: 30 },
        panel: { collapsed: false }
      };
      await chrome.storage.local.set({ aa_settings_v1: settings });
      const solved = await solveOne({
        id: 'ai1', type: 1, stem: '中国的首都是？', blanks: 0,
        options: [{ key: 'A', text: '北京' }, { key: 'B', text: '上海' }, { key: 'C', text: '广州' }]
      });
      const tested = await testAI(ai);
      return { solved: solved, tested: tested, manifest: chrome.runtime.getManifest().version };
    })()`,
    awaitPromise: true,
    returnByValue: true
  });

  if (out.exceptionDetails) {
    console.error('执行异常:', JSON.stringify(out.exceptionDetails, null, 2));
    process.exit(2);
  }
  const value = out.result && out.result.value;
  console.log('解题:', JSON.stringify(value.solved));
  console.log('测试连接:', JSON.stringify(value.tested));

  let last = {};
  try {
    const res = await fetch('http://127.0.0.1:' + AI_PORT + '/last');
    last = await res.json();
  } catch (e) { /* ignore */ }
  const prompt = JSON.stringify(last);
  console.log('请求模型:', last.model);
  console.log('请求含题目:', prompt.indexOf('中国的首都') >= 0);
  console.log('请求含 JSON 模式:', !!(last.response_format && last.response_format.type === 'json_object'));

  cdp.close();

  const ok = value.solved && value.solved.ok && value.solved.source === 'ai' && value.solved.answer === 'A' &&
    value.tested && value.tested.ok &&
    last.model === 'mock-model' && prompt.indexOf('中国的首都') >= 0 &&
    last.response_format && last.response_format.type === 'json_object';

  if (!ok) {
    console.error('RESULT: FAIL');
    process.exit(1);
  }
  console.log('RESULT: PASS');
})().catch((e) => {
  console.error('FAIL', e && e.stack ? e.stack : e);
  process.exit(1);
});
