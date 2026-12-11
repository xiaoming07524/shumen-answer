const fs = require('fs');
const path = require('path');
const root = 'C:/Users/12101/Desktop/chitp-answer-assistant';
let html = fs.readFileSync(path.join(root, 'test/mock-exam.html'), 'utf8');
html = html.replace(/\s*<script src="\.\.\/lib\/core\.js"><\/script>\s*<script src="\.\.\/content\/content\.js"><\/script>\s*<script src="run-dom-test\.js"><\/script>/, '');
html = html.replace('<pre id="test-output">测试等待中…</pre>', '<pre id="test-output">扩展模式：由 CDP 驱动</pre>');
fs.writeFileSync(path.join(root, 'test/mock-exam-ext.html'), html);
console.log('written mock-exam-ext.html', html.length);
