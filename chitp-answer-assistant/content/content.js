/* =========================================================================
 * content.js — 答题页识别、面板、自动填充
 * 目标站点：https://stu.chitp.harbourmooc.com/*
 * ========================================================================= */
(function () {
  'use strict';

  const HOST = location.hostname;
  const IS_TARGET = /(^|\.)chitp\.harbourmooc\.com$/i.test(HOST);
  const IS_TEST = /(?:\?|&)assist_test=1(?:&|$)/.test(location.search) ||
    HOST === '127.0.0.1' || HOST === 'localhost';
  if (!IS_TARGET && !IS_TEST) return;
  if (window.__AA_LOADED__) return;
  window.__AA_LOADED__ = true;

  const AA = window.AA;
  if (!AA) {
    console.error('[作业助手] core.js 未加载');
    return;
  }

  const DEFAULT_SETTINGS = {
    mode: 'auto',
    ai: {
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: '',
      model: 'deepseek-chat',
      temperature: 0,
      timeout: 45000,
      useSearch: true,
      jsonMode: true
    },
    aiB: {
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: '',
      model: 'deepseek-chat',
      temperature: 0,
      timeout: 45000,
      jsonMode: true
    },
    dual: { enabled: true },
    search: { enabled: true, limit: 8, timeout: 15000 },
    behavior: {
      concurrency: 3,
      autoFill: true,
      skipAnswered: true,
      overwrite: false,
      autoSubmit: false,
      autoSubmitDelay: 8,
      saveToBank: true,
      cache: true,
      cacheDays: 30
    },
    panel: { collapsed: false }
  };

  const state = {
    root: null,
    host: null,
    panel: null,
    questions: [],
    results: new Map(),
    settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
    busy: false,
    scanning: false,
    autoTimer: null,
    autoLeft: 0,
    route: location.hash,
    scanTimer: null,
    modalOnOk: null,
    bankCount: 0
  };

  /* ------------------------------ 工具函数 ------------------------------ */

  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  function merge(base, extra) {
    const out = clone(base);
    if (!extra || typeof extra !== 'object') return out;
    Object.keys(extra).forEach(function (k) {
      const v = extra[k];
      if (v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object') {
        out[k] = Object.assign({}, out[k], v);
      } else if (v !== undefined) {
        out[k] = v;
      }
    });
    return out;
  }

  function esc(s) { return AA.escapeHtml(s); }

  function visible(el) {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    return !!(rect.width && rect.height) && getComputedStyle(el).visibility !== 'hidden' &&
      getComputedStyle(el).display !== 'none';
  }

  function textOf(el) {
    if (!el) return '';
    return String(el.innerText || el.textContent || '').replace(/\u00a0/g, ' ').replace(/[ \t]+/g, ' ').trim();
  }

  function sleep(ms) {
    return new Promise(function (r) { setTimeout(r, ms); });
  }

  function send(message) {
    return new Promise(function (resolve, reject) {
      try {
        chrome.runtime.sendMessage(message, function (res) {
          const err = chrome.runtime.lastError;
          if (err) reject(new Error(err.message || '扩展通信失败'));
          else resolve(res);
        });
      } catch (e) {
        reject(e);
      }
    });
  }

  /* ------------------------------ 题目解析 ------------------------------ */

  function buildPlatformMap() {
    const map = new Map();
    try {
      const keys = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && /^(?:hmwkQues|entQues)/.test(key)) keys.push(key);
      }
      // 有当前作业 ID 时只读当前作业，避免旧作业里同名 ID 串答案
      let preferred = '';
      try {
        const info = JSON.parse(localStorage.getItem('examInfo') || 'null');
        if (info && info.id != null) preferred = 'hmwkQues' + info.id;
      } catch (e) { /* ignore */ }
      const chosen = preferred && keys.indexOf(preferred) >= 0 ? [preferred] : keys;

      chosen.forEach(function (key) {
        let data;
        try { data = JSON.parse(localStorage.getItem(key)); } catch (e) { return; }
        const sections = Array.isArray(data) ? data : (data && data.titleItems) || [];
        sections.forEach(function (sec) {
          (sec.questionItems || []).forEach(function (item) {
            const vo = item.questionEditVo || item;
            if (!vo) return;
            const id = item.id != null ? item.id : vo.id;
            if (id != null) map.set(String(id), vo);
          });
        });
      });
    } catch (e) { /* ignore */ }
    return map;
  }

  function findVueQuestion(el) {
    let node = el;
    let depth = 0;
    while (node && depth < 6) {
      const vm = node.__vue__;
      if (vm) {
        const stack = [vm];
        let guard = 0;
        while (stack.length && guard < 80) {
          const cur = stack.shift();
          guard++;
          const q = cur.question || (cur.$props && cur.$props.question);
          if (q && (q.title || q.items)) return q;
          const kids = cur.$children || [];
          for (let i = 0; i < kids.length; i++) stack.push(kids[i]);
        }
      }
      node = node.parentElement;
      depth++;
    }
    return null;
  }

  function parseOptions(el) {
    const labels = Array.prototype.slice.call(el.querySelectorAll('.el-radio, .el-checkbox'));
    const out = [];
    const seen = new Set();
    labels.forEach(function (label, i) {
      const input = label.querySelector('input');
      let key = input && input.value ? String(input.value).trim().toUpperCase() : '';
      if (!key) {
        const prefix = label.querySelector('.question-prefix');
        if (prefix) key = textOf(prefix).replace(/[^A-Za-z]/g, '').toUpperCase();
      }
      if (!key) key = String.fromCharCode(65 + i);
      if (seen.has(key)) return;
      seen.add(key);

      const contentEl = label.querySelector('.q-item-span-content');
      let text = contentEl ? textOf(contentEl) : '';
      if (!text) {
        text = textOf(label).replace(/^[A-Ha-h][.、)）:：]?\s*/, '');
      }
      const alts = [];
      label.querySelectorAll('img').forEach(function (img) {
        const alt = img.getAttribute('alt') || img.getAttribute('title');
        if (alt) alts.push(alt);
      });
      if (alts.length) text += ' [图片:' + alts.join('；') + ']';
      out.push({ key: key, text: text });
    });
    return out;
  }

  function parseQuestion(el, index, platformMap) {
    const id = el.id && /^question-/.test(el.id) ? el.id.replace(/^question-/, '') : (el.id || ('q' + index));
    const titleEl = el.querySelector('.q-title') || el.querySelector('.question-title') || el.querySelector('.timu-title');
    let stem = titleEl ? textOf(titleEl) : textOf(el.querySelector('.el-form-item__content') || el);
    stem = AA.cleanStem(stem);
    if (!stem) return null;

    const options = parseOptions(el);
    const fillInputs = Array.prototype.slice.call(el.querySelectorAll('textarea.question-input'));
    const allTextareas = Array.prototype.slice.call(el.querySelectorAll('textarea'));
    const answerTextareas = allTextareas.filter(function (t) {
      return !/答题原因/.test(t.getAttribute('placeholder') || '');
    });

    let type = 0;
    if (el.querySelector('.el-checkbox-group')) type = 2;
    else if (el.querySelector('.el-radio-group')) type = 1;
    else if (fillInputs.length) type = 3;
    else if (answerTextareas.length) type = 4;
    else if (options.length >= 2) type = 2;
    else if (options.length === 1) type = 1;
    if (!type) return null;

    let currentAnswer = null;
    if (type === 1) {
      const checked = el.querySelector('.el-radio-group input[type="radio"]:checked') ||
        el.querySelector('input[type="radio"]:checked');
      if (checked) currentAnswer = String(checked.value || '').toUpperCase();
    } else if (type === 2) {
      const checked = Array.prototype.slice.call(el.querySelectorAll('.el-checkbox-group input[type="checkbox"]:checked'));
      if (checked.length) currentAnswer = checked.map(function (i) { return String(i.value || '').toUpperCase(); }).sort();
    } else if (type === 3) {
      const vals = fillInputs.map(function (t) { return t.value.trim(); });
      if (vals.some(Boolean)) currentAnswer = vals;
    } else {
      const t = answerTextareas[0];
      if (t && t.value.trim()) currentAnswer = t.value.trim();
    }

    const q = {
      id: String(id),
      index: index + 1,
      type: type,
      stem: stem,
      options: options,
      blanks: type === 3 ? Math.max(1, fillInputs.length) : 0,
      currentAnswer: currentAnswer,
      platformAnswer: null,
      key: String(id) + '#' + index,
      hash: ''
    };
    q.hash = AA.questionHash(q);

    if (platformMap && platformMap.has(String(id))) {
      const pa = AA.fromPlatform(q, platformMap.get(String(id)));
      if (pa) q.platformAnswer = pa;
    }
    if (!q.platformAnswer) {
      const vo = findVueQuestion(el);
      if (vo) {
        const pa = AA.fromPlatform(q, vo);
        if (pa) q.platformAnswer = pa;
      }
    }

    return q;
  }

  function collectQuestions() {
    let nodes = Array.prototype.slice.call(document.querySelectorAll('.exam-question-item'));
    if (!nodes.length) {
      nodes = Array.prototype.slice.call(document.querySelectorAll('[id^="question-"].question-item, .exam-question-item, .question-item'));
    }
    const platformMap = buildPlatformMap();
    const out = [];
    nodes.forEach(function (el, i) {
      if (!visible(el)) return;
      const q = parseQuestion(el, i, platformMap);
      if (q) out.push(q);
    });
    return out;
  }

  function scan(force) {
    if (state.scanning) return state.questions;
    if (state.busy && !force) return state.questions;
    state.scanning = true;
    try {
      const qs = collectQuestions();
      const old = state.results;
      const next = new Map();
      qs.forEach(function (q) {
        const prev = old.get(q.key) || Array.from(old.values()).find(function (r) { return r.hash === q.hash; });
        if (prev && prev.hash === q.hash) next.set(q.key, prev);
      });
      state.questions = qs;
      state.results = next;
      if (qs.length && state.settings.panel.collapsed) {
        // 首次识别到题目时自动展开
        setCollapsed(false, true);
      }
      render();
      return qs;
    } finally {
      state.scanning = false;
    }
  }

  /* ------------------------------ 填入答案 ------------------------------ */

  function setNativeValue(el, value) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && desc.set) desc.set.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function findQuestionEl(q) {
    let el = q.id ? document.getElementById('question-' + q.id) : null;
    if (!el || !el.classList.contains('exam-question-item')) {
      const list = document.querySelectorAll('.exam-question-item');
      el = list[q.index - 1] || null;
    }
    return el;
  }

  /**
   * 直接设置 checked 再派发 change，而不是 input.click()。
   * Element UI 的 checkbox 在 DOM checked 与 Vue model 不同步时，
   * click() 会按 DOM 的旧状态取反，可能把该选项从 model 里删掉；
   * 这里显式写入目标状态，change 事件让 v-model 按目标值处理。
   */
  function setChoiceState(label, checked) {
    const input = label.querySelector('input');
    if (!input) {
      if (checked) label.click();
      return false;
    }
    if (input.checked !== checked) input.checked = checked;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }

  function choiceKey(label) {
    const input = label.querySelector('input');
    if (!input) return '';
    return input.value ? String(input.value).trim().toUpperCase() : '';
  }

  function answerLetters(value) {
    return (Array.isArray(value) ? value.join('') : String(value == null ? '' : value))
      .toUpperCase()
      .replace(/[^A-Z]/g, '');
  }

  function findChoiceByKey(el, key, selector) {
    const labels = Array.prototype.slice.call(el.querySelectorAll(selector));
    for (let i = 0; i < labels.length; i++) {
      if (choiceKey(labels[i]) === key) return labels[i];
    }
    return null;
  }

  function readCheckboxKeys(el) {
    let inputs = Array.prototype.slice.call(el.querySelectorAll('.el-checkbox-group input[type="checkbox"]:checked'));
    if (!inputs.length) {
      inputs = Array.prototype.slice.call(el.querySelectorAll('.el-checkbox input:checked'));
    }
    return inputs.map(function (input) { return String(input.value || '').toUpperCase(); }).filter(Boolean).sort();
  }

  /**
   * 多选不能在同一轮循环里连续 click：Element UI 的 checkbox-group 要等
   * Vue nextTick 才把新的 answerList 回写到 props，连续点击会基于旧数组
   * 覆盖前一个选项。这里逐项点击，每次等一次渲染，最后回读校验并重试。
   */
  async function fillMultiSelect(el, wanted, clearExtra) {
    const keys = Array.from(wanted);
    for (let pass = 0; pass < 4; pass++) {
      let changed = false;

      for (const key of keys) {
        const label = findChoiceByKey(el, key, '.el-checkbox');
        if (!label) continue;
        setChoiceState(label, true);
        changed = true;
        await sleep(160);
      }

      if (clearExtra) {
        const labels = Array.prototype.slice.call(el.querySelectorAll('.el-checkbox'));
        for (const label of labels) {
          const key = choiceKey(label);
          if (key && !wanted.has(key)) {
            const input = label.querySelector('input');
            if (input && input.checked) {
              setChoiceState(label, false);
              changed = true;
              await sleep(160);
            }
          }
        }
      }

      await sleep(180);
      const checked = readCheckboxKeys(el);
      const desired = keys.slice().sort();
      const match = checked.length === desired.length &&
        checked.every(function (k, i) { return k === desired[i]; });
      if (match) return true;
      if (!changed) await sleep(150);
    }
    return false;
  }

  async function fillQuestionNow(q, result, force) {
    if (!result || result.answer == null) return { ok: false, error: '没有答案' };
    const el = findQuestionEl(q);
    if (!el) return { ok: false, error: '页面上找不到这道题' };

    const behavior = state.settings.behavior;
    if (q.currentAnswer != null && !force && !behavior.overwrite) {
      return { ok: true, skipped: true, message: '已有答案，未覆盖' };
    }

    if (q.type === 1) {
      const key = answerLetters(result.answer).slice(0, 1);
      const label = findChoiceByKey(el, key, '.el-radio');
      if (label) setChoiceState(label, true);
    } else if (q.type === 2) {
      const wanted = new Set(answerLetters(result.answer).split('').filter(Boolean));
      await fillMultiSelect(el, wanted, true);
    } else if (q.type === 3) {
      const arr = Array.isArray(result.answer) ? result.answer : AA.splitFill(result.answer);
      const inputs = Array.prototype.slice.call(el.querySelectorAll('textarea.question-input'));
      inputs.forEach(function (t, i) {
        if (arr[i] != null && String(arr[i]).length) setNativeValue(t, String(arr[i]));
      });
    } else {
      const textareas = Array.prototype.slice.call(el.querySelectorAll('textarea')).filter(function (t) {
        return !/答题原因/.test(t.getAttribute('placeholder') || '');
      });
      if (textareas[0]) setNativeValue(textareas[0], String(result.answer));
    }

    await sleep(140);

    // 回读验证
    let ok = true;
    if (q.type === 1) {
      const checked = el.querySelector('input[type="radio"]:checked');
      ok = !!(checked && String(checked.value).toUpperCase() === answerLetters(result.answer).slice(0, 1));
    } else if (q.type === 2) {
      const checked = Array.prototype.slice.call(el.querySelectorAll('input[type="checkbox"]:checked'))
        .map(function (i) { return String(i.value).toUpperCase(); }).sort();
      const want = answerLetters(result.answer).split('').sort();
      ok = checked.join('') === want.join('');
    } else if (q.type === 3) {
      const arr = Array.isArray(result.answer) ? result.answer : AA.splitFill(result.answer);
      const inputs = Array.prototype.slice.call(el.querySelectorAll('textarea.question-input'));
      ok = inputs.every(function (t, i) { return !arr[i] || t.value.trim() === String(arr[i]).trim(); });
    } else {
      const t = Array.prototype.slice.call(el.querySelectorAll('textarea')).find(function (x) {
        return !/答题原因/.test(x.getAttribute('placeholder') || '');
      });
      ok = !!(t && t.value.trim() === String(result.answer).trim());
    }

    const fresh = parseQuestion(el, q.index - 1, null);
    if (fresh) q.currentAnswer = fresh.currentAnswer;

    return ok ? { ok: true } : { ok: false, error: '已尝试填写，但页面未确认（可能被前端重置）' };
  }

  // 同一道题同时触发两次填入时（例如连续点两个模型），串行执行，避免后一次被前一次清空
  const fillChains = new Map();
  function fillQuestion(q, result, force) {
    const key = q.key || q.id || String(q.index);
    const prev = fillChains.get(key) || Promise.resolve();
    const run = prev.catch(function () {}).then(function () {
      return fillQuestionNow(q, result, force);
    });
    fillChains.set(key, run);
    run.then(function () {
      if (fillChains.get(key) === run) fillChains.delete(key);
    }, function () {
      if (fillChains.get(key) === run) fillChains.delete(key);
    });
    return run;
  }

  async function chooseCandidate(q, idx) {
    const r = resultOf(q);
    if (!r || !Array.isArray(r.models) || !r.models[idx]) return;
    const m = r.models[idx];
    if (m.answer == null) {
      toast('模型' + (m.label || (idx + 1)) + '没有给出答案', 'warn');
      return;
    }
    const v = AA.validateAnswer(q, { answer: m.answer, confidence: m.confidence, reason: m.reason });
    if (!v) {
      toast('该模型答案格式无法填入，请手动修改', 'warn');
      return;
    }
    const next = Object.assign({}, r, {
      status: 'done',
      answer: v.answer,
      confidence: v.confidence,
      source: 'dual-choice',
      sourceName: '模型' + (m.label || (idx + 1)),
      chosen: idx,
      fillError: '',
      error: ''
    });
    state.results.set(q.key, next);
    render();
    const out = await fillQuestion(q, next, true);
    const cur = resultOf(q);
    if (cur) {
      cur.fillError = out.ok ? '' : out.error;
      render();
    }
    toast(out.ok ? '已采用模型' + (m.label || (idx + 1)) + '的答案' : '采用失败：' + out.error, out.ok ? 'ok' : 'warn');
  }

  async function fillAll() {
    if (state.busy) { toast('正在处理，请稍候'); return; }
    const targets = state.questions.filter(function (q) {
      const r = state.results.get(q.key);
      return r && r.status === 'done' && r.answer != null;
    });
    const pending = state.questions.filter(function (q) {
      const r = state.results.get(q.key);
      return r && (r.status === 'conflict' || r.status === 'single');
    }).length;
    if (!targets.length) {
      toast(pending ? '有 ' + pending + ' 题答案冲突/待确认，请先在面板选择' : '还没有可填入的答案，请先点「智能答题」', pending ? 'warn' : '');
      return;
    }

    state.busy = true;
    render();
    let ok = 0;
    let fail = 0;
    for (const q of targets) {
      const r = state.results.get(q.key);
      const out = await fillQuestion(q, r, true);
      if (out.ok) ok++;
      else { fail++; r.fillError = out.error; r.error = out.error; }
      render();
    }
    state.busy = false;
    render();
    toast(
      '已填入 ' + ok + ' 题' + (fail ? '，' + fail + ' 题需手动检查' : '') + (pending ? '，还有 ' + pending + ' 题待选择' : ''),
      (fail || pending) ? 'warn' : 'ok'
    );
  }

  /* ------------------------------ 智能答题 ------------------------------ */

  function resultOf(q) {
    return state.results.get(q.key) || null;
  }

  function setStatus(q, patch) {
    const cur = state.results.get(q.key) || { hash: q.hash, status: 'idle' };
    const next = Object.assign({}, cur, patch, { hash: q.hash });
    state.results.set(q.key, next);
    render();
    return next;
  }

  async function solveQuestion(q) {
    setStatus(q, { status: 'solving', error: '', answer: undefined, models: [] });
    const payload = {
      id: q.id,
      type: q.type,
      stem: q.stem,
      options: q.options,
      blanks: q.blanks,
      platformAnswer: q.platformAnswer || null
    };

    let res;
    try {
      res = await send({ type: 'AA_SOLVE', question: payload });
    } catch (e) {
      res = { ok: false, error: (e && e.message) || '扩展后台无响应' };
    }

    if (res && res.ok) {
      if (res.conflict) {
        setStatus(q, {
          status: 'conflict',
          answer: null,
          confidence: null,
          models: res.models || [],
          source: 'dual-conflict',
          sourceName: '答案不一致',
          reason: res.reason || '两个模型答案不一致，请选择一个',
          warning: '',
          error: ''
        });
        return 'conflict';
      }

      if (res.single) {
        setStatus(q, {
          status: 'single',
          answer: res.answer,
          confidence: res.confidence,
          models: res.models || [],
          source: 'dual-single',
          sourceName: '仅一个模型',
          reason: res.reason || '',
          warning: res.warning || '',
          error: ''
        });
        return 'single';
      }

      setStatus(q, {
        status: 'done',
        answer: res.answer,
        confidence: res.confidence,
        models: res.models || [],
        agreed: !!res.agreed,
        source: res.source,
        sourceName: res.sourceName,
        reason: res.reason || '',
        warning: res.warning || '',
        error: ''
      });
      if (state.settings.behavior.autoFill) {
        const out = await fillQuestion(q, res, false);
        const cur = resultOf(q);
        if (cur) {
          cur.fillError = out.ok ? '' : out.error;
          render();
        }
      }
      return 'done';
    }

    setStatus(q, {
      status: 'error',
      error: (res && res.error) || '没有找到答案'
    });
    return 'error';
  }

  async function solveAll() {
    if (state.busy) { toast('正在答题中，请稍候'); return; }
    scan(true);
    if (!state.questions.length) {
      toast('没有识别到题目，请进入作业答题页');
      return;
    }

    const behavior = state.settings.behavior;
    const targets = [];
    state.questions.forEach(function (q) {
      const r = resultOf(q);
      const prevBad = !!(r && r.fillError);
      if (q.currentAnswer != null && q.currentAnswer !== '' && behavior.skipAnswered && !behavior.overwrite && !prevBad) {
        if (!r || r.status !== 'skip') {
          state.results.set(q.key, {
            hash: q.hash,
            status: 'skip',
            answer: q.currentAnswer,
            confidence: 1,
            source: 'existing',
            sourceName: '已作答',
            reason: '页面上已有答案，按设置跳过'
          });
        }
        return;
      }
      if (r && r.status === 'done' && !behavior.overwrite && !prevBad) return;
      targets.push(q);
    });
    render();

    if (!targets.length) {
      toast('所有题目都已有答案了');
      if (behavior.autoSubmit) scheduleAutoSubmit();
      return;
    }

    state.busy = true;
    render();
    const concurrency = Math.max(1, Math.min(5, Number(behavior.concurrency) || 3));
    let cursor = 0;
    let ok = 0;
    let fail = 0;
    let conflict = 0;
    let single = 0;

    async function worker() {
      while (cursor < targets.length) {
        const q = targets[cursor++];
        const outcome = await solveQuestion(q);
        if (outcome === 'done') ok++;
        else if (outcome === 'conflict') conflict++;
        else if (outcome === 'single') single++;
        else fail++;
        await sleep(120);
      }
    }

    const workers = [];
    for (let i = 0; i < Math.min(concurrency, targets.length); i++) workers.push(worker());
    await Promise.all(workers);

    state.busy = false;
    render();
    const skipped = state.questions.length - targets.length;
    const parts = ['成功 ' + ok + ' 题'];
    if (conflict) parts.push('冲突 ' + conflict + ' 题');
    if (single) parts.push('待确认 ' + single + ' 题');
    if (fail) parts.push('失败 ' + fail + ' 题');
    if (skipped) parts.push('跳过 ' + skipped + ' 题');
    toast('完成：' + parts.join('，'), (fail || conflict || single) ? 'warn' : 'ok');

    if (behavior.autoSubmit && fail === 0 && conflict === 0 && single === 0) {
      const low = state.questions.filter(function (q) {
        const r = resultOf(q);
        return r && r.status === 'done' && (r.confidence == null || r.confidence < 0.6);
      });
      if (low.length) {
        toast('有 ' + low.length + ' 题置信度较低，已取消自动提交，请先核对', 'warn');
      } else {
        scheduleAutoSubmit();
      }
    }
  }

  /* ------------------------------ 自动提交 ------------------------------ */

  function findPageButton(keyword, root) {
    const scope = root || document;
    const nodes = Array.prototype.slice.call(scope.querySelectorAll('button, .el-button, a'));
    for (let i = 0; i < nodes.length; i++) {
      const t = textOf(nodes[i]).replace(/\s+/g, '');
      if (t.indexOf(keyword) >= 0 && visible(nodes[i])) return nodes[i];
    }
    return null;
  }

  async function doSubmit() {
    clearAutoTimer();
    const btn = findPageButton('提交试卷') || findPageButton('提交');
    if (!btn) {
      toast('页面上没有找到「提交试卷」按钮');
      return false;
    }
    btn.click();

    let confirm = null;
    for (let i = 0; i < 12 && !confirm; i++) {
      await sleep(200);
      const dialogs = Array.prototype.slice.call(document.querySelectorAll('.el-dialog, .el-message-box')).filter(visible);
      for (const d of dialogs) {
        confirm = findPageButton('确认提交', d) || findPageButton('确定', d) || findPageButton('确认', d);
        if (confirm) break;
      }
      if (!confirm) confirm = findPageButton('确认提交');
    }

    if (confirm) {
      confirm.click();
      toast('已点击确认提交', 'ok');
      await sleep(1200);
      return true;
    }
    toast('已点击提交，但没有找到确认按钮，请手动确认', 'warn');
    return false;
  }

  function clearAutoTimer() {
    if (state.autoTimer) {
      clearInterval(state.autoTimer);
      state.autoTimer = null;
    }
    state.autoLeft = 0;
    const box = state.root && state.root.getElementById('aa-countdown');
    if (box) box.hidden = true;
    render();
  }

  function scheduleAutoSubmit() {
    if (!state.settings.behavior.autoSubmit) return;
    if (state.autoTimer) clearInterval(state.autoTimer);
    state.autoLeft = Math.max(3, Number(state.settings.behavior.autoSubmitDelay) || 8);
    const box = state.root.getElementById('aa-countdown');
    const label = state.root.getElementById('aa-countdown-text');
    if (box) box.hidden = false;

    function tick() {
      if (label) label.textContent = state.autoLeft + ' 秒后自动提交试卷，点击右侧取消';
      if (state.autoLeft <= 0) {
        clearAutoTimer();
        doSubmit();
        return;
      }
      state.autoLeft--;
    }
    tick();
    state.autoTimer = setInterval(tick, 1000);
  }

  /* ------------------------------ 渲染 ------------------------------ */

  const CSS = `
  :host { all: initial; }
  * { box-sizing: border-box; }
  .aa-panel {
    position: fixed; right: 18px; bottom: 18px; width: 404px; max-width: calc(100vw - 24px);
    background: #fff; color: #1f2937; border: 1px solid #e5e7eb; border-radius: 16px;
    box-shadow: 0 18px 50px rgba(15,23,42,.22), 0 2px 8px rgba(15,23,42,.08);
    font: 13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
    z-index: 2147483646; overflow: hidden; user-select: none;
  }
  .aa-panel.collapsed { display: none; }
  .aa-head {
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    padding: 11px 12px 10px; background: linear-gradient(135deg,#1d4ed8,#2563eb 55%,#3b82f6);
    color: #fff; cursor: grab; touch-action: none;
  }
  .aa-head:active { cursor: grabbing; }
  .aa-brand { display: flex; align-items: center; gap: 9px; min-width: 0; }
  .aa-logo {
    width: 30px; height: 30px; border-radius: 9px; background: rgba(255,255,255,.18);
    border: 1px solid rgba(255,255,255,.35); display: grid; place-items: center;
    font-weight: 800; font-size: 16px; letter-spacing: -.5px; flex: 0 0 auto;
  }
  .aa-brand b { display: block; font-size: 14px; letter-spacing: .2px; }
  .aa-brand small { display: block; font-size: 10.5px; opacity: .78; margin-top: 1px; }
  .aa-headbtns { display: flex; gap: 4px; }
  .aa-headbtns button {
    width: 28px; height: 28px; border: 0; border-radius: 8px; background: rgba(255,255,255,.14);
    color: #fff; font-size: 15px; cursor: pointer; line-height: 1;
  }
  .aa-headbtns button:hover { background: rgba(255,255,255,.28); }
  .aa-meta { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 9px 12px 0; }
  .aa-pill { font-size: 11.5px; color: #1d4ed8; background: #eff6ff; border: 1px solid #dbeafe; padding: 2px 8px; border-radius: 999px; }
  .aa-mode { font-size: 11px; color: #6b7280; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 230px; }
  .aa-mode[data-act] { cursor: pointer; }
  .aa-mode[data-act]:hover { color: #1d4ed8; text-decoration: underline; }
  .aa-hint {
    margin: 7px 12px 0; padding: 6px 8px; border-radius: 7px;
    font-size: 10.5px; line-height: 1.5; color: #92400e;
    background: #fffbeb; border: 1px solid #fde68a;
  }
  .aa-hint[hidden] { display: none; }
  .aa-toolbar { display: grid; grid-template-columns: 1fr 1.25fr 1fr; gap: 6px; padding: 9px 12px 7px; }
  .aa-btn {
    border: 1px solid #d1d5db; background: #fff; color: #374151; border-radius: 9px;
    padding: 7px 8px; font-size: 12.5px; font-weight: 600; cursor: pointer; white-space: nowrap;
    transition: background .15s,border-color .15s,transform .05s;
  }
  .aa-btn:hover { background: #f9fafb; border-color: #9ca3af; }
  .aa-btn:active { transform: translateY(1px); }
  .aa-btn.primary { background: #2563eb; border-color: #2563eb; color: #fff; }
  .aa-btn.primary:hover { background: #1d4ed8; }
  .aa-btn.danger { background: #fff; border-color: #fecaca; color: #dc2626; }
  .aa-btn.danger:hover { background: #fef2f2; border-color: #f87171; }
  .aa-btn:disabled { opacity: .5; cursor: not-allowed; }
  .aa-progress { height: 3px; background: #f1f5f9; margin: 0 12px; border-radius: 99px; overflow: hidden; }
  .aa-progress i { display: block; height: 100%; width: 0; background: linear-gradient(90deg,#22c55e,#16a34a); transition: width .25s; }
  .aa-list { padding: 6px 8px 8px; max-height: min(52vh, 430px); overflow: auto; overscroll-behavior: contain; }
  .aa-list::-webkit-scrollbar { width: 6px; }
  .aa-list::-webkit-scrollbar-thumb { background: #d1d5db; border-radius: 99px; }
  .aa-row {
    display: flex; gap: 8px; align-items: flex-start; padding: 8px 7px; border-radius: 10px;
    border: 1px solid transparent; cursor: pointer;
  }
  .aa-row:hover { background: #f8fafc; border-color: #eef2f7; }
  .aa-row.flash { animation: aa-flash 1.2s; }
  @keyframes aa-flash { 0% { background:#fef9c3; } 100% { background: transparent; } }
  .aa-num {
    flex: 0 0 auto; width: 20px; height: 20px; margin-top: 1px; border-radius: 6px;
    background: #f1f5f9; color: #475569; font-size: 11px; font-weight: 700;
    display: grid; place-items: center;
  }
  .aa-main { flex: 1 1 auto; min-width: 0; }
  .aa-rowtop { display: flex; align-items: flex-start; gap: 5px; }
  .aa-type {
    flex: 0 0 auto; font-size: 10px; line-height: 16px; padding: 0 5px; border-radius: 4px;
    background: #f5f3ff; color: #7c3aed; border: 1px solid #ede9fe; margin-top: 1px;
  }
  .aa-stem {
    font-size: 12.5px; color: #111827; line-height: 1.45; display: -webkit-box;
    -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; word-break: break-word;
  }
  .aa-sub {
    margin-top: 3px; font-size: 11px; color: #9ca3af; white-space: nowrap; overflow: hidden;
    text-overflow: ellipsis;
  }
  .aa-right { flex: 0 0 auto; width: 74px; display: flex; flex-direction: column; align-items: flex-end; gap: 3px; }
  .aa-right.wide { width: 112px; }
  .aa-dual { display: flex; flex-direction: column; gap: 3px; width: 100%; }
  .aa-chip {
    max-width: 74px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    border: 1px solid #bfdbfe; background: #eff6ff; color: #1d4ed8; border-radius: 7px;
    padding: 3px 6px; font: 700 12px/1.2 ui-monospace,SFMono-Regular,Consolas,monospace;
    cursor: pointer;
  }
  .aa-chip:hover { background: #dbeafe; }
  .aa-chip.ghost { color: #9ca3af; border-color: #e5e7eb; background: #fafafa; font-weight: 500; }
  .aa-chip.low { border-color: #fde68a; background: #fffbeb; color: #b45309; }
  .aa-chip.dual { width: 100%; max-width: none; text-align: left; font-size: 10.5px; padding: 3px 5px; }
  .aa-chip.dual.selected { border-color: #16a34a; background: #f0fdf4; color: #15803d; }
  .aa-chip.dual.agree { border-color: #bbf7d0; background: #f0fdf4; color: #15803d; cursor: default; }
  .aa-chip.dual.fail { color: #9ca3af; border-color: #e5e7eb; background: #f9fafb; cursor: not-allowed; }
  .aa-src { font-size: 9.5px; color: #9ca3af; white-space: nowrap; }
  .aa-mini {
    border: 0; background: transparent; color: #2563eb; font-size: 9.5px;
    padding: 0; cursor: pointer; white-space: nowrap;
  }
  .aa-mini:hover { text-decoration: underline; }
  .aa-status { font-size: 10px; color: #9ca3af; white-space: nowrap; }
  .aa-status.done { color: #16a34a; }
  .aa-status.error { color: #dc2626; }
  .aa-status.skip { color: #6b7280; }
  .aa-status.conflict { color: #b45309; }
  .aa-spin {
    display: inline-block; width: 10px; height: 10px; border: 2px solid #bfdbfe;
    border-top-color: #2563eb; border-radius: 50%; animation: aa-spin .8s linear infinite;
    vertical-align: -1px; margin-right: 3px;
  }
  @keyframes aa-spin { to { transform: rotate(360deg); } }
  .aa-empty { padding: 26px 20px 30px; text-align: center; color: #6b7280; font-size: 12.5px; }
  .aa-empty b { display: block; color: #374151; font-size: 13.5px; margin-bottom: 5px; }
  .aa-empty small { color: #9ca3af; }
  .aa-foot {
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    padding: 8px 12px 10px; border-top: 1px solid #f1f5f9; background: #fcfdff;
  }
  .aa-auto { display: flex; align-items: center; gap: 5px; font-size: 11px; color: #6b7280; cursor: pointer; }
  .aa-auto input { accent-color: #2563eb; }
  .aa-foot .aa-btn { padding: 5px 10px; }
  .aa-drawer { display: none; padding: 4px 12px 12px; border-top: 1px dashed #e5e7eb; background: #fbfdff; max-height: 64vh; overflow: auto; }
  .aa-drawer.open { display: block; }
  .aa-drawer-head { display: flex; align-items: center; justify-content: space-between; font-weight: 700; color: #374151; margin: 8px 0 6px; }
  .aa-drawer-head button { border: 0; background: transparent; font-size: 18px; color: #9ca3af; cursor: pointer; }
  .aa-subhead { font-size: 10.5px; font-weight: 700; color: #2563eb; margin: 10px 0 4px; padding-top: 7px; border-top: 1px solid #eef2f7; }
  .aa-check { display: flex; align-items: flex-start; gap: 6px; font-size: 11px; color: #4b5563; margin: 7px 0; cursor: pointer; }
  .aa-check input { accent-color: #2563eb; margin-top: 2px; }
  .aa-field { display: block; margin-bottom: 7px; }
  .aa-field span { display: block; font-size: 10.5px; color: #6b7280; margin-bottom: 2px; }
  .aa-field input, .aa-field select {
    width: 100%; border: 1px solid #d1d5db; border-radius: 7px; padding: 5px 7px;
    font-size: 12px; background: #fff; color: #111827; outline: none;
  }
  .aa-field input:focus, .aa-field select:focus { border-color: #2563eb; box-shadow: 0 0 0 2px #dbeafe; }
  .aa-drawer-actions { display: flex; gap: 6px; margin-top: 4px; }
  .aa-note { margin-top: 7px; font-size: 10px; line-height: 1.5; color: #b45309; background: #fffbeb; border: 1px solid #fde68a; border-radius: 7px; padding: 5px 7px; }
  .aa-countdown {
    position: absolute; left: 0; right: 0; bottom: 0; padding: 7px 12px;
    background: #fffbeb; border-top: 1px solid #fde68a; color: #92400e; font-size: 11.5px;
    display: flex; align-items: center; justify-content: space-between; gap: 6px;
  }
  .aa-countdown[hidden] { display: none !important; }
  .aa-countdown button { border: 1px solid #f59e0b; background: #fff; color: #b45309; border-radius: 6px; padding: 2px 7px; cursor: pointer; font-size: 11px; }
  .aa-toast {
    position: absolute; left: 50%; bottom: 54px; transform: translateX(-50%) translateY(8px);
    background: #111827; color: #fff; padding: 7px 12px; border-radius: 8px; font-size: 11.5px;
    opacity: 0; pointer-events: none; transition: all .2s; max-width: 90%; text-align: center; z-index: 5;
  }
  .aa-toast.show { opacity: 1; transform: translateX(-50%) translateY(0); }
  .aa-toast.warn { background: #b45309; }
  .aa-toast.ok { background: #15803d; }
  .aa-modal { position: absolute; inset: 0; background: rgba(15,23,42,.38); display: grid; place-items: center; z-index: 10; }
  .aa-modal[hidden] { display: none; }
  .aa-modal-box { width: 92%; background: #fff; border-radius: 12px; padding: 14px; box-shadow: 0 18px 50px rgba(0,0,0,.25); user-select: text; }
  .aa-modal-title { font-weight: 700; font-size: 13px; color: #111827; }
  .aa-modal-tip { font-size: 10.5px; color: #6b7280; margin: 5px 0 8px; line-height: 1.5; }
  .aa-modal textarea {
    width: 100%; height: 82px; resize: vertical; border: 1px solid #d1d5db; border-radius: 8px;
    padding: 7px 8px; font-size: 12.5px; font-family: inherit; outline: none;
  }
  .aa-modal textarea:focus { border-color: #2563eb; box-shadow: 0 0 0 2px #dbeafe; }
  .aa-modal-actions { display: flex; justify-content: flex-end; gap: 6px; margin-top: 8px; }
  .aa-ball {
    position: fixed; right: 18px; bottom: 18px; width: 52px; height: 52px; border-radius: 50%;
    background: linear-gradient(135deg,#1d4ed8,#3b82f6); color: #fff; display: none;
    place-items: center; box-shadow: 0 10px 30px rgba(37,99,235,.42); cursor: pointer;
    z-index: 2147483646; font: 800 18px/1 -apple-system,"Segoe UI",sans-serif; border: 2px solid #fff;
  }
  .aa-ball.show { display: grid; }
  .aa-ball b {
    position: absolute; top: -3px; right: -3px; min-width: 19px; height: 19px; padding: 0 4px;
    border-radius: 99px; background: #ef4444; color: #fff; font-size: 10px; line-height: 19px;
    text-align: center; border: 2px solid #fff;
  }
  `;

  const HTML = `
  <div class="aa-panel" id="aa-panel">
    <div class="aa-head" id="aa-drag">
      <div class="aa-brand">
        <div class="aa-logo">A</div>
        <div><b>作业助手</b><small id="aa-ver">ChitP · 识别 / 搜索 / 作答</small></div>
      </div>
      <div class="aa-headbtns">
        <button type="button" data-act="settings" title="快捷设置">⚙</button>
        <button type="button" data-act="collapse" title="收起面板">–</button>
      </div>
    </div>
    <div class="aa-meta">
      <span class="aa-pill" id="aa-count">未扫描</span>
      <span class="aa-mode" id="aa-mode" data-act="settings" title="点击配置模型 A/B 与双模型">读取设置中…</span>
    </div>
    <div class="aa-hint" id="aa-hint" hidden></div>
    <div class="aa-toolbar">
      <button type="button" class="aa-btn" data-act="scan">扫描题目</button>
      <button type="button" class="aa-btn primary" data-act="solve">智能答题</button>
      <button type="button" class="aa-btn" data-act="fill">填入全部</button>
    </div>
    <div class="aa-progress"><i id="aa-bar"></i></div>
    <div class="aa-list" id="aa-list"></div>
    <div class="aa-empty" id="aa-empty">
      <b>还没有识别到题目</b>
      进入「我的作业」→「开始答题」后，面板会自动扫描。<br>
      <small>如果页面已经打开，点上面的「扫描题目」。</small>
    </div>
    <div class="aa-drawer" id="aa-drawer">
      <div class="aa-drawer-head"><span>快捷设置</span><button type="button" data-act="settings-close">×</button></div>
      <label class="aa-field"><span>解题模式</span>
        <select id="aa-mode-select">
          <option value="auto">自动：题库 → 搜索 → AI</option>
          <option value="ai">优先 AI（带搜索参考）</option>
          <option value="search">只用搜索（不调用 AI）</option>
          <option value="bank">只用本地题库</option>
        </select>
      </label>
      <div class="aa-subhead">模型 A</div>
      <label class="aa-field"><span>API 地址（OpenAI 兼容）</span><input id="aa-base" spellcheck="false" placeholder="https://api.deepseek.com/v1"></label>
      <label class="aa-field"><span>API Key（只保存在本机）</span><input id="aa-key" type="password" spellcheck="false" placeholder="sk-..."></label>
      <label class="aa-field"><span>模型</span><input id="aa-model" spellcheck="false" placeholder="deepseek-chat"></label>
      <label class="aa-check"><input type="checkbox" id="aa-dual-enabled"> 启用双模型对比（需再填模型 B）</label>
      <div class="aa-subhead">模型 B</div>
      <label class="aa-field"><span>API 地址</span><input id="aa-base-b" spellcheck="false" placeholder="https://api.deepseek.com/v1"></label>
      <label class="aa-field"><span>API Key</span><input id="aa-key-b" type="password" spellcheck="false" placeholder="sk-..."></label>
      <label class="aa-field"><span>模型</span><input id="aa-model-b" spellcheck="false" placeholder="deepseek-chat"></label>
      <div class="aa-drawer-actions">
        <button type="button" class="aa-btn primary" data-act="settings-save">保存</button>
        <button type="button" class="aa-btn" data-act="clear-cache">清除缓存</button>
      </div>
      <div class="aa-note">双模型一致才自动填入；不一致时面板显示 M1 / M2 两个答案，点一个采用，不会自动交卷。若模型 A/B 使用自定义 API 域名，请到扩展「选项」页保存一次以授权网络访问。答题时不要切换到其他标签页：平台会统计切屏次数，达到上限会自动交卷。</div>
    </div>
    <div class="aa-foot">
      <label class="aa-auto"><input type="checkbox" id="aa-auto-submit"> 答完自动提交</label>
      <button type="button" class="aa-btn danger" data-act="submit">提交试卷</button>
    </div>
    <div class="aa-countdown" id="aa-countdown" hidden>
      <span id="aa-countdown-text"></span>
      <button type="button" data-act="cancel-submit">取消</button>
    </div>
    <div class="aa-toast" id="aa-toast"></div>
    <div class="aa-modal" id="aa-modal" hidden>
      <div class="aa-modal-box">
        <div class="aa-modal-title" id="aa-modal-title">修改答案</div>
        <div class="aa-modal-tip" id="aa-modal-tip"></div>
        <textarea id="aa-modal-input" spellcheck="false"></textarea>
        <div class="aa-modal-actions">
          <button type="button" class="aa-btn" data-act="modal-cancel">取消</button>
          <button type="button" class="aa-btn primary" id="aa-modal-ok" data-act="modal-save">保存并填入</button>
        </div>
      </div>
    </div>
  </div>
  <div class="aa-ball" id="aa-ball" data-act="expand"><span>A</span><b id="aa-ball-count">0</b></div>
  `;

  function ensurePanel() {
    if (state.root) return;
    let host = document.getElementById('aa-assist-host');
    if (host) host.remove();
    host = document.createElement('div');
    host.id = 'aa-assist-host';
    host.style.all = 'initial';
    document.documentElement.appendChild(host);
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = '<style>' + CSS + '</style>' + HTML;
    state.host = host;
    state.root = root;
    state.panel = root.getElementById('aa-panel');
    try {
      const ver = chrome.runtime && chrome.runtime.getManifest ? chrome.runtime.getManifest().version : '';
      if (ver) root.getElementById('aa-ver').textContent = 'ChitP · v' + ver;
    } catch (e) { /* ignore */ }

    root.addEventListener('click', onPanelClick);
    root.getElementById('aa-auto-submit').addEventListener('change', function (e) {
      const on = !!e.target.checked;
      saveSettings({ behavior: { autoSubmit: on } });
      if (on) toast('已开启：全部答完后会倒计时自动提交');
      else clearAutoTimer();
      render();
    });
    setupDrag();
    root.getElementById('aa-ball').addEventListener('click', function () { setCollapsed(false); });
  }

  function setupDrag() {
    const head = state.root.getElementById('aa-drag');
    const panel = state.panel;
    let drag = null;
    head.addEventListener('pointerdown', function (e) {
      if (e.target.closest('button')) return;
      const rect = panel.getBoundingClientRect();
      drag = { x: e.clientX, y: e.clientY, left: rect.left, top: rect.top, w: rect.width, h: rect.height };
      panel.style.right = 'auto';
      panel.style.bottom = 'auto';
      panel.style.left = rect.left + 'px';
      panel.style.top = rect.top + 'px';
      try { head.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    });
    head.addEventListener('pointermove', function (e) {
      if (!drag) return;
      const left = Math.max(6, Math.min(window.innerWidth - drag.w - 6, drag.left + e.clientX - drag.x));
      const top = Math.max(6, Math.min(window.innerHeight - Math.min(drag.h, window.innerHeight) - 6, drag.top + e.clientY - drag.y));
      panel.style.left = left + 'px';
      panel.style.top = top + 'px';
    });
    head.addEventListener('pointerup', function () { drag = null; });
    head.addEventListener('pointercancel', function () { drag = null; });
  }

  function setCollapsed(collapsed, silent) {
    state.settings.panel.collapsed = !!collapsed;
    if (state.panel) state.panel.classList.toggle('collapsed', !!collapsed);
    const ball = state.root && state.root.getElementById('aa-ball');
    if (ball) ball.classList.toggle('show', !!collapsed);
    if (!silent) saveSettings({ panel: { collapsed: !!collapsed } });
    if (!collapsed) render();
  }

  function toast(message, type) {
    if (!state.root) return;
    const el = state.root.getElementById('aa-toast');
    if (!el) return;
    el.textContent = message;
    el.className = 'aa-toast show' + (type ? ' ' + type : '');
    clearTimeout(toast._timer);
    toast._timer = setTimeout(function () { el.className = 'aa-toast'; }, 2600);
  }

  function modeLabel() {
    const mode = state.settings.mode;
    const hasKey = !!(state.settings.ai && state.settings.ai.apiKey);
    if (mode === 'bank') return '仅题库';
    if (mode === 'search') return '仅搜索（必应）';
    const dual = !!(state.settings.dual && state.settings.dual.enabled);
    if (dual) {
      const a = state.settings.ai || {};
      const b = state.settings.aiB || {};
      if (!a.apiKey || !b.apiKey) return '双模型 · 配置不完整（点⚙）';
      return '双模型 · ' + AA.truncate(a.model || 'A', 11) + ' + ' + AA.truncate(b.model || 'B', 11);
    }
    if (hasKey) return '单模型 · ' + state.settings.ai.model;
    return '单模型 · 未配置 AI';
  }

  function statusHtml(q) {
    const r = resultOf(q);
    if (!r) return '<span class="aa-status">待答</span>';
    if (r.status === 'solving') return '<span class="aa-status"><span class="aa-spin"></span>解题中</span>';
    if (r.status === 'error') return '<span class="aa-status error">失败</span>';
    if (r.status === 'skip') return '<span class="aa-status skip">已作答</span>';
    if (r.status === 'conflict') return '<span class="aa-status conflict">答案不一致</span>';
    if (r.status === 'single') return '<span class="aa-status conflict">仅一个模型</span>';
    if (r.status === 'done') {
      if (r.fillError) return '<span class="aa-status error">需检查</span>';
      if (Array.isArray(r.models) && r.models.length >= 2 && r.source !== 'dual-choice') return '<span class="aa-status done">✓ 双模型一致</span>';
      if (state.settings.behavior.autoFill) return '<span class="aa-status done">✓ 已填入</span>';
      return '<span class="aa-status done">已出答案</span>';
    }
    return '<span class="aa-status">待答</span>';
  }

  function modelChipTitle(q, m, i) {
    const label = 'M' + (i + 1);
    const text = m && m.answer != null ? AA.answerText(q, m) : '没有答案';
    const reason = m && (m.error || m.reason) ? '：' + (m.error || m.reason) : '';
    return label + ' · ' + ((m && m.model) || '') + '：' + text + reason;
  }

  function dualChipsHtml(q, r) {
    const agreed = !!r.agreed || r.source === 'dual';
    return '<div class="aa-dual">' + (r.models || []).map(function (m, i) {
      const label = 'M' + (i + 1);
      if (!m || m.answer == null) {
        return '<button type="button" class="aa-chip dual fail" disabled title="' + esc(modelChipTitle(q, m, i)) + '">' + label + ' 失败</button>';
      }
      if (agreed) {
        return '<span class="aa-chip dual agree" title="' + esc(modelChipTitle(q, m, i) + '（两模型一致）') + '">' +
          esc(label + ' ' + AA.answerChip(q, m)) + '</span>';
      }
      const active = r.chosen === i ? ' selected' : '';
      return '<button type="button" class="aa-chip dual' + active + '" data-act="choose" data-key="' + esc(q.key) + '" data-choice="' + i + '" title="' + esc(modelChipTitle(q, m, i) + '（点击采用）') + '">' +
        esc(label + ' ' + AA.answerChip(q, m)) + '</button>';
    }).join('') + '</div>';
  }

  function render() {
    if (!state.root) return;
    const list = state.root.getElementById('aa-list');
    const empty = state.root.getElementById('aa-empty');
    const count = state.root.getElementById('aa-count');
    const mode = state.root.getElementById('aa-mode');
    const bar = state.root.getElementById('aa-bar');
    const auto = state.root.getElementById('aa-auto-submit');
    if (!list) return;

    const total = state.questions.length;
    let done = 0;
    state.questions.forEach(function (q) {
      const r = resultOf(q);
      if (r && (r.status === 'done' || r.status === 'skip')) done++;
    });

    count.textContent = total ? '已识别 ' + total + ' 题' : '未扫描';
    mode.textContent = modeLabel();
    const hintEl = state.root.getElementById('aa-hint');
    if (hintEl) {
      let hint = '';
      const modeNow = state.settings.mode;
      const dualOn = !!(state.settings.dual && state.settings.dual.enabled);
      const aKey = !!(state.settings.ai && state.settings.ai.apiKey);
      const bKey = !!(state.settings.aiB && state.settings.aiB.apiKey);
      if (modeNow !== 'bank' && modeNow !== 'search') {
        if (dualOn && (!aKey || !bKey)) {
          hint = '双模型已开启，但模型 A/B 的 API Key 不完整；点右上角 ⚙ 补全后再答题。';
        } else if (!dualOn && bKey) {
          hint = '检测到模型 B 已配置，但双模型对比未启用；点右上角 ⚙ 勾选「启用双模型对比」。';
        }
      }
      hintEl.textContent = hint;
      hintEl.hidden = !hint;
    }
    bar.style.width = total ? Math.round((done / total) * 100) + '%' : '0%';
    auto.checked = !!state.settings.behavior.autoSubmit;

    const ballCount = state.root.getElementById('aa-ball-count');
    if (ballCount) ballCount.textContent = String(total);

    if (!total) {
      list.innerHTML = '';
      empty.style.display = 'block';
      return;
    }
    empty.style.display = 'none';

    const scrollTop = list.scrollTop;
    list.innerHTML = state.questions.map(function (q) {
      const r = resultOf(q);
      let chip;
      let wide = false;

      if (r && r.status === 'conflict' && Array.isArray(r.models) && r.models.length) {
        chip = dualChipsHtml(q, r);
        wide = true;
      } else if (r && r.status === 'single' && Array.isArray(r.models) && r.models.length) {
        // 一个成功一个失败：成功者可点采用，失败者显示为禁用的“失败”槽位
        chip = dualChipsHtml(q, r);
        wide = true;
      } else if (r && Array.isArray(r.models) && r.models.length >= 2 && r.answer != null) {
        // 双模型一致、或已选用其中一个模型：始终把两个模型的答案都显示出来
        chip = dualChipsHtml(q, r);
        wide = true;
      } else if (r && r.answer != null) {
        const low = r.confidence != null && r.confidence < 0.55;
        chip = '<button type="button" class="aa-chip' + (low ? ' low' : '') + '" data-act="edit" data-key="' + esc(q.key) + '" title="' + esc(AA.answerText(q, r) + '（点击修改）') + '">' +
          esc(AA.answerChip(q, r)) + '</button>';
      } else {
        chip = '<button type="button" class="aa-chip ghost" data-act="edit" data-key="' + esc(q.key) + '" title="手动填写">—</button>';
      }

      let src = '';
      const dualShown = !!(r && Array.isArray(r.models) && r.models.length >= 2);
      if (r && (r.status === 'conflict' || r.status === 'single' || dualShown)) {
        let label = r.sourceName || '';
        if (r.status === 'conflict') label = '点一个采用';
        else if (r.status === 'single') label = '点答案采用';
        else if (r.source === 'dual') label = '双模型一致';
        src = '<span class="aa-src">' + esc(label) + '</span>' +
          '<button type="button" class="aa-mini" data-act="edit" data-key="' + esc(q.key) + '">手动修改</button>';
      } else if (r && r.sourceName) {
        src = '<span class="aa-src">' + esc(r.sourceName) + '</span>';
      }

      const sub = q.options.length
        ? q.options.slice(0, 3).map(function (o) { return o.key + '. ' + AA.truncate(o.text, 18); }).join(' · ')
        : (q.type === 3 ? q.blanks + ' 个空' : (q.type === 4 ? '简答' : ''));
      return '<div class="aa-row" data-key="' + esc(q.key) + '" data-act="locate">' +
        '<div class="aa-num">' + q.index + '</div>' +
        '<div class="aa-main">' +
          '<div class="aa-rowtop"><span class="aa-type">' + (AA.TYPE_SHORT[q.type] || '题目') + '</span>' +
          '<span class="aa-stem">' + esc(q.stem) + '</span></div>' +
          (sub ? '<div class="aa-sub">' + esc(sub) + '</div>' : '') +
        '</div>' +
        '<div class="aa-right' + (wide ? ' wide' : '') + '">' + chip + src + statusHtml(q) + '</div>' +
      '</div>';
    }).join('');
    list.scrollTop = scrollTop;
  }

  /* ------------------------------ 面板交互 ------------------------------ */

  function onPanelClick(e) {
    const actEl = e.target.closest('[data-act]');
    if (!actEl) return;
    const act = actEl.getAttribute('data-act');
    const key = actEl.getAttribute('data-key');

    if (act === 'scan') {
      const qs = scan(true);
      toast(qs.length ? '已识别 ' + qs.length + ' 题' : '没有识别到题目，请确认已进入答题页', qs.length ? 'ok' : 'warn');
      return;
    }
    if (act === 'solve') { solveAll(); return; }
    if (act === 'fill') { fillAll(); return; }
    if (act === 'submit') { openConfirm('确认提交试卷？提交后将无法修改。', doSubmit); return; }
    if (act === 'settings') { toggleDrawer(); return; }
    if (act === 'settings-close') { toggleDrawer(false); return; }
    if (act === 'settings-save') { saveDrawer(); return; }
    if (act === 'clear-cache') { clearCache(); return; }
    if (act === 'collapse') { setCollapsed(true); return; }
    if (act === 'expand') { setCollapsed(false); return; }
    if (act === 'cancel-submit') { clearAutoTimer(); toast('已取消自动提交'); return; }
    if (act === 'choose') {
      const q = state.questions.find(function (x) { return x.key === key; });
      if (q) chooseCandidate(q, Number(actEl.getAttribute('data-choice')));
      return;
    }
    if (act === 'edit') {
      const q = state.questions.find(function (x) { return x.key === key; });
      if (q) openEdit(q);
      return;
    }
    if (act === 'locate') {
      const q = state.questions.find(function (x) { return x.key === key; });
      if (q) locate(q);
      return;
    }
    if (act === 'modal-cancel') { closeModal(); return; }
    if (act === 'modal-save') { saveModal(); return; }
  }

  function toggleDrawer(force) {
    const drawer = state.root.getElementById('aa-drawer');
    const open = force == null ? !drawer.classList.contains('open') : !!force;
    drawer.classList.toggle('open', open);
    if (open) {
      const s = state.settings;
      const b = s.aiB || {};
      state.root.getElementById('aa-mode-select').value = s.mode;
      state.root.getElementById('aa-base').value = s.ai.baseUrl || '';
      state.root.getElementById('aa-key').value = s.ai.apiKey || '';
      state.root.getElementById('aa-model').value = s.ai.model || '';
      state.root.getElementById('aa-dual-enabled').checked = !!(s.dual && s.dual.enabled);
      state.root.getElementById('aa-base-b').value = b.baseUrl || 'https://api.deepseek.com/v1';
      state.root.getElementById('aa-key-b').value = b.apiKey || '';
      state.root.getElementById('aa-model-b').value = b.model || '';
    }
  }

  async function saveDrawer() {
    const mode = state.root.getElementById('aa-mode-select').value;
    const baseUrl = state.root.getElementById('aa-base').value.trim();
    const apiKey = state.root.getElementById('aa-key').value.trim();
    const model = state.root.getElementById('aa-model').value.trim();
    const baseUrlB = state.root.getElementById('aa-base-b').value.trim();
    const apiKeyB = state.root.getElementById('aa-key-b').value.trim();
    const modelB = state.root.getElementById('aa-model-b').value.trim();
    const dualEnabled = state.root.getElementById('aa-dual-enabled').checked;
    await saveSettings({
      mode: mode,
      ai: { baseUrl: baseUrl, apiKey: apiKey, model: model },
      aiB: { baseUrl: baseUrlB, apiKey: apiKeyB, model: modelB },
      dual: { enabled: dualEnabled }
    });
    toggleDrawer(false);
    render();
    if (dualEnabled && (!apiKey || !apiKeyB)) {
      toast('双模型已开启，但模型 A/B 的 Key 不完整，将回退单模型', 'warn');
    } else if (dualEnabled) {
      toast('双模型已启用：答案一致自动填入，不一致时显示两个答案', 'ok');
    } else {
      toast(apiKey ? '设置已保存，可以开始答题' : '设置已保存（未填 API Key，将只用题库/搜索）', 'ok');
    }
  }

  async function clearCache() {
    try {
      await send({ type: 'AA_CLEAR_CACHE' });
      toast('缓存已清除', 'ok');
    } catch (e) {
      toast('清除失败：' + e.message, 'warn');
    }
  }

  function openConfirm(message, onOk) {
    const modal = state.root.getElementById('aa-modal');
    state.root.getElementById('aa-modal-title').textContent = '请确认';
    state.root.getElementById('aa-modal-tip').textContent = message;
    const input = state.root.getElementById('aa-modal-input');
    input.style.display = 'none';
    input.value = '';
    state.root.getElementById('aa-modal-ok').textContent = '确认提交';
    state.modalOnOk = onOk;
    modal.hidden = false;
    modal.setAttribute('data-mode', 'confirm');
  }

  function openEdit(q) {
    const r = resultOf(q);
    const modal = state.root.getElementById('aa-modal');
    state.root.getElementById('aa-modal-title').textContent = '第 ' + q.index + ' 题 · ' + (AA.TYPE_NAME[q.type] || '题目');
    let tip = '修改后会自动填入页面。';
    if (q.type === 1) tip += ' 单选填字母，如 A。';
    if (q.type === 2) tip += ' 多选填字母串，如 AC。';
    if (q.type === 3) tip += ' 多空用 | 分隔，如 北京|上海。';
    if (q.type === 4) tip += ' 简答直接填文字。';
    state.root.getElementById('aa-modal-tip').textContent = tip;
    const input = state.root.getElementById('aa-modal-input');
    input.style.display = 'block';
    input.value = r && r.answer != null ? (Array.isArray(r.answer) ? r.answer.join('|') : String(r.answer)) : '';
    state.root.getElementById('aa-modal-ok').textContent = '保存并填入';
    state.modalOnOk = null;
    state.modalQ = q;
    modal.hidden = false;
    modal.setAttribute('data-mode', 'edit');
    setTimeout(function () { input.focus(); input.select(); }, 30);
  }

  function closeModal() {
    const modal = state.root.getElementById('aa-modal');
    if (modal) modal.hidden = true;
    state.modalOnOk = null;
    state.modalQ = null;
  }

  async function saveModal() {
    if (state.modalQ) {
      const q = state.modalQ;
      const val = state.root.getElementById('aa-modal-input').value.trim();
      const raw = q.type === 3 ? { answer: val } : { answer: val };
      const v = AA.validateAnswer(q, raw);
      if (!v) {
        toast('答案格式不对，请检查', 'warn');
        return;
      }
      const result = {
        hash: q.hash,
        status: 'done',
        answer: v.answer,
        confidence: 1,
        source: 'manual',
        sourceName: '手动',
        reason: '手动修改'
      };
      state.results.set(q.key, result);
      closeModal();
      render();
      const out = await fillQuestion(q, result, true);
      toast(out.ok ? '已修改并填入' : ('已保存，但填入失败：' + out.error), out.ok ? 'ok' : 'warn');
      return;
    }
    const fn = state.modalOnOk;
    closeModal();
    if (typeof fn === 'function') await fn();
  }

  function locate(q) {
    const el = findQuestionEl(q);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const row = state.root.querySelector('.aa-row[data-key="' + CSS.escape(q.key) + '"]');
    if (row) {
      row.classList.remove('flash');
      void row.offsetWidth;
      row.classList.add('flash');
    }
    const pageEl = findQuestionEl(q);
    if (pageEl) {
      pageEl.style.transition = 'box-shadow .3s';
      pageEl.style.boxShadow = '0 0 0 3px #93c5fd';
      setTimeout(function () { pageEl.style.boxShadow = ''; }, 1200);
    }
  }

  /* ------------------------------ 设置同步 ------------------------------ */

  async function loadSettings() {
    try {
      const res = await send({ type: 'AA_GET_STATE' });
      if (res && res.ok) {
        state.settings = merge(DEFAULT_SETTINGS, res.settings);
        state.bankCount = res.bankCount || 0;
        if (res.version && state.root) {
          const verEl = state.root.getElementById('aa-ver');
          if (verEl) verEl.textContent = 'ChitP · v' + res.version;
        }
      }
    } catch (e) {
      state.settings = clone(DEFAULT_SETTINGS);
    }
  }

  function watchSettings() {
    if (!chrome.storage || !chrome.storage.onChanged) return;
    chrome.storage.onChanged.addListener(function (changes, area) {
      if (area !== 'local' || !changes.aa_settings_v1) return;
      state.settings = merge(DEFAULT_SETTINGS, changes.aa_settings_v1.newValue || {});
      render();
    });
  }

  async function saveSettings(patch) {
    state.settings = merge(state.settings, patch);
    try {
      await send({ type: 'AA_SET_SETTINGS', settings: state.settings });
    } catch (e) {
      toast('设置保存失败：' + e.message, 'warn');
    }
  }

  /* ------------------------------ 生命周期 ------------------------------ */

  function observe() {
    let timer = null;
    const obs = new MutationObserver(function () {
      if (timer) clearTimeout(timer);
      timer = setTimeout(function () {
        if (state.busy) return;
        const n = document.querySelectorAll('.exam-question-item').length;
        if (n !== state.questions.length || (n > 0 && state.questions.length === 0)) scan();
      }, 900);
    });
    obs.observe(document.documentElement, { childList: true, subtree: true });

    window.addEventListener('hashchange', function () {
      if (state.route === location.hash) return;
      state.route = location.hash;
      clearAutoTimer();
      state.results.clear();
      state.questions = [];
      render();
      setTimeout(function () { scan(true); }, 700);
    });
  }

  function exposeTestApi() {
    if (!IS_TEST) return;
    window.__AA_TEST__ = {
      scan: function () { return scan(true); },
      solveAll: solveAll,
      fillAll: fillAll,
      submit: doSubmit,
      getQuestions: function () { return clone(state.questions); },
      getResults: function () {
        const out = {};
        state.results.forEach(function (v, k) { out[k] = clone(v); });
        return out;
      },
      getSettings: function () { return clone(state.settings); },
      setSettings: saveSettings,
      isBusy: function () { return state.busy; }
    };
  }

  if (chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
      if (!msg || !msg.type) return;
      if (msg.type === 'AA_TOGGLE') {
        setCollapsed(!state.settings.panel.collapsed);
        if (sendResponse) sendResponse({ ok: true, collapsed: state.settings.panel.collapsed });
      } else if (msg.type === 'AA_SHOW') {
        setCollapsed(false);
        if (sendResponse) sendResponse({ ok: true });
      } else if (msg.type === 'AA_PAGE_STATE') {
        if (sendResponse) {
          sendResponse({
            ok: true,
            ready: true,
            count: state.questions.length,
            busy: state.busy,
            onExam: !!document.querySelector('.exam-question-item')
          });
        }
      } else if (msg.type === 'AA_RUN') {
        if (sendResponse) sendResponse({ ok: true, started: true });
        scan(true);
        solveAll();
      }
    });
  }


  async function init() {
    ensurePanel();
    await loadSettings();
    watchSettings();
    // 不在答题页时先收成悬浮球，识别到题目后 scan() 会自动展开
    const hasQuestions = !!document.querySelector('.exam-question-item');
    setCollapsed(!!state.settings.panel.collapsed || !hasQuestions, true);
    render();
    observe();
    setTimeout(function () { scan(true); }, 800);
    exposeTestApi();
    // 页面是 SPA，路由切换后 Vue 渲染有延迟，再补扫几次
    [1800, 3500, 6000].forEach(function (ms) {
      setTimeout(function () {
        if (!state.busy && !state.questions.length) scan(true);
      }, ms);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
