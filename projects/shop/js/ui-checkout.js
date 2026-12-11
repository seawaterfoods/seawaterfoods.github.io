/**
 * 結帳：填寫收件資料 → createOrder → 顯示結果
 *
 * requestId（冪等鍵）在進入結帳頁時產生，送出失敗重試時沿用同一個，
 * 成功後才清除。這樣網路逾時後再按一次，也不會建立兩筆訂單。
 */
var Checkout = (function () {
  'use strict';
  var $ = UI.$, esc = UI.esc;
  var REQ_KEY = 'swf_checkout_request';

  function requestId() {
    var id = sessionStorage.getItem(REQ_KEY);
    if (!id) {
      id = 'co-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
      sessionStorage.setItem(REQ_KEY, id);
    }
    return id;
  }

  function start() {
    if (!Cart.items().length) return Cart.open();
    if (!UI.state.user) {
      UI.drawer({
        owner: 'checkout', title: '結帳', help: 'checkout',
        body: '<p>' + T('登入會員可以在「我的訂單」查看所有訂單；也可以直接以訪客身分結帳，之後用訂單編號＋手機查詢。') + '</p>' +
          '<button class="primary" data-co-login>' + T('登入／註冊後結帳') + '</button>' +
          '<button class="ghost" data-co-guest>' + T('以訪客身分結帳') + '</button>'
      });
      return;
    }
    form();
  }

  function form() {
    var u = UI.state.user || {};
    var saved = UI.store('swf_buyer') || {};
    var t = Cart.totals();
    requestId();
    UI.drawer({
      owner: 'checkout', title: '填寫收件資料', help: 'checkout',
      body:
        (u.name ? '<div class="msg info">' + T('以會員「{name}」身分下單', { name: esc(u.name) }) + '</div>' : '<div class="msg info">' + T('訪客結帳') + '</div>') +
        // 公開的技術示範：Live 模式的訂單存在公開示範資料庫，提醒不要填真實個資
        '<div class="msg warn" role="note">⚠️ ' + T('這是技術示範網站，請勿填寫真實個資（姓名、手機、地址、Email）。資料可能被其他訪客看到，也不會實際出貨。') + '</div>' +
        '<form id="coForm">' +
        '<label class="f">' + T('收件人姓名') + '</label><input class="field" name="customer_name" required maxlength="30" value="' + esc(saved.customer_name || u.name || '') + '">' +
        '<label class="f">' + T('手機') + '</label><input class="field" name="phone" required inputmode="tel" placeholder="09xxxxxxxx" value="' + esc(saved.phone || u.phone || '') + '">' +
        '<label class="f">' + T('Email（寄送訂單通知，選填）') + '</label><input class="field" name="email" type="email" value="' + esc(saved.email || u.email || '') + '">' +
        '<label class="f">' + T('收件地址') + '</label><input class="field" name="address" required maxlength="120" value="' + esc(saved.address || '') + '">' +
        '<label class="f">' + T('付款方式') + ' ' + (window.Payment ? UI.help('payment', '模擬金流') : '') + '</label><div class="radio">' +
        '<label><input type="radio" name="payment" value="信用卡" checked> 💳 ' + T('信用卡（模擬）') + '</label>' +
        '<label><input type="radio" name="payment" value="轉帳"> 🏦 ' + T('銀行轉帳') + '</label></div>' +
        '<label class="f">' + T('備註（選填）') + '</label><textarea class="field" name="note" rows="2" maxlength="200"></textarea>' +
        '<div class="stock" style="margin-top:10px">' + T('冪等鍵 requestId：') + '<code>' + esc(requestId()) + '</code> ' + UI.help('checkout', '下單防超賣與冪等') + '</div>' +
        '<div id="coMsg"></div></form>',
      foot:
        '<div class="sum"><span>' + T('小計') + '</span><span>' + UI.money(t.sub) + '</span></div>' +
        '<div class="sum"><span>' + T('運費') + '</span><span>' + UI.money(t.ship) + '</span></div>' +
        '<div class="sum total"><span>' + T('合計（以後端計算為準）') + '</span><span>' + UI.money(t.total) + '</span></div>' +
        '<button class="primary" id="coBtn">' + T('送出訂單') + '</button><button class="ghost" data-back-cart>' + T('返回購物車') + '</button>'
    });
  }

  function submit(btn) {
    var f = $('coForm');
    if (!f.reportValidity()) return;
    var data = {};
    new FormData(f).forEach(function (v, k) { data[k] = v; });
    data.requestId = requestId();
    data.items = Object.keys(Cart.raw()).map(function (id) { return { product_id: id, qty: Cart.raw()[id] }; });

    UI.busy(btn, Api.call('createOrder', data), '送出中…').then(function (r) {
      UI.store('swf_buyer', { customer_name: data.customer_name, phone: data.phone, email: data.email, address: data.address });
      sessionStorage.removeItem(REQ_KEY);
      Cart.clear();
      Catalog.load();
      result(r, data);
    }).catch(function (e) {
      $('coMsg').innerHTML = UI.errorHtml(e) +
        (e.code === 'NETWORK' ? '<div class="stock">' + T('可以直接再按一次「送出訂單」，同一個 requestId 不會重複建立訂單。') + '</div>' : '');
      if (e.code === 'CONFLICT') Catalog.load(); // 庫存變動，重新整理商品
    });
  }

  function result(r, data) {
    var o = r.order;
    UI.drawer({
      owner: 'checkout', title: r.duplicated ? '訂單已存在' : '訂單成立 🎉', help: 'order-state',
      body:
        (r.duplicated ? '<div class="msg info">' + T('偵測到重複送出，回傳的是原本那筆訂單（冪等）。') + '</div>' : '') +
        Orders.card(o) +
        '<p class="stock">' + T(UI.state.user ? '之後可用右上角「🔎 查訂單」以訂單編號＋手機查詢，或在「我的訂單」查看。' : '之後可用右上角「🔎 查訂單」以訂單編號＋手機查詢。') + '</p>' +
        '<details class="msg info"><summary>🔁 ' + T('示範冪等：用同一個 requestId 再送一次') + '</summary>' +
        '<p class="stock">' + T('模擬「網路逾時後使用者又按了一次」。後端看到相同的 requestId，會回傳同一筆訂單，不會再扣庫存。') + '</p>' +
        '<button class="small-btn go" data-replay="' + esc(data.requestId) + '">' + T('再送一次') + '</button><div id="replayMsg"></div></details>',
      foot: '<button class="primary" data-close-drawer>' + T('繼續逛逛') + '</button>'
    });
    result.lastData = data;
  }

  function replay(btn) {
    var d = result.lastData;
    if (!d) return;
    UI.busy(btn, Api.call('createOrder', d)).then(function (r) {
      $('replayMsg').innerHTML = '<div class="msg ok">' + T('回應 duplicated = <b>{dup}</b>，訂單編號仍是 <b>{id}</b>', { dup: r.duplicated, id: esc(r.order.order_id) }) + '</div>';
    }).catch(function (e) { $('replayMsg').innerHTML = UI.errorHtml(e); });
  }

  function init() {
    $('drawer').addEventListener('click', function (e) {
      if (e.target.closest('[data-co-login]')) Auth.openLogin('login', form);
      if (e.target.closest('[data-co-guest]')) form();
      if (e.target.closest('[data-back-cart]')) Cart.open();
      if (e.target.closest('#coBtn')) submit(e.target.closest('#coBtn'));
      if (e.target.closest('[data-replay]')) replay(e.target.closest('[data-replay]'));
      if (e.target.closest('[data-close-drawer]')) UI.closeAll();
    });
  }

  return { init: init, start: start };
})();
