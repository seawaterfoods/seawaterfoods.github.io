/**
 * 商品列表：載入、分類、搜尋、商品詳情。
 */
var Catalog = (function () {
  'use strict';
  var $ = UI.$, esc = UI.esc, state = UI.state;
  var currentCat = '';

  function load() {
    return Api.call('shopInfo').then(function (r) {
      // 顯示用翻譯副本：送給後端的只有商品 ID，所以前端可以直接換成英文
      state.products = r.products.map(I18n.product);
      state.categories = r.categories.map(function (c) { return T(c); });
      state.shipping = r.shipping;
      renderChips();
      render();
      UI.emit('products:loaded');
    }).catch(function (e) {
      $('grid').innerHTML = '<div class="empty">' + esc(T('載入失敗：{msg}', { msg: T(e.message) })) + '</div>';
    });
  }

  function byId(id) {
    for (var i = 0; i < state.products.length; i++) if (state.products[i].id === id) return state.products[i];
    return null;
  }

  function renderChips() {
    $('chips').innerHTML = [''].concat(state.categories).map(function (c) {
      return '<button class="chip' + (c === currentCat ? ' on' : '') + '" data-cat="' + esc(c) + '">' + (esc(c) || T('全部')) + '</button>';
    }).join('') + UI.help('products', '商品瀏覽與搜尋的實作');
  }

  function stockHtml(p) {
    if (p.stock <= 0) return '<span class="stock low">' + T('缺貨中') + '</span>';
    if (p.stock <= 5) return '<span class="stock low">' + T('僅剩 {n} 件', { n: p.stock }) + '</span>';
    return '<span class="stock">' + T('現貨 {n} 件', { n: p.stock }) + '</span>';
  }

  function picHtml(p, cls) {
    return '<div class="pic ' + (cls || '') + '" style="background:linear-gradient(135deg,' + esc(p.color) + ',' + esc(p.color) + 'aa)" data-detail="' + esc(p.id) + '">' +
      esc(p.emoji) + '<span class="origin">' + esc(p.origin) + '</span></div>';
  }

  function render() {
    var q = $('q').value.trim().toLowerCase();
    var list = state.products.filter(function (p) {
      if (currentCat && p.category !== currentCat) return false;
      return !q || (p.name + p.category + p.origin + p.description).toLowerCase().indexOf(q) >= 0;
    });
    if (!list.length) {
      $('grid').innerHTML = '<div class="empty">' + T('找不到符合的商品，試試問問右下角的客服？') + '</div>';
      return;
    }
    $('grid').innerHTML = list.map(function (p) {
      return '<article class="card">' + picHtml(p) +
        '<div class="meta"><h3 data-detail="' + esc(p.id) + '">' + esc(p.name) + '</h3>' +
        '<span class="unit">' + esc(p.unit) + '・' + esc(p.category) + '</span>' + stockHtml(p) +
        '<div class="price-row"><span class="price">' + UI.money(p.price) + '</span>' +
        '<button class="add" data-add="' + esc(p.id) + '"' + (p.stock <= 0 ? ' disabled' : '') + '>' + T('加入') + '</button></div>' +
        '</div></article>';
    }).join('');
  }

  function showDetail(id) {
    var p = byId(id);
    if (!p) return;
    UI.modal('detail',
      '<div class="modal-body"><div class="row" style="justify-content:flex-end;margin-bottom:-10px"><button class="x" data-close-detail>×</button></div>' +
      '<div class="detail">' + picHtml(p) +
      '<div class="desc"><h3>' + esc(p.name) + '</h3>' +
      '<div class="stock">' + esc(p.unit) + '・' + esc(p.category) + '・' + T('產地') + ' ' + esc(p.origin) + '</div>' +
      '<p>' + esc(p.description) + '</p>' + stockHtml(p) +
      '<div class="price" style="margin-top:8px">' + UI.money(p.price) + '</div>' +
      '<button class="primary" data-add="' + esc(p.id) + '" data-then-close' + (p.stock <= 0 ? ' disabled' : '') + '>' +
      (p.stock <= 0 ? T('缺貨中') : T('加入購物車')) + '</button>' +
      '<button class="ghost hidden" data-ask="' + esc(p.name) + '" id="askBtn">💬 ' + T('問客服這項商品') + '</button>' +
      '</div></div></div>');
    if (window.Chat) $('askBtn').classList.remove('hidden');
  }

  function init() {
    $('q').addEventListener('input', render);
    $('chips').addEventListener('click', function (e) {
      var b = e.target.closest('[data-cat]');
      if (!b) return;
      currentCat = b.getAttribute('data-cat');
      renderChips();
      render();
    });
    document.addEventListener('click', function (e) {
      var d = e.target.closest('[data-detail]');
      if (d && !e.target.closest('.detail')) { showDetail(d.getAttribute('data-detail')); return; }
      if (e.target.closest('[data-close-detail]')) { UI.closeAll(); return; }
      var a = e.target.closest('[data-add]');
      if (a) {
        Cart.add(a.getAttribute('data-add'));
        if (a.hasAttribute('data-then-close')) UI.closeAll();
        return;
      }
      var ask = e.target.closest('[data-ask]');
      if (ask && window.Chat) { UI.closeAll(); Chat.ask(T('想多了解「{name}」', { name: ask.getAttribute('data-ask') })); }
    });
  }

  return { init: init, load: load, byId: byId, render: render };
})();
