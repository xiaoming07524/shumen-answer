'use strict';
const port = process.argv[2] || '9350';
(async () => {
  const list = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  console.log(list.map((t) => t.type + ' ' + t.url).join('\n'));
  for (const t of list.filter((x) => x.type === 'service_worker')) {
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    let id = 0;
    const pending = new Map();
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    };
    const send = (method, params) => new Promise((res) => {
      const i = ++id;
      pending.set(i, res);
      ws.send(JSON.stringify({ id: i, method, params: params || {} }));
    });
    await send('Runtime.enable');
    const r = await send('Runtime.evaluate', {
      expression: `(async()=>{try{const m=chrome.runtime.getManifest();return {ok:true,name:m.name,perms:m.permissions,storage:typeof chrome.storage,keys:Object.keys(chrome).slice(0,20)}}catch(e){return {ok:false,err:String(e),chromeType:typeof chrome,keys:typeof chrome==='object'?Object.keys(chrome):[]}}})()`,
      awaitPromise: true,
      returnByValue: true
    });
    console.log(t.url, JSON.stringify(r.result && r.result.value));
    ws.close();
  }
})().catch((e) => { console.error(e); process.exit(1); });
