/**
 * 資料表定義。
 * - GAS：每張表對應 Google Sheets 的一個工作表，第一列是欄位名稱
 * - Demo：存在瀏覽器 localStorage 的 JSON
 *
 * Java 對照：@Entity 類別 + Flyway/Liquibase 的 schema migration。
 */
var ShopSchema = {
  users: ['id', 'email', 'name', 'phone', 'role', 'pass_salt', 'pass_hash', 'created_at'],
  products: ['id', 'name', 'category', 'origin', 'unit', 'price', 'stock', 'emoji', 'color', 'description', 'active', 'updated_at'],
  orders: ['order_id', 'user_id', 'customer_name', 'phone', 'email', 'address', 'payment', 'note', 'status',
    'subtotal', 'shipping', 'total', 'request_id', 'history', 'created_at', 'updated_at', 'chat_session'],
  order_items: ['order_id', 'product_id', 'name', 'unit', 'price', 'qty', 'amount'],
  payments: ['payment_id', 'order_id', 'amount', 'card_brand', 'card_last4', 'result', 'message', 'created_at'],
  outbox: ['id', 'to', 'subject', 'body', 'status', 'created_at'],
  chat_sessions: ['visitor_id', 'name', 'channel', 'mode', 'unread', 'updated_at'],
  chat_messages: ['id', 'visitor_id', 'role', 'source', 'content', 'trace_id', 'created_at'],
  faq: ['id', 'question', 'answer'],
  ai_traces: ['trace_id', 'visitor_id', 'channel', 'user_text', 'reply', 'status', 'llm_calls', 'tools_used',
    'total_ms', 'tokens_in', 'tokens_out', 'model', 'steps', 'created_at']
};

/** 各表的主鍵欄位 */
var ShopKeys = {
  users: 'id', products: 'id', orders: 'order_id', order_items: 'order_id', payments: 'payment_id',
  outbox: 'id', chat_sessions: 'visitor_id', chat_messages: 'id', faq: 'id', ai_traces: 'trace_id'
};
