/**
 * 購物車：存在 localStorage，只記商品 ID 與數量。
 * 價格與運費在前端只做「顯示用」計算，下單時一律以後端重新計算的結果為準。
 */
var Cart = (function () {
  'use strict';
  var $ = UI.$, esc = UI.esc;
  var KEY = 'swf_cart';
  var cart = UI.store(KEY) || {};

  function save() { UI.store(KEY, cart); updateCount(); }

  function items() {
    return Object.keys(cart).map(function (id) {
      var p = Catalog.byId(id);
      return p ? { product: p, qty: cart[id] } : null;
    }).filter(Boolean);
  }

  function totals() {
    var sub = items().reduce(function (s, it) { return s + it.product.price * it.qty; }, 0);
    var ship = UI.state.shipping;
    var fee = sub === 0 || sub >= ship.freeThreshold ? 0 : ship.fee;
    return { sub: sub, ship: fee, total: sub + fee };
  }

  function add(id) {
    var p = Catalog.byId(id);
    if (!p) return;
    if ((cart[id] || 0) + 1 > p.stock) return UI.toast(T('庫存只剩 {n} 件', { n: p.stock }));
    cart[id] = (cart[id] || 0) + 1;
    save();
    UI.toast(T('已加入「{name}」', { name: p.name }));
    if (UI.drawerIs('cart')) open();
  }

  function changeQty(id, d) {
    var p = Catalog.byId(id), n = (cart[id] || 0) + d;
    if (p && n > p.stock) return UI.toast(T('庫存只剩 {n} 件', { n: p.stock }));
    if (n <= 0) delete cart[id]; else cart[id] = n;
    save();
    open();
  }

  function clear() { cart = {}; save(); }

  function updateCount() {
    $('cartCount').textContent = Object.keys(cart).reduce(function (s, k) { return s + cart[k]; }, 0);
  }

  /** 商品重新載入後，移除已下架的品項、把數量壓回庫存上限 */
  function reconcile() {
    Object.keys(cart).forEach(function (id) {
      var p = Catalog.byId(id);
      if (!p || p.stock <= 0) delete cart[id];
      else if (cart[id] > p.stock) cart[id] = p.stock;
    });
    save();
  }

  function open() {
    var list = items();
    if (!list.length) {
      UI.drawer({ owner: 'cart', title: '購物車', help: 'cart', body: '<div class="empty">' + T('購物車是空的，去挑點海鮮吧 🦐') + '</div>' });
      return;
    }
    var t = totals(), ship = UI.state.shipping;
    var gap = ship.freeThreshold - t.sub;
    UI.drawer({
      owner: 'cart', title: '購物車', help: 'cart',
      body: list.map(function (it) {
        var p = it.product;
        return '<div class="line"><div class="mini" style="background:' + esc(p.color) + '33">' + esc(p.emoji) + '</div>' +
          '<div class="info"><b>' + esc(p.name) + '</b><span class="stock">' + UI.money(p.price) + ' / ' + esc(p.unit) + '</span></div>' +
          '<div class="qty"><button data-qty="' + esc(p.id) + '" data-d="-1">−</button>' + it.qty +
          '<button data-qty="' + esc(p.id) + '" data-d="1">＋</button></div></div>';
      }).join('') +
        (gap > 0 ? '<div class="msg info">' + T('再買 {gap} 就免運（冷凍宅配 {fee}）', { gap: UI.money(gap), fee: UI.money(ship.fee) }) + '</div>' : '<div class="msg ok">' + T('已達免運門檻 🎉') + '</div>'),
      foot:
        '<div class="sum"><span>' + T('小計') + '</span><span>' + UI.money(t.sub) + '</span></div>' +
        '<div class="sum"><span>' + T('運費') + '</span><span>' + UI.money(t.ship) + '</span></div>' +
        '<div class="sum total"><span>' + T('合計') + '</span><span>' + UI.money(t.total) + '</span></div>' +
        (window.Checkout ? '<button class="primary" data-checkout>' + T('前往結帳') + '</button>' : '')
    });
  }

  function init() {
    updateCount();
    $('drawer').addEventListener('click', function (e) {
      var q = e.target.closest('[data-qty]');
      if (q) changeQty(q.getAttribute('data-qty'), Number(q.getAttribute('data-d')));
      if (e.target.closest('[data-checkout]') && window.Checkout) Checkout.start();
    });
    UI.on('products:loaded', reconcile);
  }

  return { init: init, add: add, open: open, items: items, totals: totals, clear: clear, raw: function () { return cart; } };
})();
