'use strict';
/* 生成用于本地 HTTP 测试的扩展副本（只改 content_scripts.matches 和 host_permissions） */
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const out = path.join(__dirname, 'ext-build');

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

for (const item of ['manifest.json', 'background.js', 'lib', 'content', 'options', 'popup', 'icons']) {
  const src = path.join(root, item);
  const dst = path.join(out, item);
  fs.cpSync(src, dst, { recursive: true });
}

const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
manifest.name = '作业助手 · ChitP（测试版）';
manifest.content_scripts[0].matches = ['http://127.0.0.1/*', 'http://localhost/*'];
manifest.host_permissions = (manifest.host_permissions || []).concat(['http://127.0.0.1/*', 'http://localhost/*']);
fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
console.log('test build ready:', out);
