/**
 * UI 共用工具：DOM 小幫手、跳脫、Toast、事件匯流排、說明按鈕、抽屜、彈窗、全域狀態。
 */
var UI = (function () {
  'use strict';

  var bus = {};
  /** info：demoInfo 的回應（示範地點、代碼表）；place：位置選擇（demo、mine、none） */
  var state = { info: null, place: 'demo' };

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

  // ---------- 抽屜（API 紀錄等共用一個）與說明視窗 ----------
  // 開啟時記下觸發的按鈕，關閉時把焦點還回去。說明視窗可以疊在抽屜上（抽屜標題旁的 ?），
  // 所以用堆疊記錄：Esc 先關最上層，遮罩點一下全部關。
  var layers = [];   // [{id, opener}]，後面的在上層
  function isOn(id) { return $(id).classList.contains('on'); }
  function topLayer() { return layers.length ? layers[layers.length - 1].id : null; }

  function openLayer(id) {
    if (!isOn(id)) {
      layers = layers.filter(function (l) { return l.id !== id; });
      layers.push({ id: id, opener: document.activeElement });
    }
    $(id).classList.add('on');
    $('overlay').classList.add('on');
    focusInto(id);
  }
  /** 內容重畫後焦點可能掉到 body，拉回這一層 */
  function focusInto(id) {
    var el = $(id);
    if (!el.contains(document.activeElement)) el.focus({ preventScroll: true });
  }

  function closeLayer(id) {
    if (!isOn(id)) return;
    $(id).classList.remove('on');
    if (id === 'drawer') drawerOwner = null;
    var entry = null;
    layers = layers.filter(function (l) { if (l.id === id) { entry = l; return false; } return true; });
    var anyOn = isOn('drawer') || isOn('helpModal');
    if (!anyOn) { $('overlay').classList.remove('on'); layers = []; }
    var back = entry && entry.opener;
    if (back && back !== document.body && document.contains(back) && back.offsetParent !== null) back.focus({ preventScroll: true });
    else if (anyOn) focusInto(topLayer() || (isOn('helpModal') ? 'helpModal' : 'drawer'));
  }

  var drawerOwner = null;
  function drawer(opt) {
    drawerOwner = opt.owner || null;
    $('drawerTitle').textContent = opt.title || '';
    $('drawerHelp').innerHTML = opt.help ? help(opt.help) : '';
    $('drawerBody').innerHTML = opt.body || '';
    $('drawerFoot').innerHTML = opt.foot || '';
    // 抽屜已經開著、上面又疊了說明視窗時（例如 API 紀錄在背景重畫），只重畫內容，不搶走說明視窗的焦點
    var top = topLayer();
    if (isOn('drawer') && top && top !== 'drawer') return;
    openLayer('drawer');
  }
  function drawerIs(owner) { return isOn('drawer') && drawerOwner === owner; }

  function modal(id, html) {
    if (html !== undefined) $(id).innerHTML = html;
    openLayer(id);
  }

  /** 全部關掉，焦點回到最早開啟的那個按鈕 */
  function closeAll() {
    var first = layers[0];
    layers = [];
    ['overlay', 'drawer', 'helpModal'].forEach(function (id) { $(id).classList.remove('on'); });
    drawerOwner = null;
    var back = first && first.opener;
    if (back && back !== document.body && document.contains(back) && back.offsetParent !== null) back.focus({ preventScroll: true });
  }

  /** 送出按鈕：處理中停用並換字，結束後還原 */
  function busy(btn, promise, loadingText) {
    var html = btn.innerHTML;   // 還原時保留按鈕裡的結構（例如按鈕裡的圖示）
    btn.disabled = true;
    btn.textContent = loadingText || '處理中…';
    return promise.then(function (r) {
      btn.disabled = false; btn.innerHTML = html; return r;
    }, function (e) {
      btn.disabled = false; btn.innerHTML = html; throw e;
    });
  }

  function errorHtml(e) { return '<div class="msg err" role="alert">' + esc(e && e.message ? e.message : e) + '</div>'; }

  // Esc 關最上層；Tab 不會跑到被遮住的頁面上
  function focusables(el) {
    return Array.prototype.filter.call(
      el.querySelectorAll('button, [href], input, select, textarea, summary, [tabindex]:not([tabindex="-1"])'),
      function (x) { return !x.disabled && x.offsetParent !== null; });
  }
  document.addEventListener('keydown', function (e) {
    var top = topLayer();
    if (!top) return;
    if (e.key === 'Escape') { e.preventDefault(); closeLayer(top); return; }
    if (e.key !== 'Tab') return;
    var list = focusables($(top));
    if (!list.length) { e.preventDefault(); return; }
    var first = list[0], last = list[list.length - 1], cur = document.activeElement;
    if (!$(top).contains(cur)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
    else if (e.shiftKey && (cur === first || cur === $(top))) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && cur === last) { e.preventDefault(); first.focus(); }
  });

  return {
    $: $, esc: esc, toast: toast, on: on, emit: emit, help: help,
    drawer: drawer, drawerIs: drawerIs, modal: modal, closeLayer: closeLayer, closeAll: closeAll,
    busy: busy, errorHtml: errorHtml, state: state
  };
})();
