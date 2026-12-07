/**
 * 訂單：訂單卡片、我的訂單、訪客查單、取消訂單
 */
var Orders = (function () {
  'use strict';
  var $ = UI.$, esc = UI.esc;
  var lastLookup = null; // 訪客查詢用的 { order_id, phone }

  /** 訂單卡片（前台與後台共用） */
  function card(o, opt) {
    opt = opt || {};
    var canPay = o.status === '待付款' && o.payment === '信用卡' && window.Payment && !opt.admin;
    var canCancel = o.status === '待付款' && !opt.admin;
    return '<div class="order-card" data-order="' + esc(o.order_id) + '">' +
      '<div class="head"><b>' + esc(o.order_id) + '</b>' +
      '<span><span class="status s-' + esc(o.status) + '">' + esc(T(o.status)) + '</span> ' + UI.help('order-state', '訂單狀態機') + '</span></div>' +
      '<div class="stock">' + esc(o.created_at) + '・' + esc(T(o.payment)) + '・' + esc(o.customer_name) + ' ' + esc(o.phone) + '</div>' +
      (o.address ? '<div class="stock">' + esc(o.address) + '</div>' : '') +
      '<ul>' + o.items.map(function (i) {
        return '<li>' + esc(I18n.productName(i.name)) + ' × ' + i.qty + '　' + UI.money(i.amount) + '</li>';
      }).join('') + '</ul>' +
      '<div class="sum"><span>' + T('運費') + '</span><span>' + UI.money(o.shipping) + '</span></div>' +
      '<div class="sum total"><span>' + T('合計') + '</span><span>' + UI.money(o.total) + '</span></div>' +
      (o.history && o.history.length ? '<ol class="timeline">' + o.history.map(function (h) {
        return '<li>' + esc(h.at) + '　' + esc(T(h.status)) + '（' + esc(T(h.by)) + (h.note ? '：' + esc(T(h.note)) : '') + '）</li>';
      }).join('') + '</ol>' : '') +
      (o.status === '待付款' && o.payment === '轉帳' && !opt.admin
        ? '<div class="msg info">' + T('請轉帳至 海味銀行（999）0000-1234-5678，管理員確認入帳後會改為「已付款」。（示範用，請勿真的轉帳）') + '</div>' : '') +
      ((canPay || canCancel) ? '<div class="row" style="margin-top:8px">' +
        (canPay ? '<button class="small-btn go" data-pay="' + esc(o.order_id) + '">💳 ' + T('前往付款') + '</button>' : '') +
        (canCancel ? '<button class="small-btn danger" data-cancel="' + esc(o.order_id) + '">' + T('取消訂單') + '</button>' : '') +
        '</div>' : '') +
      (opt.extra || '') +
      '</div>';
  }

  // ---------- 查訂單（會員＋訪客） ----------
  function openLookup() {
    var u = UI.state.user;
    var saved = UI.store('swf_buyer') || {};
    UI.drawer({
      owner: 'lookup', title: '查詢訂單', help: 'order-lookup',
      body:
        (u ? '<div id="myOrders"><p class="stock">' + T('讀取我的訂單…') + '</p></div><hr style="border:0;border-top:1px solid var(--line);margin:16px 0">' : '') +
        '<b>' + T('以訂單編號查詢') + '</b>' +
        '<label class="f">' + T('訂單編號') + '</label><input class="field" id="lkId" placeholder="SW2026…" value="' + esc(lastLookup ? lastLookup.order_id : '') + '">' +
        '<label class="f">' + T('下單時填寫的手機') + '</label><input class="field" id="lkPhone" placeholder="09xxxxxxxx" inputmode="tel" value="' + esc(lastLookup ? lastLookup.phone : saved.phone || '') + '">' +
        '<button class="primary" id="lkBtn">' + T('查詢') + '</button><div id="lkResult"></div>'
    });
    if (u) loadMine();
  }

  function loadMine() {
    Api.call('myOrders').then(function (r) {
      if (!$('myOrders')) return;
      $('myOrders').innerHTML = '<b>' + T('我的訂單') + '</b>' + (r.orders.length ? r.orders.map(function (o) { return card(o); }).join('') : '<p class="stock">' + T('還沒有訂單') + '</p>');
    }).catch(function (e) { if ($('myOrders')) $('myOrders').innerHTML = UI.errorHtml(e); });
  }

  function openMine() { openLookup(); }

  function doLookup(btn) {
    var q = { order_id: $('lkId').value.trim().toUpperCase(), phone: $('lkPhone').value.trim() };
    UI.busy(btn, Api.call('lookupOrder', q)).then(function (r) {
      lastLookup = q;
      $('lkResult').innerHTML = card(r.order);
    }).catch(function (e) { $('lkResult').innerHTML = UI.errorHtml(e); });
  }

  function cancel(orderId, btn) {
    if (!confirm(T('確定要取消訂單 {id}？', { id: orderId }))) return;
    var data = { order_id: orderId };
    if (!UI.state.user && lastLookup && lastLookup.order_id === orderId) data.phone = lastLookup.phone;
    var buyer = UI.store('swf_buyer');
    if (!data.phone && !UI.state.user && buyer) data.phone = buyer.phone;
    UI.busy(btn, Api.call('cancelOrder', data)).then(function (r) {
      UI.toast('訂單已取消，庫存已回補');
      replaceCard(r.order);
      Catalog.load();
    }).catch(function (e) { UI.toast(e.message); });
  }

  function replaceCard(order) {
    document.querySelectorAll('.order-card[data-order="' + order.order_id + '"]').forEach(function (el) {
      el.outerHTML = card(order);
    });
  }

  function init() {
    var btn = document.createElement('button');
    btn.className = 'top-btn';
    btn.id = 'lookupBtn';
    btn.textContent = '🔎 ' + T('查訂單');
    $('logBtn').parentNode.insertBefore(btn, $('logBtn'));
    btn.addEventListener('click', openLookup);

    document.addEventListener('click', function (e) {
      var c = e.target.closest('[data-cancel]');
      if (c) cancel(c.getAttribute('data-cancel'), c);
      if (e.target.closest('#lkBtn')) doLookup(e.target.closest('#lkBtn'));
    });
    UI.on('order:updated', replaceCard);
  }

  return { init: init, card: card, openLookup: openLookup, openMine: openMine, lastLookup: function () { return lastLookup; } };
})();
