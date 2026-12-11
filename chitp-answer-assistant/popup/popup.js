'use strict';

const $ = (id) => document.getElementById(id);
const TARGET_RE = /^https:\/\/stu\.chitp\.harbourmooc\.com\//i;
let currentTab = null;

function send(message) {
  return new Promise((resolve, reject) => {
    try {
      chrome.runtime.sendMessage(message, (res) => {
        const err = chrome.runtime.lastError;
        if (err) reject(new Error(err.message || '扩展通信失败'));
        else resolve(res);
      });
    } catch (e) {
      reject(e);
    }
  });
}

function tabMessage(tabId, message) {
  return new Promise((resolve) => {
    try {
      chrome.tabs.sendMessage(tabId, message, (res) => {
        if (chrome.runtime.lastError) resolve(null);
        else resolve(res);
      });
    } catch (e) {
      resolve(null);
    }
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function ensureContentScript(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tabId },
      files: ['lib/core.js', 'content/content.js']
    });
    await sleep(700);
    return true;
  } catch (e) {
    return false;
  }
}

function setPage(ok, title, desc, warn) {
  $('dot').className = 'dot ' + (ok ? 'on' : 'err');
  $('pageTitle').textContent = title;
  $('pageDesc').textContent = desc;
  $('pageDesc').className = 'page-desc' + (warn ? ' warn' : '');
  $('btnPanel').disabled = !ok;
  $('btnRun').disabled = !ok;
}

async function init() {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    currentTab = tabs && tabs[0];
  } catch (e) { /* ignore */ }

  if (!currentTab || !currentTab.id) {
    setPage(false, '无法读取当前标签页', '请切换到一个普通网页后重试', true);
    return;
  }

  const url = currentTab.url || '';
  if (!TARGET_RE.test(url)) {
    setPage(false, '当前不是学习平台页面', '打开 stu.chitp.harbourmooc.com 的作业答题页后再点扩展图标', true);
  } else {
    setPage(true, '学习平台', '正在检查答题页…');
    let state = await tabMessage(currentTab.id, { type: 'AA_PAGE_STATE' });
    if (!state) {
      const injected = await ensureContentScript(currentTab.id);
      if (!injected) {
        setPage(false, '页面脚本未注入', '请刷新页面后重试；如果仍失败，检查扩展是否有该站点的访问权限', true);
      } else {
        state = await tabMessage(currentTab.id, { type: 'AA_PAGE_STATE' });
      }
    }
    if (state && state.ok) {
      if (state.onExam) {
        setPage(true, '已进入答题页', '识别到 ' + state.count + ' 道题' + (state.busy ? ' · 正在解题' : ''), false);
      } else {
        setPage(true, '学习平台', '当前不在答题页。进入「我的作业」→「开始答题」后，面板会自动识别。', false);
      }
      $('mCount').textContent = String(state.count || 0);
    } else if (state === null) {
      setPage(false, '无法连接页面脚本', '刷新答题页后再试一次', true);
    }
  }

  try {
    const res = await send({ type: 'AA_GET_STATE' });
    if (res && res.ok) {
      $('mBank').textContent = String(res.bankCount || 0);
      $('mToday').textContent = String((res.stats && res.stats.today) || 0);
    }
  } catch (e) { /* ignore */ }
}

$('btnPanel').addEventListener('click', async () => {
  if (!currentTab || !currentTab.id) return;
  const res = await tabMessage(currentTab.id, { type: 'AA_SHOW' });
  if (!res) {
    await ensureContentScript(currentTab.id);
    await tabMessage(currentTab.id, { type: 'AA_SHOW' });
  }
  window.close();
});

$('btnRun').addEventListener('click', async () => {
  if (!currentTab || !currentTab.id) return;
  const btn = $('btnRun');
  btn.disabled = true;
  btn.textContent = '已开始，请看页面…';
  const res = await tabMessage(currentTab.id, { type: 'AA_RUN' });
  if (!res) {
    const injected = await ensureContentScript(currentTab.id);
    if (injected) await tabMessage(currentTab.id, { type: 'AA_RUN' });
  }
  setTimeout(() => window.close(), 500);
});

$('btnOptions').addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
  window.close();
});

$('btnSite').addEventListener('click', () => {
  chrome.tabs.create({ url: 'https://stu.chitp.harbourmooc.com/#/homework' });
  window.close();
});

document.addEventListener('DOMContentLoaded', init);
