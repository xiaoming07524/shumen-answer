'use strict';
/* 双模型后台链路测试：node test/dual-e2e.js <cdp-port>（需先启动 mock-ai.js 和加载 test/ext-build 的 Edge） */
const port = process.argv[2] || '9356';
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

async function evalIn(cdp, expression) {
  const out = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (out.exceptionDetails) throw new Error('页面执行异常: ' + JSON.stringify(out.exceptionDetails));
  return out.result && out.result.value;
}

(async () => {
  const targets = await getTargets();
  const optPage = targets.find((t) => t.type === 'page' && /\/options\/options\.html$/.test(t.url));
  const extId = optPage ? new URL(optPage.url).host : '';
  const sw = targets.find((t) => t.type === 'service_worker' && /\/background\.js$/.test(t.url) && (!extId || t.url.indexOf(extId) >= 0));
  if (!sw) throw new Error('找不到扩展 service worker');
  const cdp = await connect(sw.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');

  const result = await evalIn(cdp, `(async () => {
    const base = 'http://127.0.0.1:${AI_PORT}/v1';
    const cfg = (model, key) => ({ baseUrl: base, apiKey: key, model: model, temperature: 0, timeout: 15000, jsonMode: true });
    async function run(modelA, modelB, cache) {
      const settings = {
        mode: 'ai',
        ai: Object.assign(cfg(modelA, 'key-a'), { useSearch: false }),
        aiB: cfg(modelB, 'key-b'),
        dual: { enabled: true },
        search: { enabled: false, limit: 8, timeout: 15000 },
        behavior: { concurrency: 1, autoFill: false, skipAnswered: false, overwrite: true, autoSubmit: false, autoSubmitDelay: 8, saveToBank: false, cache: !!cache, cacheDays: 30 },
        panel: { collapsed: false }
      };
      await chrome.storage.local.set({ aa_settings_v1: settings });
      return await solveOne({
        id: 'd1', type: 1, stem: '中国的首都是？', blanks: 0,
        options: [{ key: 'A', text: '北京' }, { key: 'B', text: '上海' }, { key: 'C', text: '广州' }]
      });
    }
    const agree1 = await run('agree-a', 'agree-b', true);
    const agreeCache = await run('agree-a', 'agree-b', true);
    return {
      agree: agree1,
      agreeCache: agreeCache,
      conflict: await run('disagree-a', 'disagree-b', false),
      single: await run('agree-a', 'fail-b', false)
    };
  })()`);

  console.log('一致:', JSON.stringify(result.agree));
  console.log('一致缓存:', JSON.stringify(result.agreeCache));
  console.log('不一致:', JSON.stringify(result.conflict));
  console.log('单模型:', JSON.stringify(result.single));

  cdp.close();
  const a = result.agree || {};
  const ac = result.agreeCache || {};
  const c = result.conflict || {};
  const s = result.single || {};
  const ok = a.ok && a.agreed && a.answer === 'A' && Array.isArray(a.models) && a.models.length === 2 &&
    ac.ok && ac.source === 'cache' && ac.agreed && Array.isArray(ac.models) && ac.models.length === 2 &&
    c.ok && c.conflict && c.answer == null && Array.isArray(c.models) &&
    c.models[0] && c.models[0].answer === 'A' && c.models[1] && c.models[1].answer === 'C' &&
    s.ok && s.single && s.answer === 'A' && String(s.warning || '').indexOf('模型B') >= 0;
  if (!ok) {
    console.error('RESULT: FAIL');
    process.exit(1);
  }
  console.log('RESULT: PASS');
})().catch((e) => {
  console.error('FAIL', e && e.stack ? e.stack : e);
  process.exit(1);
});
