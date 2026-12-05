// 模擬金流測試
export default (test, { createTestService, assert }) => {
  const buyer = { customer_name: '王小明', phone: '0911222333', address: '台北市', payment: '信用卡' };
  const card = (number, exp = '12/30', cvc = '123') => ({ number, exp, cvc });

  function order(call, extra = {}) {
    return call('createOrder', { ...buyer, ...extra, requestId: 'p' + Math.random().toString(36).slice(2), items: [{ product_id: 'P001', qty: 1 }] }).order;
  }

  test('payment：成功卡號會把訂單改為已付款，只存末四碼', () => {
    const { call, deps } = createTestService();
    const o = order(call);
    const r = call('payOrder', { order_id: o.order_id, phone: buyer.phone, card: card('4242 4242 4242 4242') });
    assert.equal(r.ok, true);
    assert.equal(r.order.status, '已付款');
    assert.equal(r.payment.card_last4, '4242');
    assert.equal(r.payment.amount, o.total);
    const stored = JSON.stringify(['payments', 'orders', 'order_items'].map(t => deps.repo.list(t)));
    assert.ok(!stored.includes('4242424242424242'));
  });

  test('payment：拒絕卡號回 PAYMENT_DECLINED，訂單維持待付款', () => {
    const { call } = createTestService();
    const o = order(call);
    const r = call('payOrder', { order_id: o.order_id, phone: buyer.phone, card: card('4000000000000002') });
    assert.equal(r.code, 'PAYMENT_DECLINED');
    assert.equal(call('lookupOrder', { order_id: o.order_id, phone: buyer.phone }).order.status, '待付款');
  });

  test('payment：重複付款不會重複扣款（冪等）', () => {
    const { call } = createTestService();
    const o = order(call);
    call('payOrder', { order_id: o.order_id, phone: buyer.phone, card: card('4242424242424242') });
    const again = call('payOrder', { order_id: o.order_id, phone: buyer.phone, card: card('4242424242424242') });
    assert.equal(again.ok, true);
    assert.equal(again.alreadyPaid, true);
  });

  test('payment：卡號 Luhn、到期日、CVC 驗證', () => {
    const { call } = createTestService({ now: () => new Date('2026-12-05T00:00:00Z') });
    const o = order(call);
    const pay = c => call('payOrder', { order_id: o.order_id, phone: buyer.phone, card: c }).code;
    assert.equal(pay(card('4242424242424241')), 'BAD_REQUEST');
    assert.equal(pay(card('4242424242424242', '11/26')), 'BAD_REQUEST');
    assert.equal(pay(card('4242424242424242', '13/30')), 'BAD_REQUEST');
    assert.equal(pay(card('4242424242424242', '12/30', '12')), 'BAD_REQUEST');
    assert.equal(call('payOrder', { order_id: o.order_id, phone: buyer.phone, card: card('4242424242424242', '12/26') }).ok, true);
  });

  test('payment：轉帳訂單不能用信用卡付款；別人的訂單不能付款', () => {
    const { call } = createTestService();
    const o = order(call, { payment: '轉帳' });
    assert.equal(call('payOrder', { order_id: o.order_id, phone: buyer.phone, card: card('4242424242424242') }).code, 'BAD_REQUEST');
    const o2 = order(call);
    assert.equal(call('payOrder', { order_id: o2.order_id, phone: '0900000000', card: card('4242424242424242') }).code, 'NOT_FOUND');
  });

  test('payment：已取消的訂單不能付款', () => {
    const { call } = createTestService();
    const o = order(call);
    call('cancelOrder', { order_id: o.order_id, phone: buyer.phone });
    assert.equal(call('payOrder', { order_id: o.order_id, phone: buyer.phone, card: card('4242424242424242') }).code, 'CONFLICT');
  });
};
