/**
 * 通知模組：訂閱訂單事件，寄送 Email。
 *
 * 所有信件都先寫入 outbox 表（寄信紀錄），再嘗試寄出：
 * - GAS：deps.mail 使用 MailApp 寄出（需在 Script Properties 設定 MAIL_ENABLED=true）
 * - Demo：沒有 deps.mail，只記錄到 outbox，後台「寄信紀錄」可以看到內容
 * 寄信失敗不影響下單或改狀態。
 *
 * Java 對照：@TransactionalEventListener + @Async + JavaMailSender，
 *           或 Transactional Outbox Pattern + 排程 / 訊息佇列重送
 */
var ShopModules = ShopModules || [];
ShopModules.push(function (ctx) {
  var STATUS_MAIL = {
    '已付款': '我們已收到您的付款，將盡快為您出貨。',
    '已出貨': '您的商品已交由冷凍宅配出貨，預計 1～2 天內送達，請留意收件。',
    '已取消': '您的訂單已取消，若已付款將於 7 個工作天內退款。'
  };

  function itemsText(order) {
    return order.items.map(function (i) { return '・' + i.name + ' × ' + i.qty + '　NT$' + i.amount; }).join('\n');
  }

  function orderText(order) {
    return '訂單編號：' + order.order_id + '\n' +
      '訂單狀態：' + order.status + '\n\n' + itemsText(order) + '\n\n' +
      '運費：NT$' + order.shipping + '\n合計：NT$' + order.total + '（' + order.payment + '）\n';
  }

  /** 寫入 outbox 後嘗試寄出 */
  ctx.sendMail = function (to, subject, body) {
    var row = { id: 'M' + ctx.randomHex(10).toUpperCase(), to: to, subject: subject, body: body, status: 'logged', created_at: ctx.nowText() };
    // 示範帳號使用 .example 網域（RFC 2606 保留），不會真的寄出
    if (ctx.deps.mail && !/\.example$/i.test(to)) {
      try { ctx.deps.mail({ to: to, subject: subject, body: body }); row.status = 'sent'; }
      catch (e) { row.status = 'failed: ' + String(e.message || e).slice(0, 80); }
    }
    ctx.repo.insert('outbox', row);
    return row;
  };

  ctx.subscribe('order:created', function (e) {
    var o = e.order;
    if (!o.email) return;
    ctx.sendMail(o.email, '【' + ctx.config.storeName + '】訂單 ' + o.order_id + ' 已成立',
      o.customer_name + ' 您好：\n\n感謝您的訂購，訂單內容如下。\n\n' + orderText(o) +
      (o.payment === '轉帳' ? '\n請於 3 天內轉帳至 海味銀行（999）0000-1234-5678。\n' : '') +
      '\n（本信件由技術示範網站寄出，訂單不會實際出貨）');
  });

  ctx.subscribe('order:status', function (e) {
    var o = e.order, text = STATUS_MAIL[e.to];
    if (!o.email || !text) return;
    ctx.sendMail(o.email, '【' + ctx.config.storeName + '】訂單 ' + o.order_id + ' ' + e.to,
      o.customer_name + ' 您好：\n\n' + text + '\n\n' + orderText(o) + '\n（本信件由技術示範網站寄出）');
  });
});
