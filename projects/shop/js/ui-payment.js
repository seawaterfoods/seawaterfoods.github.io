/**
 * 模擬金流付款頁
 */
var Payment = (function () {
  'use strict';
  var $ = UI.$, esc = UI.esc;

  var TEST_CARDS = [
    { number: '4242 4242 4242 4242', label: '✅ 付款成功' },
    { number: '4000 0000 0000 0002', label: '⛔ 發卡行拒絕' },
    { number: '4000 0000 0000 9995', label: '💸 餘額不足' }
  ];

  function phoneFor(orderId) {
    if (UI.state.user) return undefined;
    var lk = Orders.lastLookup();
    if (lk && lk.order_id === orderId) return lk.phone;
    var b = UI.store('swf_buyer');
    return b ? b.phone : undefined;
  }

  function open(orderId) {
    var exp = new Date();
    var expText = ('0' + (exp.getMonth() + 1)).slice(-2) + '/' + String(exp.getFullYear() + 3).slice(-2);
    UI.drawer({
      owner: 'payment', title: '信用卡付款（模擬）', help: 'payment',
      body:
        '<div class="msg info">' + T('這是模擬金流，不會真的扣款。請使用下方測試卡號，<b>不要輸入真實卡號</b>。') + '</div>' +
        '<p>' + T('訂單編號') + ' <b>' + esc(orderId) + '</b></p>' +
        '<div class="row" style="flex-wrap:wrap;gap:6px">' + TEST_CARDS.map(function (c) {
          return '<button class="small-btn" data-testcard="' + c.number + '">' + T(c.label) + '</button>';
        }).join('') + '</div>' +
        '<form id="payForm" autocomplete="off">' +
        '<label class="f">' + T('卡號') + '</label><input class="field" name="number" inputmode="numeric" maxlength="23" placeholder="4242 4242 4242 4242" required>' +
        '<div class="row"><div><label class="f">' + T('到期日 MM/YY') + '</label><input class="field" name="exp" value="' + expText + '" maxlength="5" required></div>' +
        '<div><label class="f">' + T('安全碼') + '</label><input class="field" name="cvc" inputmode="numeric" maxlength="4" value="123" required></div></div>' +
        '<input type="hidden" name="order_id" value="' + esc(orderId) + '">' +
        '<div id="payMsg"></div></form>',
      foot: '<button class="primary" id="payBtn">' + T('確認付款') + '</button>'
    });
  }

  function submit(btn) {
    var f = $('payForm');
    if (!f.reportValidity()) return;
    var orderId = f.order_id.value;
    var data = {
      order_id: orderId,
      phone: phoneFor(orderId),
      card: { number: f.number.value, exp: f.exp.value, cvc: f.cvc.value }
    };
    UI.busy(btn, Api.call('payOrder', data), '授權中…').then(function (r) {
      UI.emit('order:updated', r.order);
      UI.drawer({
        owner: 'payment', title: r.alreadyPaid ? '此訂單已付款' : '付款成功 ✅', help: 'payment',
        body: (r.payment ? '<div class="msg ok">' + T('{brand} 末四碼 {last4}，金額 {amount}<br>交易序號 {id}', { brand: esc(r.payment.card_brand), last4: esc(r.payment.card_last4), amount: UI.money(r.payment.amount), id: esc(r.payment.payment_id) }) + '</div>' : '') +
          Orders.card(r.order),
        foot: '<button class="primary" data-close-drawer>' + T('完成') + '</button>'
      });
    }).catch(function (e) {
      $('payMsg').innerHTML = UI.errorHtml(e);
    });
  }

  function init() {
    document.addEventListener('click', function (e) {
      var p = e.target.closest('[data-pay]');
      if (p) open(p.getAttribute('data-pay'));
      var t = e.target.closest('[data-testcard]');
      if (t && $('payForm')) $('payForm').number.value = t.getAttribute('data-testcard');
      if (e.target.closest('#payBtn')) submit(e.target.closest('#payBtn'));
    });
    $('drawer').addEventListener('click', function (e) {
      if (e.target.closest('[data-close-drawer]')) UI.closeAll();
    });
  }

  return { init: init, open: open };
})();
