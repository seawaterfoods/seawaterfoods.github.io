/**
 * UI 共用工具：DOM 小幫手、跳脫、Toast、事件匯流排、說明按鈕、抽屜、彈窗、全域狀態。
 */
var UI = (function () {
  'use strict';

  var bus = {};
  /** user：{id, username, role} 或 null；info：demoInfo 的回應（示範地點、帳號、代碼表） */
  var state = { user: null, info: null, place: 'demo' };

  function $(id) { return document.getElementById(id); }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function toast(text, ms) {
    var t = $('toast');
    t.textContent = text;
    t.style.display = 'block';
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { t.style.display = 'none'; }, ms || 2200);
  }

  // ---------- 事件匯流排 ----------
  function on(evt, fn) { (bus[evt] = bus[evt] || []).push(fn); }
  /** 回傳處理這個事件的函式數量，0 代表沒有人接（例如功能還沒做） */
  function emit(evt, data) {
    var list = bus[evt] || [];
    list.forEach(function (fn) { fn(data); });
    return list.length;
  }

  // ---------- 說明按鈕 ----------
  function help(topic, title) {
    return '<button type="button" class="help" data-help="' + esc(topic) + '" title="' + esc(title || '實作說明') +
      '" aria-label="' + esc(title || '實作說明') + '">?</button>';
  }

  // ---------- 抽屜（登入、帳號、API 紀錄共用一個） ----------
  var drawerOwner = null;
  function drawer(opt) {
    drawerOwner = opt.owner || null;
    $('drawerTitle').textContent = opt.title || '';
    $('drawerHelp').innerHTML = opt.help ? help(opt.help) : '';
    $('drawerBody').innerHTML = opt.body || '';
    $('drawerFoot').innerHTML = opt.foot || '';
    $('drawer').classList.add('on');
    $('overlay').classList.add('on');
  }
  function drawerIs(owner) { return $('drawer').classList.contains('on') && drawerOwner === owner; }

  function modal(id, html) {
    if (html !== undefined) $(id).innerHTML = html;
    $(id).classList.add('on');
    $('overlay').classList.add('on');
  }

  function closeAll() {
    ['overlay', 'drawer', 'helpModal'].forEach(function (id) { $(id).classList.remove('on'); });
    drawerOwner = null;
  }

  /** 送出按鈕：處理中停用並換字，結束後還原 */
  function busy(btn, promise, loadingText) {
    var html = btn.innerHTML;   // 還原時保留按鈕裡的結構（例如示範帳號按鈕）
    btn.disabled = true;
    btn.textContent = loadingText || '處理中…';
    return promise.then(function (r) {
      btn.disabled = false; btn.innerHTML = html; return r;
    }, function (e) {
      btn.disabled = false; btn.innerHTML = html; throw e;
    });
  }

  function errorHtml(e) { return '<div class="msg err" role="alert">' + esc(e && e.message ? e.message : e) + '</div>'; }

  function roleLabel(role) { return role === 'ADMIN' ? '管理員' : '一般使用者'; }

  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeAll(); });

  return {
    $: $, esc: esc, toast: toast, on: on, emit: emit, help: help,
    drawer: drawer, drawerIs: drawerIs, modal: modal, closeAll: closeAll,
    busy: busy, errorHtml: errorHtml, roleLabel: roleLabel, state: state
  };
})();
