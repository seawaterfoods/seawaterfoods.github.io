/**
 * 管理後台：訂單、商品、客服（由 Chat 模組加入）、寄信紀錄、系統
 */
var Admin = (function () {
  'use strict';
  var $ = UI.$, esc = UI.esc;
  var tab = 'orders';
  var filter = { status: '', q: '' };
  var extraTabs = []; // 其他模組（客服）可註冊分頁

  var TABS = [
    { id: 'orders', label: '📦 訂單', help: 'order-state' },
    { id: 'products', label: '🐟 商品', help: 'admin' },
    { id: 'outbox', label: '✉️ 寄信紀錄', help: 'email' },
    { id: 'system', label: '⚙️ 系統', help: 'reset' }
  ];

  function ensurePanel() {
    if ($('admin')) return;
    var el = document.createElement('section');
    el.className = 'panel';
    el.id = 'admin';
    el.innerHTML =
      '<div class="panel-h"><div class="bar"><b style="font-size:18px">🧰 管理後台</b>' + UI.help('admin', '管理後台實作') +
      '<span class="spacer"></span><button class="top-btn" data-admin-close>← 回到商店</button></div></div>' +
      '<div class="panel-b"><div class="tabs" id="adminTabs"></div><div id="adminBody"></div></div>';
    document.body.appendChild(el);
    el.addEventListener('click', onClick);
    el.addEventListener('submit', function (e) { e.preventDefault(); });
  }

  function open(which) {
    if (!UI.state.user || UI.state.user.role !== 'admin') {
      return Auth.openLogin('login', function () { UI.closeAll(); open(which); });
    }
    ensurePanel();
    tab = which || tab;
    $('admin').classList.add('on');
    document.body.style.overflow = 'hidden';
    render();
  }

  function close() {
    $('admin').classList.remove('on');
    document.body.style.overflow = '';
    UI.emit('admin:closed');
  }

  function render() {
    var tabs = TABS.slice(0, 2).concat(extraTabs, TABS.slice(2));
    $('adminTabs').innerHTML = tabs.map(function (t) {
      return '<button class="' + (t.id === tab ? 'on' : '') + '" data-admin-tab="' + t.id + '">' + t.label + '</button>';
    }).join('');
    $('adminBody').innerHTML = '<div class="empty">載入中…</div>';
    var ext = extraTabs.filter(function (t) { return t.id === tab; })[0];
    if (ext) return ext.render($('adminBody'));
    ({ orders: renderOrders, products: renderProducts, outbox: renderOutbox, system: renderSystem })[tab]();
  }

  // ---------- 訂單 ----------
  function renderOrders() {
    Api.call('adminOrders', filter).then(function (r) {
      var s = r.stats;
      var statuses = ['待付款', '已付款', '已出貨', '已完成', '已取消'];
      $('adminBody').innerHTML =
        '<div class="stats">' +
        '<div class="stat"><b>' + s.count + '</b><span>訂單總數</span></div>' +
        '<div class="stat"><b>' + UI.money(s.revenue) + '</b><span>已收款營收</span></div>' +
        statuses.map(function (st) { return '<div class="stat"><b>' + (s.byStatus[st] || 0) + '</b><span>' + st + '</span></div>'; }).join('') +
        '</div>' +
        (s.lowStock.length ? '<div class="msg err" style="margin-bottom:12px">⚠️ 低庫存：' + s.lowStock.map(function (p) {
          return esc(p.name) + '（' + p.stock + '）';
        }).join('、') + '</div>' : '') +
        '<div class="tools" style="padding:0 0 12px"><input class="search" id="adminQ" placeholder="搜尋訂單編號、姓名、手機" value="' + esc(filter.q) + '">' +
        '<div class="chips">' + [''].concat(statuses).map(function (st) {
          return '<button class="chip' + (filter.status === st ? ' on' : '') + '" data-admin-status="' + st + '">' + (st || '全部') + '</button>';
        }).join('') + '</div></div>' +
        '<div class="table-wrap"><table class="t"><thead><tr><th>訂單</th><th>時間</th><th>顧客</th><th>金額</th><th>付款</th><th>狀態</th><th>操作 ' + UI.help('order-state') + '</th></tr></thead><tbody>' +
        (r.orders.length ? r.orders.map(orderRow).join('') : '<tr><td colspan="7" class="empty">沒有訂單。到前台下一筆試試看。</td></tr>') +
        '</tbody></table></div>';
    }).catch(showError);
  }

  function orderRow(o) {
    var actions = o.next.map(function (st) {
      return '<button class="small-btn ' + (st === '已取消' ? 'danger' : 'go') + '" data-set-status="' + st + '" data-oid="' + esc(o.order_id) + '">' +
        (st === '已取消' ? '取消' : '→ ' + st) + '</button>';
    }).join(' ');
    return '<tr><td><details><summary><b>' + esc(o.order_id) + '</b></summary>' +
      '<div class="stock">' + esc(o.address) + '<br>' + esc(o.email || '（無 Email）') + (o.note ? '<br>備註：' + esc(o.note) : '') + '</div>' +
      '<ul style="margin:6px 0;padding-left:18px">' + o.items.map(function (i) { return '<li>' + esc(i.name) + ' × ' + i.qty + '</li>'; }).join('') + '</ul>' +
      (o.payments.length ? '<div class="stock">付款紀錄：' + o.payments.map(function (p) {
        return esc(p.at + ' ' + p.card + ' ' + p.result);
      }).join('<br>') + '</div>' : '') +
      '<ol class="timeline">' + o.history.map(function (h) { return '<li>' + esc(h.at + ' ' + h.status + '（' + h.by + (h.note ? '：' + h.note : '') + '）') + '</li>'; }).join('') + '</ol>' +
      '</details></td>' +
      '<td>' + esc(o.created_at.slice(5, 16)) + '</td>' +
      '<td>' + esc(o.customer_name) + (o.is_member ? ' <span class="stock">會員</span>' : '') + '<br><span class="stock">' + esc(o.phone) + '</span></td>' +
      '<td>' + UI.money(o.total) + '</td><td>' + esc(o.payment) + '</td>' +
      '<td><span class="status s-' + esc(o.status) + '">' + esc(o.status) + '</span></td>' +
      '<td>' + (actions || '<span class="stock">（終態）</span>') + '</td></tr>';
  }

  function setStatus(btn) {
    var to = btn.getAttribute('data-set-status'), id = btn.getAttribute('data-oid');
    var note = '';
    if (to === '已取消') {
      note = prompt('取消原因（會寫入訂單紀錄）', '管理員取消');
      if (note === null) return;
    }
    UI.busy(btn, Api.call('adminSetStatus', { order_id: id, status: to, note: note })).then(function () {
      UI.toast(id + ' → ' + to);
      renderOrders();
      if (to === '已取消') Catalog.load();
    }).catch(function (e) { UI.toast(e.message); });
  }

  // ---------- 商品 ----------
  function renderProducts() {
    Api.call('adminProducts').then(function (r) {
      $('adminBody').innerHTML =
        '<div class="row" style="justify-content:space-between;margin-bottom:12px"><span class="stock">共 ' + r.products.length + ' 項商品。下架不會刪除資料，歷史訂單仍可查到品名。</span>' +
        '<button class="small-btn go" style="flex:none" data-edit-product="">＋ 新增商品</button></div>' +
        '<div class="table-wrap"><table class="t"><thead><tr><th>編號</th><th>商品</th><th>分類</th><th>價格</th><th>庫存</th><th>狀態</th><th></th></tr></thead><tbody>' +
        r.products.map(function (p) {
          return '<tr><td>' + esc(p.id) + '</td><td>' + esc(p.emoji) + ' ' + esc(p.name) + '<br><span class="stock">' + esc(p.unit) + '・' + esc(p.origin) + '</span></td>' +
            '<td>' + esc(p.category) + '</td><td>' + UI.money(p.price) + '</td>' +
            '<td' + (p.stock <= 5 ? ' style="color:var(--warn);font-weight:700"' : '') + '>' + p.stock + '</td>' +
            '<td>' + (p.active ? '上架中' : '<span class="stock">已下架</span>') + '</td>' +
            '<td><button class="small-btn" data-edit-product="' + esc(p.id) + '">編輯</button> ' +
            (p.active ? '<button class="small-btn danger" data-del-product="' + esc(p.id) + '">下架</button>' : '') + '</td></tr>';
        }).join('') + '</tbody></table></div>';
      renderProducts.cache = r.products;
    }).catch(showError);
  }

  function editProduct(id) {
    var p = (renderProducts.cache || []).filter(function (x) { return x.id === id; })[0] ||
      { name: '', category: '蝦蟹貝', origin: '', unit: '', price: 100, stock: 10, emoji: '🐟', color: '#2a9d8f', description: '', active: true };
    function f(name, label, type, extra) {
      return '<label class="f">' + label + '</label><input class="field" name="' + name + '" type="' + (type || 'text') + '" value="' + esc(p[name]) + '"' + (extra || '') + '>';
    }
    UI.drawer({
      owner: 'product', title: id ? '編輯商品 ' + id : '新增商品', help: 'admin',
      body: '<form id="productForm">' + (id ? '<input type="hidden" name="id" value="' + esc(id) + '">' : '') +
        f('name', '品名', 'text', ' required maxlength="40"') + f('category', '分類', 'text', ' required') + f('origin', '產地', 'text', ' required') +
        f('unit', '規格', 'text', ' required') +
        '<div class="row"><div>' + f('price', '價格', 'number', ' min="1" required') + '</div><div>' + f('stock', '庫存', 'number', ' min="0" required') + '</div></div>' +
        '<div class="row"><div>' + f('emoji', '圖示（emoji）') + '</div><div>' + f('color', '底色', 'color') + '</div></div>' +
        '<label class="f">說明</label><textarea class="field" name="description" rows="3" maxlength="300">' + esc(p.description) + '</textarea>' +
        '<label class="f"><input type="checkbox" name="active"' + (p.active ? ' checked' : '') + '> 上架</label>' +
        '<div id="productMsg"></div></form>',
      foot: '<button class="primary" id="saveProduct">儲存</button>'
    });
  }

  function saveProduct(btn) {
    var form = $('productForm');
    if (!form.reportValidity()) return;
    var data = {};
    new FormData(form).forEach(function (v, k) { data[k] = v; });
    data.active = form.active.checked;
    UI.busy(btn, Api.call('adminSaveProduct', { product: data })).then(function (r) {
      UI.toast((r.created ? '已新增 ' : '已儲存 ') + r.product.name);
      UI.closeAll();
      renderProducts();
      Catalog.load();
    }).catch(function (e) { $('productMsg').innerHTML = UI.errorHtml(e); });
  }

  function deleteProduct(btn) {
    var id = btn.getAttribute('data-del-product');
    if (!confirm('確定下架 ' + id + '？')) return;
    UI.busy(btn, Api.call('adminDeleteProduct', { id: id })).then(function () {
      UI.toast('已下架');
      renderProducts();
      Catalog.load();
    }).catch(function (e) { UI.toast(e.message); });
  }

  // ---------- 寄信紀錄 ----------
  function renderOutbox() {
    Api.call('adminOutbox').then(function (r) {
      $('adminBody').innerHTML =
        '<div class="msg info" style="margin-bottom:12px">所有通知信都會先記錄在這裡。Demo 模式與 <code>.example</code> 網域只記錄不寄出；' +
        'Live 模式且開啟 MAIL_ENABLED 時會透過 GAS MailApp 實際寄出。 ' + UI.help('email') + '</div>' +
        (r.mails.length ? r.mails.map(function (m) {
          return '<details class="order-card"><summary><b>' + esc(m.subject) + '</b>　<span class="stock">' + esc(m.to) + '・' + esc(m.created_at) + '・' + esc(m.status) + '</span></summary>' +
            '<pre style="white-space:pre-wrap;font-family:inherit">' + esc(m.body) + '</pre></details>';
        }).join('') : '<div class="empty">還沒有寄信紀錄。下單時填 Email 就會產生。</div>');
    }).catch(showError);
  }

  // ---------- 系統 ----------
  function renderSystem() {
    var actions = Api.getMode() === 'demo' ? Api.demoService().actions() : null;
    $('adminBody').innerHTML =
      '<div class="grid" style="padding:0;grid-template-columns:repeat(auto-fill,minmax(320px,1fr))">' +
      '<div class="card" style="padding:16px"><h3 style="margin-top:0">♻️ 重置示範資料 ' + UI.help('reset') + '</h3>' +
      '<p class="stock">清除所有訂單、寄信紀錄與客服對話，商品與庫存恢復初始值，示範帳號重建。Live 模式另有每日凌晨自動重置。</p>' +
      '<button class="primary" id="resetDemo">重置示範資料</button><div id="resetMsg"></div></div>' +

      '<div class="card" style="padding:16px"><h3 style="margin-top:0">⚡ 併發下單測試 ' + UI.help('checkout', '下單防超賣') + '</h3>' +
      '<p class="stock">同時送出 5 筆訂單，各買 1 件「台南無刺虱目魚肚」（P007）。庫存不足時，多出來的訂單應該失敗，不會超賣。</p>' +
      '<button class="primary" id="raceTest">同時送出 5 筆</button><div id="raceMsg"></div></div>' +
      '</div>' +
      (actions ? '<h3>目前註冊的 API（' + actions.length + ' 個）</h3><div class="table-wrap"><table class="t"><thead><tr><th>action</th><th>權限</th></tr></thead><tbody>' +
        actions.map(function (a) { return '<tr><td><code>' + esc(a.action) + '</code></td><td>' + esc(a.access) + '</td></tr>'; }).join('') +
        '</tbody></table></div>' : '');
  }

  function resetDemo(btn) {
    if (!confirm('確定要重置所有示範資料？')) return;
    UI.busy(btn, Api.call('resetDemo')).then(function (r) {
      $('resetMsg').innerHTML = '<div class="msg ok">' + esc(r.message) + '</div>';
      Cart.clear();
      Catalog.load();
    }).catch(function (e) { $('resetMsg').innerHTML = UI.errorHtml(e); });
  }

  function raceTest(btn) {
    var before = Catalog.byId('P007');
    var base = { customer_name: '併發測試', phone: '0900000099', address: '測試用地址', payment: '轉帳', items: [{ product_id: 'P007', qty: 1 }] };
    var calls = [1, 2, 3, 4, 5].map(function (i) {
      var data = JSON.parse(JSON.stringify(base));
      data.requestId = 'race-' + Date.now().toString(36) + '-' + i;
      return Api.call('createOrder', data).then(function (r) { return { ok: true, id: r.order.order_id }; },
        function (e) { return { ok: false, error: e.message }; });
    });
    UI.busy(btn, Promise.all(calls), '送出中…').then(function (res) {
      return Catalog.load().then(function () {
        var after = Catalog.byId('P007');
        $('raceMsg').innerHTML = '<div class="msg info">測試前庫存 <b>' + (before ? before.stock : '?') + '</b>，測試後 <b>' + (after ? after.stock : '?') + '</b>' +
          '<ol style="margin:6px 0 0;padding-left:20px">' + res.map(function (x) {
            return '<li>' + (x.ok ? '✅ 成功 ' + esc(x.id) : '❌ ' + esc(x.error)) + '</li>';
          }).join('') + '</ol></div>';
      });
    });
  }

  function showError(e) { $('adminBody').innerHTML = UI.errorHtml(e); }

  function onClick(e) {
    var t = e.target;
    if (t.closest('[data-admin-close]')) return close();
    var tb = t.closest('[data-admin-tab]');
    if (tb) { tab = tb.getAttribute('data-admin-tab'); return render(); }
    var st = t.closest('[data-admin-status]');
    if (st) { filter.status = st.getAttribute('data-admin-status'); return renderOrders(); }
    var ss = t.closest('[data-set-status]');
    if (ss) return setStatus(ss);
    var ep = t.closest('[data-edit-product]');
    if (ep) return editProduct(ep.getAttribute('data-edit-product'));
    var dp = t.closest('[data-del-product]');
    if (dp) return deleteProduct(dp);
    if (t.closest('#resetDemo')) return resetDemo(t.closest('#resetDemo'));
    if (t.closest('#raceTest')) return raceTest(t.closest('#raceTest'));
  }

  function init() {
    $('drawer').addEventListener('click', function (e) {
      if (e.target.closest('#saveProduct')) saveProduct(e.target.closest('#saveProduct'));
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && e.target.id === 'adminQ') { filter.q = e.target.value; renderOrders(); }
    });
    UI.on('auth:changed', function (u) {
      Auth.renderTop();
      if ((!u || u.role !== 'admin') && $('admin') && $('admin').classList.contains('on')) close();
    });
    Auth.renderTop();
  }

  return {
    init: init, open: open, close: close, render: render,
    addTab: function (t) { extraTabs.push(t); },
    isOpen: function (which) { return $('admin') && $('admin').classList.contains('on') && (!which || tab === which); }
  };
})();
