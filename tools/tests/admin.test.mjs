// 管理後台、Email 通知、重置測試
export default (test, { createTestService, assert }) => {
  const buyer = { customer_name: '王小明', phone: '0911222333', address: '台北市', payment: '轉帳' };
  const admin = call => call('demoLogin', { role: 'admin' }).token;

  test('admin：狀態依狀態機流轉，非法轉換被拒絕', () => {
    const { call } = createTestService();
    const token = admin(call);
    const { order } = call('createOrder', { ...buyer, requestId: 'a1', items: [{ product_id: 'P001', qty: 1 }] });
    assert.equal(call('adminSetStatus', { token, order_id: order.order_id, status: '已出貨' }).code, 'CONFLICT');
    assert.equal(call('adminSetStatus', { token, order_id: order.order_id, status: '已付款' }).order.status, '已付款');
    assert.equal(call('adminSetStatus', { token, order_id: order.order_id, status: '已出貨' }).order.status, '已出貨');
    const done = call('adminSetStatus', { token, order_id: order.order_id, status: '已完成' });
    assert.equal(done.order.status, '已完成');
    assert.deepEqual(done.order.next, []);
    assert.equal(done.order.history.length, 4);
  });

  test('adminDashboard：今日、待辦、近 7 日、熱銷（排除取消）、低庫存、客服與 AI', () => {
    const { call } = createTestService();
    const token = admin(call);
    const empty = call('adminDashboard', { token });
    assert.equal(empty.days.length, 7);
    assert.equal(empty.today.orders, 0);
    assert.deepEqual(empty.topProducts, []);

    const o1 = call('createOrder', { ...buyer, requestId: 'd1', items: [{ product_id: 'P001', qty: 2 }] }).order;
    call('createOrder', { ...buyer, requestId: 'd2', items: [{ product_id: 'P003', qty: 1 }] });
    const o3 = call('createOrder', { ...buyer, requestId: 'd3', items: [{ product_id: 'P002', qty: 9 }] }).order;
    call('adminSetStatus', { token, order_id: o1.order_id, status: '已付款' });
    call('adminSetStatus', { token, order_id: o3.order_id, status: '已取消', note: '測試' });
    call('chat', { visitorId: 'visitor-dash-0001', message: '運費怎麼算？' });
    call('chat', { visitorId: 'visitor-dash-0001', message: '/human' });

    const d = call('adminDashboard', { token });
    assert.equal(d.today.orders, 3);
    assert.equal(d.today.revenue, o1.total);                 // 只算已付款
    assert.deepEqual(d.todo, { toPay: 1, toShip: 1 });
    assert.equal(d.days[6].orders, 3);
    assert.equal(d.days[6].date, d.generatedAt.slice(0, 10));
    assert.equal(d.topProducts[0].id, 'P001');
    assert.equal(d.topProducts[0].qty, 2);
    assert.ok(!d.topProducts.some(p => p.id === 'P002'));    // 取消的訂單不算熱銷
    assert.ok(d.products.lowStock.some(p => p.id === 'P003' && p.stock === 5));
    assert.equal(d.chat.waitingHuman, empty.chat.waitingHuman + 1);     // 示範資料本身就有一筆等待真人的對話
    assert.ok(d.ai.total > empty.ai.total && d.ai.ok > empty.ai.ok);
    assert.equal(d.recentOrders.length, 3);

    const member = call('demoLogin', { role: 'member' }).token;
    assert.equal(call('adminDashboard', { token: member }).code, 'FORBIDDEN');
  });

  test('admin：會員呼叫後台 API 得到 403', () => {
    const { call } = createTestService();
    const member = call('demoLogin', { role: 'member' }).token;
    assert.equal(call('adminOrders', { token: member }).code, 'FORBIDDEN');
    assert.equal(call('adminOrders').code, 'UNAUTHORIZED');
  });

  test('admin：新增、修改、下架商品；下架後前台看不到', () => {
    const { call } = createTestService();
    const token = admin(call);
    const created = call('adminSaveProduct', { token, product: { name: '測試蟹', category: '蝦蟹貝', origin: '基隆', unit: '1 隻', price: 999, stock: 5 } });
    assert.equal(created.product.id, 'P013');
    const updated = call('adminSaveProduct', { token, product: { ...created.product, price: 888 } });
    assert.equal(updated.product.price, 888);
    assert.equal(call('adminSaveProduct', { token, product: { ...created.product, price: -1 } }).code, 'BAD_REQUEST');
    call('adminDeleteProduct', { token, id: 'P013' });
    assert.ok(!call('shopInfo').products.some(p => p.id === 'P013'));
    assert.ok(call('adminProducts', { token }).products.some(p => p.id === 'P013' && !p.active));
  });

  test('notify：下單與出貨寄信，寫入 outbox；.example 網域不實際寄出', () => {
    const { call, sent } = createTestService();
    const token = admin(call);
    const { order } = call('createOrder', { ...buyer, email: 'buyer@test.tw', requestId: 'n1', items: [{ product_id: 'P001', qty: 1 }] });
    call('createOrder', { ...buyer, email: 'x@seawater.example', requestId: 'n2', items: [{ product_id: 'P001', qty: 1 }] });
    call('adminSetStatus', { token, order_id: order.order_id, status: '已付款' });
    call('adminSetStatus', { token, order_id: order.order_id, status: '已出貨' });
    const mails = call('adminOutbox', { token }).mails;
    assert.equal(mails.length, 4);
    assert.equal(sent.mail.length, 3);
    assert.ok(mails.some(m => m.status === 'logged' && m.to === 'x@seawater.example'));
    assert.ok(sent.mail.some(m => m.subject.includes('已出貨')));
  });

  test('notify：寄信失敗不影響下單', () => {
    const { call } = createTestService({ mail: () => { throw new Error('quota'); } });
    const r = call('createOrder', { ...buyer, email: 'buyer@test.tw', requestId: 'n3', items: [{ product_id: 'P001', qty: 1 }] });
    assert.equal(r.ok, true);
  });

  test('resetDemo：還原商品與庫存，30 秒內不能重複重置', () => {
    const { call } = createTestService();
    const token = admin(call);
    call('createOrder', { ...buyer, requestId: 'z1', items: [{ product_id: 'P001', qty: 5 }] });
    assert.equal(call('resetDemo', { token }).ok, true);
    assert.equal(call('shopInfo').products.find(p => p.id === 'P001').stock, 25);
    assert.equal(call('adminOrders', { token }).orders.length, 0);
    assert.equal(call('resetDemo', { token }).code, 'TOO_MANY_REQUESTS');
  });
};
