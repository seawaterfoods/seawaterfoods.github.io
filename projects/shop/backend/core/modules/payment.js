/**
 * 模擬金流：信用卡付款。
 *
 * 測試卡號（任何未過期的到期日、任意 3 碼 CVC）：
 *   4242 4242 4242 4242  付款成功
 *   4000 0000 0000 0002  發卡行拒絕
 *   4000 0000 0000 9995  餘額不足
 *   其他通過 Luhn 檢查的卡號  付款成功
 *
 * 安全原則：完整卡號與 CVC 只在記憶體中驗證，資料表只存卡別與末四碼。
 * 真實金流的卡號根本不會經過商店後端，見說明文件。
 *
 * Java 對照：PaymentService + 金流 SDK（Pay by Prime / Token）、@Transactional、
 *           付款通知 Webhook 驗簽與冪等處理
 */
var ShopModules = ShopModules || [];
ShopModules.push(function (ctx) {
  var MAX_DECLINES = 5;

  var SCENARIOS = {
    '4000000000000002': { ok: false, message: '發卡行拒絕交易（模擬）' },
    '4000000000009995': { ok: false, message: '餘額不足（模擬）' }
  };

  /** Luhn 演算法：信用卡號的檢查碼 */
  function luhn(num) {
    var sum = 0, dbl = false;
    for (var i = num.length - 1; i >= 0; i--) {
      var d = Number(num[i]);
      if (dbl) { d *= 2; if (d > 9) d -= 9; }
      sum += d;
      dbl = !dbl;
    }
    return sum % 10 === 0;
  }

  function brand(num) {
    if (/^4/.test(num)) return 'VISA';
    if (/^(5[1-5]|2[2-7])/.test(num)) return 'Mastercard';
    if (/^35/.test(num)) return 'JCB';
    if (/^3[47]/.test(num)) return 'AMEX';
    return 'UNKNOWN';
  }

  function validateCard(card) {
    card = card || {};
    var num = String(card.number || '').replace(/[\s-]/g, '');
    if (!/^\d{13,19}$/.test(num) || !luhn(num)) throw ctx.error('BAD_REQUEST', '卡號格式不正確');
    var m = /^(\d{2})\s*\/\s*(\d{2})$/.exec(String(card.exp || ''));
    if (!m || Number(m[1]) < 1 || Number(m[1]) > 12) throw ctx.error('BAD_REQUEST', '到期日格式為 MM/YY');
    var now = ctx.now();
    var expEnd = new Date(Date.UTC(2000 + Number(m[2]), Number(m[1]), 1));   // 到期月份的下個月 1 號
    if (expEnd <= now) throw ctx.error('BAD_REQUEST', '卡片已過期');
    var cvcLen = brand(num) === 'AMEX' ? 4 : 3;
    if (!new RegExp('^\\d{' + cvcLen + '}$').test(String(card.cvc || ''))) throw ctx.error('BAD_REQUEST', '安全碼格式不正確');
    return { number: num, brand: brand(num), last4: num.slice(-4) };
  }

  ctx.route('payOrder', 'public', function (req, user) {
    var o0 = ctx.loadOwnedOrder(req.order_id, user, req.phone);
    // 回完整收件資料的條件與 cancelOrder 相同：會員本人或完整管理員。只憑手機驗證的人拿遮罩版
    var full = !!(user && (user.id === o0.user_id || ctx.isFullAdmin(user)));

    // 檢查狀態、失敗次數、寫入付款紀錄、改狀態整段在鎖內：
    // 兩個付款請求同時進來時，第二個會在鎖內看到「已付款」，不會重複扣款
    return ctx.withLock(function () {
      var o = ctx.find('orders', 'order_id', o0.order_id);   // 鎖內重讀最新狀態
      if (o.payment !== '信用卡') throw ctx.error('BAD_REQUEST', '此訂單付款方式為「' + o.payment + '」');

      // 冪等：已付款就直接回成功，不重複扣款
      if (o.status === ctx.ORDER_STATUS.PAID || o.status === ctx.ORDER_STATUS.SHIPPED || o.status === ctx.ORDER_STATUS.DONE) {
        return { order: ctx.orderView(o, { full: full }), alreadyPaid: true };
      }
      if (o.status !== ctx.ORDER_STATUS.PENDING) throw ctx.error('CONFLICT', '訂單目前為「' + o.status + '」，無法付款');

      var declines = ctx.repo.list('payments').filter(function (p) { return p.order_id === o.order_id && p.result !== 'success'; }).length;
      if (declines >= MAX_DECLINES) throw ctx.error('TOO_MANY_REQUESTS', '付款失敗次數過多，請改用其他付款方式或聯繫客服');

      var card = validateCard(req.card);
      var scenario = SCENARIOS[card.number] || { ok: true, message: '授權成功（模擬）' };
      var payment = {
        payment_id: 'PAY' + ctx.randomHex(12).toUpperCase(),
        order_id: o.order_id,
        amount: Number(o.total),                      // 金額來自訂單，不接受前端傳入
        card_brand: card.brand,
        card_last4: card.last4,                       // 只存末四碼
        result: scenario.ok ? 'success' : 'declined',
        message: scenario.message,
        created_at: ctx.nowText()
      };
      ctx.repo.insert('payments', payment);

      if (!scenario.ok) throw ctx.error('PAYMENT_DECLINED', scenario.message + '，請換一張卡再試');

      var view = ctx.transitionOrder(o.order_id, ctx.ORDER_STATUS.PAID, { type: 'payment', name: '模擬金流' },
        card.brand + ' 末四碼 ' + card.last4 + '，交易序號 ' + payment.payment_id);
      return {
        order: full ? view : ctx.orderView(ctx.find('orders', 'order_id', o.order_id)),
        payment: { payment_id: payment.payment_id, amount: payment.amount, card_brand: card.brand, card_last4: card.last4 }
      };
    });
  });

  ctx.paymentsOf = function (orderId) {
    return ctx.repo.list('payments').filter(function (p) { return p.order_id === orderId; });
  };
});
