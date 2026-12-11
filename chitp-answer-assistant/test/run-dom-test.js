'use strict';
/* 在模拟答题页里跑端到端测试，结果写进 #test-output */
(function () {
  const out = document.getElementById('test-output');
  const logs = [];

  function line(s) {
    logs.push(s);
    out.textContent = logs.join('\n');
    console.log(s);
  }

  function assert(cond, msg) {
    if (!cond) throw new Error(msg);
  }

  function waitFor(fn, timeout, label) {
    return new Promise(function (resolve, reject) {
      const start = Date.now();
      (function tick() {
        let v = false;
        try { v = fn(); } catch (e) { v = false; }
        if (v) return resolve(v);
        if (Date.now() - start > timeout) return reject(new Error('等待超时：' + label));
        setTimeout(tick, 60);
      })();
    });
  }

  (async function () {
    try {
      await waitFor(function () { return window.__AA_TEST__; }, 9000, '面板初始化');
      line('PASS 1/6 面板初始化');

      const qs = window.__AA_TEST__.scan();
      assert(qs.length === 4, '题目数量应为 4，实际 ' + qs.length);
      assert(qs.map(function (q) { return q.type; }).join(',') === '1,2,3,4', '题型识别错误：' + qs.map(function (q) { return q.type; }).join(','));
      assert(qs[0].options.length === 3, '单选选项数量错误');
      assert(qs[1].options.length === 3, '多选选项数量错误');
      assert(qs[2].blanks === 2, '填空题空数错误：' + qs[2].blanks);
      line('PASS 2/6 识别 4 题（单选/多选/填空/简答）');

      window.__AA_TEST__.solveAll();
      await waitFor(function () {
        const r = window.__AA_TEST__.getResults();
        const keys = Object.keys(r);
        return keys.length === 4 && keys.every(function (k) { return r[k].status === 'done' || r[k].status === 'error'; });
      }, 20000, '解题完成');

      const results = window.__AA_TEST__.getResults();
      const bad = Object.keys(results).filter(function (k) { return results[k].status !== 'done'; });
      assert(!bad.length, '存在失败题目：' + JSON.stringify(bad.map(function (k) { return results[k].error; })));
      line('PASS 3/6 四道题都拿到答案');

      await waitFor(function () { return !window.__AA_TEST__.isBusy(); }, 12000, '自动填完');
      await window.__AA_TEST__.fillAll();

      await waitFor(function () {
        return window.PAGE_STATE.q1 === 'B' &&
          window.PAGE_STATE.q2.join('') === 'AC' &&
          window.PAGE_STATE.q3[0] === '北京' &&
          window.PAGE_STATE.q3[1] === '上海' &&
          window.PAGE_STATE.q4.indexOf('简答题') >= 0;
      }, 8000, '页面状态更新');

      assert(window.PAGE_STATE.q1 === 'B', '单选未选中 B，实际 ' + window.PAGE_STATE.q1);
      assert(window.PAGE_STATE.q2.join('') === 'AC', '多选错误：' + window.PAGE_STATE.q2.join(''));
      assert(window.PAGE_STATE.q3[0] === '北京' && window.PAGE_STATE.q3[1] === '上海', '填空错误：' + window.PAGE_STATE.q3.join('|'));
      assert(window.PAGE_STATE.q4.indexOf('简答题') >= 0, '简答未填入：' + window.PAGE_STATE.q4);
      line('PASS 4/6 单选 / 多选 / 填空 / 简答全部填入正确');

      await window.__AA_TEST__.submit();
      await waitFor(function () { return window.PAGE_STATE.submitted; }, 6000, '提交确认');
      line('PASS 5/6 提交按钮与确认弹窗流程正常');

      assert(document.querySelectorAll('.exam-question-item').length === 4, '页面题目被误删');
      line('PASS 6/6 页面结构未被破坏');
      line('RESULT: PASS');
      out.setAttribute('data-result', 'PASS');
    } catch (e) {
      line('RESULT: FAIL');
      line(String(e && e.stack ? e.stack : e));
      out.setAttribute('data-result', 'FAIL');
    }
  })();
})();
