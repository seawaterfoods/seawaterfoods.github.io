/**
 * GAS 端的外部整合與基礎設施（注入給 createShopService 的 deps）
 *
 * Script Properties：
 *   SHEET_ID                  資料庫試算表（setup() 自動建立）
 *   JWT_SECRET                JWT 簽章金鑰（setup() 自動產生）
 *   NVIDIA_API_KEY            build.nvidia.com 的 API Key（自行填入；沒填則客服用規則式回覆）
 *   NVIDIA_MODEL              模型名稱（預設 meta/llama-3.1-8b-instruct）
 *   MAIL_ENABLED              true 才會用 MailApp 實際寄信
 *   TELEGRAM_BOT_TOKEN        Telegram Bot Token（選用）
 *   TELEGRAM_ADMIN_CHAT       轉真人時通知的 chat id（選用）
 *   TELEGRAM_WEBHOOK_SECRET   Webhook 網址上的驗證參數（setup() 自動產生）
 *   WEB_APP_URL               部署後的 /exec 網址（設定 Telegram Webhook 用）
 */
var GAS_DEFAULT_MODEL = 'meta/llama-3.1-8b-instruct';

function gasProps() { return PropertiesService.getScriptProperties(); }

function gasRandomHex(len) {
  var s = '';
  while (s.length < len) s += Utilities.getUuid().replace(/-/g, '');   // UUID v4 由安全亂數產生
  return s.slice(0, len);
}

var _gasLockDepth = 0;

/**
 * 可重入的全域鎖。
 * transitionOrder 會在 createOrder 等已持有鎖的程式裡再次呼叫 withLock，
 * LockService 本身不可重入，所以用計數器判斷「是不是已經在鎖裡」。
 */
function gasLock(repo) {
  return function (fn) {
    if (_gasLockDepth > 0) {
      _gasLockDepth++;
      try { return fn(); } finally { _gasLockDepth--; }
    }
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) throw new ShopError('TOO_MANY_REQUESTS', '目前下單人數較多，請稍後再試');
    _gasLockDepth = 1;
    try {
      repo.clearCache();            // 取得鎖之後重新讀取，才能看到別人剛寫入的資料
      return fn();
    } finally {
      SpreadsheetApp.flush();       // 釋放鎖之前確保寫入已送出
      _gasLockDepth = 0;
      lock.releaseLock();
    }
  };
}

/** 以 CacheService 實作的計數器（限流、登入失敗次數）。非原子操作，示範等級足夠 */
function gasCounter() {
  var cache = CacheService.getScriptCache();
  function read(key) {
    var raw = cache.get('c:' + key);
    if (!raw) return null;
    try { var o = JSON.parse(raw); return o.until > Date.now() ? o : null; } catch (e) { return null; }
  }
  return {
    get: function (key) { var o = read(key); return o ? o.count : 0; },
    incr: function (key, ttlSec) {
      var o = read(key) || { count: 0, until: Date.now() + ttlSec * 1000 };
      o.count++;
      var remain = Math.max(1, Math.ceil((o.until - Date.now()) / 1000));
      cache.put('c:' + key, JSON.stringify(o), Math.min(remain, 21600));
      return o.count;
    },
    clear: function (key) { cache.remove('c:' + key); }
  };
}

function gasCooldown(key, seconds) {
  var cache = CacheService.getScriptCache();
  if (cache.get('cd:' + key)) return false;
  cache.put('cd:' + key, '1', seconds);
  return true;
}

function gasLlm(messages) {
  var props = gasProps();
  var key = props.getProperty('NVIDIA_API_KEY');
  if (!key) throw new Error('NVIDIA_API_KEY 未設定');
  var res = UrlFetchApp.fetch('https://integrate.api.nvidia.com/v1/chat/completions', {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + key },
    payload: JSON.stringify({
      model: props.getProperty('NVIDIA_MODEL') || GAS_DEFAULT_MODEL,
      messages: messages,
      temperature: 0.3,
      max_tokens: 300
    }),
    muteHttpExceptions: true
  });
  var code = res.getResponseCode();
  if (code !== 200) throw new Error('LLM HTTP ' + code + '：' + res.getContentText().slice(0, 200));
  return JSON.parse(res.getContentText()).choices[0].message.content;
}

function gasMail(m) {
  if (gasProps().getProperty('MAIL_ENABLED') !== 'true') throw new Error('MAIL_ENABLED 未開啟');
  MailApp.sendEmail({ to: m.to, subject: m.subject, body: m.body, name: '海味鮮市（技術示範）' });
}

function gasTelegramSend(chatId, text) {
  var token = gasProps().getProperty('TELEGRAM_BOT_TOKEN');
  if (!token) return;
  UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/sendMessage', {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({ chat_id: chatId, text: String(text).slice(0, 4000) }),
    muteHttpExceptions: true
  });
}

function gasDeps() {
  var props = gasProps();
  var ssId = props.getProperty('SHEET_ID');
  if (!ssId) throw new Error('尚未執行 setup()');
  var repo = SheetRepo(SpreadsheetApp.openById(ssId));
  var deps = {
    repo: repo,
    lock: gasLock(repo),
    now: function () { return new Date(); },
    randomHex: gasRandomHex,
    secret: props.getProperty('JWT_SECRET'),
    counter: gasCounter(),
    cooldown: gasCooldown,
    mail: gasMail,
    telegramSend: props.getProperty('TELEGRAM_BOT_TOKEN') ? gasTelegramSend : null,
    logError: function (e, ctx) { console.error(e && e.stack || e, JSON.stringify(ctx || {}).slice(0, 500)); },
    config: { telegramAdminChat: props.getProperty('TELEGRAM_ADMIN_CHAT') || '' }
  };
  if (props.getProperty('NVIDIA_API_KEY')) deps.llm = gasLlm;
  return deps;
}

var _gasService = null;
function getService() {
  if (!_gasService) _gasService = createShopService(gasDeps());
  return _gasService;
}
