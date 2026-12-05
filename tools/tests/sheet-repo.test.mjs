// SheetRepo 專屬測試：只在 --sheet 模式下有意義
export default (test, { createTestService, assert }) => {
  if (!process.argv.includes('--sheet')) return;

  test('sheet-repo：手機、訂單編號以文字保存，不會被轉成數字', () => {
    const { call, deps } = createTestService();
    const r = call('createOrder', { customer_name: '王', phone: '0911222333', address: '台北', payment: '轉帳', requestId: 'sr1', items: [{ product_id: 'P001', qty: 1 }] });
    const row = deps.repo.list('orders').find(o => o.order_id === r.order.order_id);
    assert.equal(row.phone, '0911222333');
    assert.equal(typeof deps.repo.list('products')[0].price, 'string');
    assert.equal(call('lookupOrder', { order_id: r.order.order_id, phone: '0911222333' }).order.total, 580);
  });

  test('sheet-repo：快取過期時 update 仍寫到正確的列', () => {
    const { deps } = createTestService();
    const repo = deps.repo;
    repo.list('outbox');
    repo.insert('outbox', { id: 'M1', to: 'a', subject: 's', body: 'b', status: 'logged', created_at: 'x' });
    repo.clearCache();
    repo.update('outbox', 'id', 'M1', { status: 'sent' });
    assert.equal(repo.list('outbox').find(m => m.id === 'M1').status, 'sent');
  });
};
