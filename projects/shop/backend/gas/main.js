/**
 * GAS Web App 入口
 *
 * 前端以 POST text/plain 送 JSON（避免 CORS 預檢，GAS 無法回應 OPTIONS），
 * 這裡解析後交給與瀏覽器 Demo 模式完全相同的 service.handle()。
 *
 * Telegram Webhook 也打同一個網址，以 update_id 欄位辨識。
 *
 * Java 對照：DispatcherServlet + @RestController；Telegram 對應另一個 @PostMapping("/telegram")
 */
function doGet() {
  var s = getService();
  return json({ ok: true, name: s.config.storeName, actions: s.actions().length, at: new Date().toISOString() });
}

function doPost(e) {
  var body;
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return json({ ok: false, code: 'BAD_REQUEST', status: 400, error: 'JSON 格式錯誤' });
  }
  if (body && body.update_id !== undefined) {
    handleTelegram(body, (e.parameter || {}).tg);
    return json({ ok: true });
  }
  // 前端的請求一律不帶 meta：前端無法自稱可信來源
  return json(getService().handle(body));
}

function json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/**
 * Telegram 訊息 → 客服模組
 * - 網址參數 tg 必須等於 TELEGRAM_WEBHOOK_SECRET，否則忽略（GAS 讀不到 Telegram 的 secret header）
 * - GAS 回應是 302 轉址，Telegram 可能視為失敗而重送，所以用 update_id 去重
 */
function handleTelegram(update, secret) {
  var props = gasProps();
  var expected = props.getProperty('TELEGRAM_WEBHOOK_SECRET');
  if (!expected || secret !== expected) return;

  var cache = CacheService.getScriptCache();
  var dedupKey = 'tg:' + update.update_id;
  if (cache.get(dedupKey)) return;
  cache.put(dedupKey, '1', 21600);

  var msg = update.message;
  if (!msg || !msg.text || !msg.chat) return;
  var chatId = String(msg.chat.id);
  var text = String(msg.text).trim();

  if (text === '/start') {
    gasTelegramSend(chatId, '歡迎來到海味鮮市（技術示範）🦐\n可以問我運費、付款、配送、保存方式或商品價格，\n也能傳「訂單編號 手機」查訂單。\n輸入 /human 轉真人客服，/ai 切回 AI。');
    return;
  }

  var res = getService().handle(
    { action: 'chat', visitorId: 'tg_' + chatId, name: (msg.from && msg.from.first_name) || 'Telegram 使用者', message: text },
    { trusted: true, channel: 'telegram' }
  );
  if (!res.ok) { gasTelegramSend(chatId, res.error); return; }
  res.messages.forEach(function (m) {
    if (m.role === 'ai' || m.role === 'system') gasTelegramSend(chatId, m.content);
  });
}
