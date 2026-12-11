'use strict';
/* Node 单元测试：node test/test-core.js */
const assert = require('assert');
const AA = require('../lib/core.js');

let passed = 0;
function ok(name, fn) {
  try {
    fn();
    passed++;
    console.log('  ✓ ' + name);
  } catch (e) {
    console.error('  ✗ ' + name);
    throw e;
  }
}

console.log('core.js 单元测试');

ok('stripHtml / decodeEntities', () => {
  const s = AA.stripHtml('<p>你好&nbsp;世界 &amp; 中国</p><script>x</script>');
  assert.ok(s.includes('你好 世界 & 中国'), s);
  assert.ok(!s.includes('x'));
});

ok('cleanStem 去题号与题型标签', () => {
  assert.strictEqual(AA.cleanStem('1. 【单选题】中国的首都是？'), '中国的首都是？');
  assert.strictEqual(AA.cleanStem('（2）多选题：下列哪些属于水果？'), '下列哪些属于水果？');
});

ok('similarity 中文近似', () => {
  const s = AA.similarity('中国的首都是哪里？', '中国首都是哪里');
  assert.ok(s > 0.8, String(s));
  assert.strictEqual(AA.similarity('北京', '北京'), 1);
  assert.ok(AA.similarity('北京', '上海') < 0.2);
});

ok('questionHash 稳定', () => {
  const q = { type: 1, stem: '中国的首都是？', options: [{ key: 'A', text: '北京' }] };
  assert.strictEqual(AA.questionHash(q), AA.questionHash(JSON.parse(JSON.stringify(q))));
  assert.notStrictEqual(AA.questionHash(q), AA.questionHash({ type: 1, stem: '中国的首都是？', options: [{ key: 'A', text: '上海' }] }));
});

ok('validateAnswer 单选/多选', () => {
  const q1 = { type: 1, options: [{ key: 'A' }, { key: 'B' }, { key: 'C' }] };
  assert.strictEqual(AA.validateAnswer(q1, { answer: 'b' }).answer, 'B');
  const q2 = { type: 2, options: [{ key: 'A' }, { key: 'B' }, { key: 'C' }] };
  assert.strictEqual(AA.validateAnswer(q2, { answer: 'C、A' }).answer, 'AC');
  assert.strictEqual(AA.validateAnswer(q1, { answer: 'Z' }), null);
});

ok('validateAnswer 填空', () => {
  const q = { type: 3, blanks: 2 };
  assert.deepStrictEqual(AA.validateAnswer(q, { answers: ['北京', '上海'] }).answer, ['北京', '上海']);
  assert.deepStrictEqual(AA.validateAnswer(q, { answer: '北京|上海' }).answer, ['北京', '上海']);
  assert.deepStrictEqual(AA.validateAnswer(q, { answer: '北京' }).answer, ['北京', '']);
});

ok('matchBank 精确与近似', () => {
  const q = { type: 1, stem: '中国的首都是哪里？', options: [{ key: 'A', text: '北京' }, { key: 'B', text: '上海' }] };
  const bank = [{ type: 1, stem: '中国首都是哪里', options: [{ text: '北京' }, { text: '上海' }], answer: 'A' }];
  const hit = AA.matchBank(bank, q);
  assert.ok(hit && hit.item.answer === 'A', JSON.stringify(hit));
  assert.ok(hit.score > 0.8);
});

ok('parseAIJson 容忍代码块与尾逗号', () => {
  const o = AA.parseAIJson('```json\n{"answer":"A","confidence":0.9,}\n```');
  assert.strictEqual(o.answer, 'A');
  assert.strictEqual(o.confidence, 0.9);
});

ok('parseBingRss', () => {
  const xml = '<?xml version="1.0"?><rss><channel><item><title>测试&lt;题&gt;</title><description><![CDATA[正确答案：A]]></description><link>https://x.test</link></item></channel></rss>';
  const items = AA.parseBingRss(xml);
  assert.strictEqual(items.length, 1);
  assert.strictEqual(items[0].title, '测试<题>');
  assert.ok(items[0].snippet.includes('正确答案：A'));
});

ok('heuristicAnswer 显式字母', () => {
  const q = { type: 1, stem: '中国的首都是？', options: [{ key: 'A', text: '北京' }, { key: 'B', text: '上海' }] };
  const r = AA.heuristicAnswer(q, [{ title: '题目', snippet: '正确答案：A' }]);
  assert.ok(r && r.answer === 'A', JSON.stringify(r));
});

ok('buildSearchQueries 有引号与题型', () => {
  const q = { type: 2, stem: '下列哪些属于水果？', options: [{ key: 'A', text: '苹果' }, { key: 'B', text: '白菜' }] };
  const qs = AA.buildSearchQueries(q);
  assert.ok(qs.length >= 2);
  assert.ok(qs[0].includes('"下列哪些属于水果？"'));
  assert.ok(qs[0].includes('正确答案'));
});

ok('fromPlatform 平台答案', () => {
  const q = { type: 2, options: [{ key: 'A' }, { key: 'B' }, { key: 'C' }] };
  const r = AA.fromPlatform(q, { correctArray: ['C', 'A'] });
  assert.ok(r && r.answer === 'AC', JSON.stringify(r));
});

ok('answerText 展示', () => {
  assert.strictEqual(AA.answerText({ type: 2 }, { answer: 'AC' }), 'AC');
  assert.ok(AA.answerText({ type: 3 }, { answer: ['北京', '上海'] }).includes('第2空'));
});

ok('answersEqual 双模型对比', () => {
  const single = { type: 1, options: [{ key: 'A' }, { key: 'B' }] };
  assert.strictEqual(AA.answersEqual(single, { answer: 'A' }, { answer: 'a' }), true);
  assert.strictEqual(AA.answersEqual(single, { answer: 'A' }, { answer: 'B' }), false);

  const multi = { type: 2, options: [{ key: 'A' }, { key: 'B' }, { key: 'C' }] };
  assert.strictEqual(AA.answersEqual(multi, { answer: 'AC' }, { answer: 'CA' }), true);
  assert.strictEqual(AA.answersEqual(multi, { answer: 'AC' }, { answer: 'A' }), false);

  const fill = { type: 3, blanks: 2 };
  assert.strictEqual(AA.answersEqual(fill, { answer: ['北京', '上海'] }, { answer: ['北京', '上海'] }), true);
  assert.strictEqual(AA.answersEqual(fill, { answer: ['北京', '上海'] }, { answer: ['北京', '广州'] }), false);

  const short = { type: 4 };
  assert.strictEqual(AA.answersEqual(short, { answer: '这是参考答案' }, { answer: '这是参考答案' }), true);
  assert.strictEqual(AA.answersEqual(short, { answer: '这是参考答案' }, { answer: '完全不同的回答' }), false);
});

ok('pickBetterAnswer 选择更优答案', () => {
  const q = { type: 4 };
  const short = { answer: '要点一', confidence: 0.8 };
  const long = { answer: '要点一，并补充说明。', confidence: 0.78 };
  assert.strictEqual(AA.pickBetterAnswer(q, short, long).answer, long.answer);
  const q2 = { type: 2, options: [{ key: 'A' }, { key: 'C' }] };
  assert.strictEqual(AA.pickBetterAnswer(q2, { answer: 'AC', confidence: 0.7 }, { answer: 'CA', confidence: 0.9 }).confidence, 0.9);
});

console.log('\n全部通过：' + passed + ' 项');
