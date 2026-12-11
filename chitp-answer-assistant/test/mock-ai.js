'use strict';
/* 本地 OpenAI 兼容 mock，用于验证 AI 调用链路：node test/mock-ai.js 8125 */
const http = require('http');

const port = Number(process.argv[2] || 8125);
let lastBody = null;
let lastSolve = null;

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/last') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(lastSolve || lastBody || {}));
    return;
  }
  let raw = '';
  req.on('data', (chunk) => { raw += chunk; });
  req.on('end', () => {
    try { lastBody = JSON.parse(raw); } catch (e) { lastBody = { raw: raw }; }
    const prompt = JSON.stringify(lastBody);
    if (prompt.indexOf('中国的首都') >= 0) lastSolve = lastBody;
    const model = String((lastBody && lastBody.model) || '');
    if (model.indexOf('fail-b') >= 0) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: { message: 'mock model B failure', type: 'mock_error' } }));
      return;
    }
    let answer;
    if (model.indexOf('disagree-b') >= 0) {
      answer = { answer: 'C', confidence: 0.9, reason: 'mock disagree B' };
    } else if (prompt.indexOf('中国的首都') >= 0) {
      answer = { answer: 'A', confidence: 0.93, reason: 'mock ai' };
    } else {
      answer = { answer: 'AC', confidence: 0.88, reason: 'mock ai' };
    }
    const payload = {
      id: 'chatcmpl-mock',
      object: 'chat.completion',
      model: (lastBody && lastBody.model) || 'mock-model',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: JSON.stringify(answer) },
          finish_reason: 'stop'
        }
      ],
      usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 }
    };
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(payload));
  });
});

server.listen(port, '127.0.0.1', () => console.log('mock AI on http://127.0.0.1:' + port));
