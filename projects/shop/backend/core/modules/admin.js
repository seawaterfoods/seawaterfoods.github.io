/**
 * 管理後台模組（全部需要 admin 角色）
 *
 * adminDashboard    總覽儀表板（今日、待辦、近 7 日、熱銷、客服、AI）
 * adminOrders       訂單列表＋統計
 * adminSetStatus    依狀態機變更訂單狀態
 * adminProducts     全部商品（含已下架）
 * adminSaveProduct  新增／修改商品
 * adminDeleteProduct 下架商品（軟刪除）
 * adminOutbox       寄信紀錄
 * resetDemo         重置示範資料
 *
 * Java 對照：@RestController @RequestMapping("/api/admin") + @PreAuthorize("hasRole('ADMIN')")
 */
var ShopModules = ShopModules || [];
ShopModules.push(function (ctx) {
  // 狀態常數由 orders 模組提供；模組載入順序不固定，所以在 handler 內才取用
  var COLOR = /^#[0-9a-fA-F]{6}$/;

  ctx.route('adminOrders', 'admin', function (req, user) {
    var full = ctx.isFullAdmin(user);       // 唯讀示範管理員：姓名、手機、地址、Email 遮罩，也不能用手機搜尋
    var status = req.status ? String(req.status) : '';
    var q = String(req.q || '').trim().toLowerCase();
    var all = ctx.repo.list('orders');
    var S = ctx.ORDER_STATUS;

    var stats = { count: all.length, revenue: 0, byStatus: {} };
    Object.keys(S).forEach(function (k) { stats.byStatus[S[k]] = 0; });
    all.forEach(function (o) {
      stats.byStatus[o.status] = (stats.byStatus[o.status] || 0) + 1;
      if (o.status === S.PAID || o.status === S.SHIPPED || o.status === S.DONE) stats.revenue += Number(o.total);
    });
    stats.lowStock = ctx.repo.list('products')
      .filter(function (p) { return ctx.bool(p.active) && Number(p.stock) <= 5; })
      .map(function (p) { return { id: p.id, name: p.name, stock: Number(p.stock) }; });

    var orders = all
      .filter(function (o) { return !status || o.status === status; })
      .filter(function (o) { return !q || (o.order_id + (full ? o.customer_name + o.phone : '')).toLowerCase().indexOf(q) >= 0; })
      .sort(function (a, b) { return String(b.created_at).localeCompare(String(a.created_at)); })
      .slice(0, 100)
      .map(function (o) {
        var v = ctx.orderView(o, { full: full, maskName: !full });
        v.payments = (ctx.paymentsOf ? ctx.paymentsOf(o.order_id) : []).map(function (p) {
          return { payment_id: p.payment_id, result: p.result, card: p.card_brand + ' *' + p.card_last4, at: p.created_at, message: p.message };
        });
        return v;
      });
    return { orders: orders, stats: stats };
  });

  ctx.route('adminSetStatus', 'admin-write', function (req, user) {
    var to = ctx.text(req.status, '狀態');
    var note = ctx.text(req.note, '備註', { optional: true, max: 100 });
    return { order: ctx.transitionOrder(ctx.text(req.order_id, '訂單編號'), to, { type: 'admin', name: user.name }, note) };
  });

  ctx.route('adminProducts', 'admin', function () {
    return { products: ctx.repo.list('products').map(ctx.productView) };
  });

  ctx.route('adminSaveProduct', 'admin-write', function (req) {
    var p = req.product || {};
    var data = {
      name: ctx.text(p.name, '品名', { max: 40 }),
      category: ctx.text(p.category, '分類', { max: 20 }),
      origin: ctx.text(p.origin, '產地', { max: 20 }),
      unit: ctx.text(p.unit, '規格', { max: 30 }),
      price: ctx.int(p.price, '價格', 1, 100000),
      stock: ctx.int(p.stock, '庫存', 0, 9999),
      emoji: ctx.text(p.emoji || '🐟', '圖示', { max: 8 }),
      color: ctx.text(p.color || '#2a9d8f', '顏色', { pattern: COLOR }),
      description: ctx.text(p.description, '說明', { optional: true, max: 300 }),
      active: p.active === undefined ? true : ctx.bool(p.active),
      updated_at: ctx.nowText()
    };
    return ctx.withLock(function () {
      if (p.id) {
        if (!ctx.find('products', 'id', p.id)) throw ctx.error('NOT_FOUND', '查無商品 ' + p.id);
        return { product: ctx.productView(ctx.repo.update('products', 'id', p.id, data)) };
      }
      var max = 0;
      ctx.repo.list('products').forEach(function (x) { var n = Number(String(x.id).slice(1)); if (n > max) max = n; });
      data.id = 'P' + ('00' + (max + 1)).slice(-3);
      ctx.repo.insert('products', data);
      return { product: ctx.productView(data), created: true };
    });
  });

  /** 下架而不是刪除：歷史訂單仍會參照這個商品 */
  ctx.route('adminDeleteProduct', 'admin-write', function (req) {
    var id = ctx.text(req.id, '商品編號');
    if (!ctx.find('products', 'id', id)) throw ctx.error('NOT_FOUND', '查無商品 ' + id);
    return { product: ctx.productView(ctx.repo.update('products', 'id', id, { active: false, updated_at: ctx.nowText() })) };
  });

  /**
   * 總覽儀表板：今日營運、待辦、近 7 日、熱銷、客服與 AI 狀況。
   * 全部即時計算（資料量小）；量大時應改成排程彙總或 SQL GROUP BY。
   */
  ctx.route('adminDashboard', 'admin', function (req, user) {
    var S = ctx.ORDER_STATUS;
    var PAID = {}; PAID[S.PAID] = PAID[S.SHIPPED] = PAID[S.DONE] = true;
    var today = ctx.nowText().slice(0, 10);
    var base = ctx.now().getTime() + 8 * 3600 * 1000;          // 台北時間，與 nowText 一致
    var days = [], byDay = {};
    for (var i = 6; i >= 0; i--) {
      var d = new Date(base - i * 86400000).toISOString().slice(0, 10);
      byDay[d] = { date: d, orders: 0, revenue: 0 };
      days.push(byDay[d]);
    }

    var orders = ctx.repo.list('orders');
    var todayStat = { orders: 0, revenue: 0, newMembers: 0 };
    var todo = { toPay: 0, toShip: 0 };
    var valid = {};                                              // 未取消的訂單，用來算熱銷
    orders.forEach(function (o) {
      var d = String(o.created_at).slice(0, 10);
      var paid = !!PAID[o.status];
      if (byDay[d]) { byDay[d].orders++; if (paid) byDay[d].revenue += Number(o.total) || 0; }
      if (d === today) { todayStat.orders++; if (paid) todayStat.revenue += Number(o.total) || 0; }
      if (o.status === S.PENDING) todo.toPay++;
      if (o.status === S.PAID) todo.toShip++;
      if (o.status !== S.CANCELLED) valid[o.order_id] = true;
    });
    todayStat.newMembers = ctx.repo.list('users').filter(function (u) {
      return u.role !== 'admin' && String(u.created_at).slice(0, 10) === today;
    }).length;

    var sold = {};
    ctx.repo.list('order_items').forEach(function (it) {
      if (!valid[it.order_id]) return;
      var s = sold[it.product_id] || (sold[it.product_id] = { id: it.product_id, name: it.name, qty: 0, amount: 0 });
      s.qty += Number(it.qty) || 0;
      s.amount += Number(it.amount) || 0;
    });
    var topProducts = Object.keys(sold).map(function (k) { return sold[k]; })
      .sort(function (a, b) { return b.qty - a.qty || b.amount - a.amount; })
      .slice(0, 5);

    var products = ctx.repo.list('products').filter(function (p) { return ctx.bool(p.active); });
    var lowStock = products.filter(function (p) { return Number(p.stock) <= 5; })
      .sort(function (a, b) { return Number(a.stock) - Number(b.stock); })
      .map(function (p) { return { id: p.id, name: p.name, stock: Number(p.stock) }; });

    var sessions = ctx.repo.list('chat_sessions');
    var chat = {
      sessions: sessions.length,
      waitingHuman: sessions.filter(function (s) { return s.mode === 'human'; }).length,
      unread: sessions.reduce(function (n, s) { return n + (Number(s.unread) || 0); }, 0)
    };

    var traces = ctx.repo.list('ai_traces');
    var ai = { total: traces.length, today: 0, ok: 0, degraded: 0, fallback: 0, avgMs: 0, tokensIn: 0, tokensOut: 0 };
    var ms = 0;
    traces.forEach(function (t) {
      if (String(t.created_at).slice(0, 10) === today) ai.today++;
      if (t.status === 'ok' || t.status === 'degraded' || t.status === 'fallback') ai[t.status]++;
      ms += Number(t.total_ms) || 0;
      ai.tokensIn += Number(t.tokens_in) || 0;
      ai.tokensOut += Number(t.tokens_out) || 0;
    });
    ai.avgMs = traces.length ? Math.round(ms / traces.length) : 0;

    var recent = orders.slice()
      .sort(function (a, b) { return String(b.created_at).localeCompare(String(a.created_at)); })
      .slice(0, 5)
      .map(function (o) {
        return { order_id: o.order_id, customer_name: ctx.isFullAdmin(user) ? o.customer_name : ctx.maskName(o.customer_name), total: Number(o.total) || 0, status: o.status, created_at: o.created_at };
      });

    return {
      generatedAt: ctx.nowText(), today: todayStat, todo: todo, days: days,
      products: { active: products.length, lowStock: lowStock }, topProducts: topProducts,
      chat: chat, ai: ai, recentOrders: recent
    };
  });

  ctx.route('adminOutbox', 'admin', function (req, user) {
    var full = ctx.isFullAdmin(user);
    var mails = ctx.repo.list('outbox')
      .sort(function (a, b) { return String(b.created_at).localeCompare(String(a.created_at)); })
      .slice(0, 50)
      .map(function (m) {
        if (full) return m;
        // 唯讀：收件 Email 與信件開頭的稱呼（客人姓名）遮罩
        var body = String(m.body || '').replace(/^(.*?)( 您好)/, function (x, n, rest) { return ctx.maskName(n) + rest; });
        return { id: m.id, to: ctx.redactText(m.to), subject: m.subject, body: ctx.redactText(body), status: m.status, created_at: m.created_at };
      });
    return { mails: mails };
  });

  ctx.route('resetDemo', 'admin-write', function () {
    if (ctx.deps.cooldown && !ctx.deps.cooldown('resetDemo', 30)) {
      throw ctx.error('TOO_MANY_REQUESTS', '30 秒內只能重置一次');
    }
    ctx.withLock(function () { ctx.seed(); });
    return { message: '示範資料已重置' };
  });
});
