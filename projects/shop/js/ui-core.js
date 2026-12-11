/**
 * UI 共用工具：DOM 小幫手、抽屜、彈窗、Toast、事件匯流排、全域狀態。
 */
var UI = (function () {
  'use strict';

  var bus = {};
  var state = { products: [], categories: [], shipping: { fee: 160, freeThreshold: 1500 }, user: null };

  function $(id) { return document.getElementById(id); }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function money(n) { return 'NT$' + Number(n || 0).toLocaleString('en-US'); }

  function store(key, val) {
    try {
      if (val === undefined) return JSON.parse(localStorage.getItem(key) || 'null');
      if (val === null) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(val));
    } catch (e) { return null; }
  }

  function toast(text, ms) {
    var t = $('toast');
    t.textContent = T(text);
    t.style.display = 'block';
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { t.style.display = 'none'; }, ms || 2000);
  }

  // ---------- 事件匯流排 ----------
  function on(evt, fn) { (bus[evt] = bus[evt] || []).push(fn); }
  function emit(evt, data) { (bus[evt] || []).forEach(function (fn) { fn(data); }); }

  // ---------- 說明按鈕 ----------
  function help(topic, title) {
    return '<button type="button" class="help" data-help="' + topic + '" title="' + esc(T(title || '實作說明')) + '" aria-label="' + esc(T('實作說明')) + '">?</button>';
  }

  // ---------- 抽屜（購物車、登入、查訂單共用一個） ----------
  var drawerOwner = null;
  function drawer(opt) {
    drawerOwner = opt.owner || null;
    $('drawerTitle').textContent = T(opt.title || '');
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
    ['overlay', 'drawer', 'detail', 'helpModal'].forEach(function (id) { $(id).classList.remove('on'); });
    drawerOwner = null;
  }

  /** 送出按鈕：處理 loading 與錯誤訊息 */
  function busy(btn, promise, loadingText) {
    var text = btn.textContent;
    btn.disabled = true;
    btn.textContent = T(loadingText || '處理中…');
    return promise.then(function (r) {
      btn.disabled = false; btn.textContent = text; return r;
    }, function (e) {
      btn.disabled = false; btn.textContent = text; throw e;
    });
  }

  /** 管理員（含 Live 模式的唯讀示範管理員 demo-admin） */
  function isAdmin(u) { u = u === undefined ? state.user : u; return !!u && (u.role === 'admin' || u.role === 'demo-admin'); }
  /** 唯讀示範管理員：後台個資遮罩、不能寫入（伺服器端也會擋，這裡只是不顯示按鈕） */
  function readOnly(u) { u = u === undefined ? state.user : u; return !!u && u.role === 'demo-admin'; }

  function errorHtml(e) { return '<div class="msg err">' + esc(T(e.message || e)) + '</div>'; }

  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeAll(); });

  return {
    $: $, esc: esc, money: money, store: store, toast: toast,
    on: on, emit: emit, help: help, drawer: drawer, drawerIs: drawerIs, modal: modal,
    closeAll: closeAll, busy: busy, errorHtml: errorHtml, state: state, isAdmin: isAdmin, readOnly: readOnly
  };
})();
