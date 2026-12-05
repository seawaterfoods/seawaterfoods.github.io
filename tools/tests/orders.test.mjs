// 下單、冪等、防超賣、狀態機、查單測試
export default (test, { createTestService, assert }) => {
  const buyer = { customer_name: '王小明', phone: '0911222333', address: '台北市中正區測試路 1 號', payment: '轉帳' };
  const stockOf = (call, id) => call('shopInfo').products.find(p => p.id === id).stock;

  test('orders：以資料庫價格計算金額並扣庫存，忽略前端傳來的價格', () => {
    const { call } = createTestService();
    const r = call('createOrder', { ...buyer, requestId: 'r1', items: [{ product_id: 'P001', qty: 2, price: 1 }] });
    assert.equal(r.ok, true);
    assert.equal(r.order.subtotal, 840);
    assert.equal(r.order.shipping, 160);
    assert.equal(r.order.total, 1000);
    assert.equal(r.order.status, '待付款');
    assert.equal(stockOf(call, 'P001'), 23);
  });

  test('orders：滿 1500 免運', () => {
    const { call } = createTestService();
    const r = call('createOrder', { ...buyer, requestId: 'r2', items: [{ product_id: 'P003', qty: 1 }] });
    assert.equal(r.order.shipping, 0);
  });

  test('orders：同一個 requestId 重送只建立一筆訂單、只扣一次庫存', () => {
    const { call, sent } = createTestService();
    const a = call('createOrder', { ...buyer, requestId: 'same', items: [{ product_id: 'P001', qty: 1 }] });
    const b = call('createOrder', { ...buyer, requestId: 'same', items: [{ product_id: 'P001', qty: 1 }] });
    assert.equal(a.order.order_id, b.order.order_id);
    assert.equal(b.duplicated, true);
    assert.equal(stockOf(call, 'P001'), 24);
  });

  test('orders：庫存不足時整筆失敗，不會只扣部分', () => {
    const { call } = createTestService();
    const r = call('createOrder', { ...buyer, requestId: 'r3', items: [{ product_id: 'P001', qty: 1 }, { product_id: 'P007', qty: 4 }] });
    assert.equal(r.code, 'CONFLICT');
    assert.equal(stockOf(call, 'P001'), 25);
    assert.equal(stockOf(call, 'P007'), 3);
  });

  test('orders：庫存 3 件，5 個人各買 1 件，只有 3 筆成功', () => {
    const { call } = createTestService();
    const results = [1, 2, 3, 4, 5].map(i => call('createOrder', { ...buyer, requestId: 'race' + i, items: [{ product_id: 'P007', qty: 1 }] }));
    assert.equal(results.filter(r => r.ok).length, 3);
    assert.equal(results.filter(r => r.code === 'CONFLICT').length, 2);
    assert.equal(stockOf(call, 'P007'), 0);
  });

  test('orders：輸入驗證', () => {
    const { call } = createTestService();
    assert.equal(call('createOrder', { ...buyer, requestId: 'v1', items: [] }).code, 'BAD_REQUEST');
    assert.equal(call('createOrder', { ...buyer, requestId: 'v2', items: [{ product_id: 'P001', qty: 0 }] }).code, 'BAD_REQUEST');
    assert.equal(call('createOrder', { ...buyer, phone: '123', requestId: 'v3', items: [{ product_id: 'P001', qty: 1 }] }).code, 'BAD_REQUEST');
    assert.equal(call('createOrder', { ...buyer, payment: '比特幣', requestId: 'v4', items: [{ product_id: 'P001', qty: 1 }] }).code, 'BAD_REQUEST');
    assert.equal(call('createOrder', { ...buyer, items: [{ product_id: 'P001', qty: 1 }] }).code, 'BAD_REQUEST');
  });

  test('orders：訪客用訂單編號＋手機查詢，手機不符回同樣的錯誤', () => {
    const { call } = createTestService();
    const { order } = call('createOrder', { ...buyer, requestId: 'q1', items: [{ product_id: 'P001', qty: 1 }] });
    const ok = call('lookupOrder', { order_id: order.order_id, phone: buyer.phone });
    assert.equal(ok.order.order_id, order.order_id);
    assert.equal(ok.order.address, '', '訪客查詢不顯示地址');
    const wrong = call('lookupOrder', { order_id: order.order_id, phone: '0999999999' });
    const none = call('lookupOrder', { order_id: 'SW00000000XXXX', phone: buyer.phone });
    assert.equal(wrong.code, 'NOT_FOUND');
    assert.equal(wrong.error, none.error);
  });

  test('orders：會員只看得到自己的訂單', () => {
    const { call } = createTestService();
    const member = call('demoLogin', { role: 'member' }).token;
    call('createOrder', { ...buyer, token: member, requestId: 'm1', items: [{ product_id: 'P001', qty: 1 }] });
    call('createOrder', { ...buyer, requestId: 'g1', items: [{ product_id: 'P001', qty: 1 }] });
    assert.equal(call('myOrders', { token: member }).orders.length, 1);
  });

  test('orders：取消待付款訂單會回補庫存；已取消不能再取消', () => {
    const { call } = createTestService();
    const { order } = call('createOrder', { ...buyer, requestId: 'c1', items: [{ product_id: 'P001', qty: 3 }] });
    assert.equal(stockOf(call, 'P001'), 22);
    const r = call('cancelOrder', { order_id: order.order_id, phone: buyer.phone });
    assert.equal(r.order.status, '已取消');
    assert.equal(r.order.address, '', '訪客取消後仍只回遮罩資料');
    assert.equal(stockOf(call, 'P001'), 25);
    assert.equal(call('cancelOrder', { order_id: order.order_id, phone: buyer.phone }).code, 'CONFLICT');
  });

  test('orders：別人的訂單不能取消', () => {
    const { call } = createTestService();
    const { order } = call('createOrder', { ...buyer, requestId: 'c2', items: [{ product_id: 'P001', qty: 1 }] });
    const member = call('demoLogin', { role: 'member' }).token;
    assert.equal(call('cancelOrder', { order_id: order.order_id, token: member }).code, 'NOT_FOUND');
  });
};
