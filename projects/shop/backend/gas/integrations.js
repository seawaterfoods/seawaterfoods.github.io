/**
 * GAS 端的外部整合與基礎設施（注入給 createShopService 的 deps）
 *
 * Script Properties：
 *   SHEET_ID                  資料庫試算表（setup() 自動建立）
 *   JWT_SECRET                JWT 簽章金鑰（setup() 自動產生）
 *   NVIDIA_API_KEY            build.nvidia.com 的 API Key（自行填入；沒填則客服用規則式回覆）
 *   NVIDIA_MODEL              主模型（預設見 GAS_DEFAULT_MODEL）
 *   NVIDIA_FALLBACK_MODEL     備援模型（預設見 GAS_FALLBACK_MODEL）
 *   MAIL_ENABLED              true 才會用 MailApp 實際寄信
 *   TELEGRAM_BOT_TOKEN        Telegram Bot Token（選用）
 *   TELEGRAM_ADMIN_CHAT       轉真人時通知的 chat id（選用）
 *   TELEGRAM_WEBHOOK_SECRET   Webhook 網址上的驗證參數（setup() 自動產生）
 *   WEB_APP_URL               部署後的 /exec 網址（設定 Telegram Webhook 用）
 *   ORDER_RATE_MAX            全站每 10 分鐘最多幾張新訂單（預設 30）
 *   ORDER_EXPIRE_HOURS        未付款訂單幾小時後自動取消（預設 2）
 *   TELEGRAM_AGENT_REPLY      true 才把後台客服回覆轉發到 Telegram（預設關閉）
 *   OWNER_EMAIL / OWNER_PASSWORD  店主帳號：Live 模式唯一有完整管理權限的帳號（帳號不一定要是 Email 格式）
 */
// 預設模型取自 linyork/customer-service 在 2026/11/22 的實測（有支援工具呼叫、速度可接受）。
// NVIDIA 的模型目錄會變動，部署後請先執行 testLlm()，不行就在 Script Properties 改 NVIDIA_MODEL。
var GAS_DEFAULT_MODEL = 'nvidia/nemotron-3.5-lightning-30b-a3b';
var GAS_FALLBACK_MODEL = 'mistralai/mistral-large-4-1t-a52b';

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

/**
 * NVIDIA NIM（OpenAI 相容）呼叫，做法參考 linyork/customer-service 的 NvidiaService.gs：
 * - 只有 429 / 5xx / 連線例外才重試（其他 4xx 是請求本身的問題，重試沒用），指數退避 2s、4s
 * - 重試前先看剩餘執行時間（GAS 單次上限 6 分鐘），不夠就放棄，讓給備援模型或規則式降級
 * - 主模型失敗時改用 NVIDIA_FALLBACK_MODEL 再試一次
 * - 清掉模型偶爾混進正文的 <think>…</think>
 * opt.trace（陣列）會記下每次 HTTP 嘗試，寫進 AI 追蹤
 */
var GAS_EXEC_START = Date.now();     // GAS 每次執行都會重新載入全域程式碼，這就是本次執行的開始時間
var GAS_EXEC_LIMIT_MS = 6 * 60 * 1000;
function gasTimeLeftMs() { return GAS_EXEC_LIMIT_MS - (Date.now() - GAS_EXEC_START); }

function gasModels() {
  var p = gasProps();
  return { main: p.getProperty('NVIDIA_MODEL') || GAS_DEFAULT_MODEL, fallback: p.getProperty('NVIDIA_FALLBACK_MODEL') || GAS_FALLBACK_MODEL };
}

function gasCallModel(model, messages, opt) {
  var key = gasProps().getProperty('NVIDIA_API_KEY');
  var payload = { model: model, messages: messages, temperature: 0.4, max_tokens: 1024 };
  if (opt.tools && opt.tools.length) { payload.tools = opt.tools; payload.tool_choice = 'auto'; }
  var fetchOpt = {
    method: 'post', contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' },
    payload: JSON.stringify(payload), muteHttpExceptions: true
  };
  var record = function (o) { if (opt.trace) opt.trace.push(Object.assign({ model: model }, o)); };

  for (var attempt = 1; attempt <= 3; attempt++) {
    var started = Date.now(), code = 0, reason = '';
    try {
      var res = UrlFetchApp.fetch('https://integrate.api.nvidia.com/v1/chat/completions', fetchOpt);
      code = res.getResponseCode();
      if (code === 200) {
        var body = JSON.parse(res.getContentText('UTF-8'));
        var choice = body && body.choices && body.choices[0];
        if (!choice || !choice.message) { record({ ok: false, status: 200, ms: Date.now() - started, reason: '回應缺少 choices' }); return null; }
        record({ ok: true, status: 200, ms: Date.now() - started });
        if (typeof choice.message.content === 'string') {
          var c = choice.message.content.replace(/<think>[\s\S]*?<\/think>/gi, '');
          var close = c.toLowerCase().indexOf('</think>');
          if (close >= 0) c = c.slice(close + 8);
          choice.message.content = c.trim();
        }
        return { message: choice.message, model: model, usage: body.usage || null };
      }
      if (code !== 429 && code < 500) {
        record({ ok: false, status: code, ms: Date.now() - started, reason: 'HTTP ' + code + '（不重試）' });
        return null;
      }
      reason = 'HTTP ' + code;
    } catch (e) {
      reason = '連線例外：' + e;
    }
    record({ ok: false, status: code, ms: Date.now() - started, reason: reason });
    if (attempt === 3) break;
    var wait = 2000 * Math.pow(2, attempt - 1);
    if (gasTimeLeftMs() < wait + (Date.now() - started) + 30000) return null;   // 時間不夠再試一次
    Utilities.sleep(wait);
  }
  return null;
}

function gasLlm(messages, opt) {
  opt = opt || {};
  var m = gasModels();
  var r = gasCallModel(m.main, messages, opt);
  if (!r && m.fallback && m.fallback !== m.main && gasTimeLeftMs() >= 60000) r = gasCallModel(m.fallback, messages, opt);
  return r;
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

/** 店主帳號：帳號與密碼都設定才啟用（長度不限，由店主自行決定強度） */
function gasOwner(props) {
  var email = String(props.getProperty('OWNER_EMAIL') || '').trim().toLowerCase();
  var password = String(props.getProperty('OWNER_PASSWORD') || '');
  if (!email || !password) return null;
  return { email: email, password: password };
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
    timeLeftMs: gasTimeLeftMs,
    llmModels: function () { var m = gasModels(); return m.main + '（備援 ' + m.fallback + '）'; },
    logError: function (e, ctx) { console.error(e && e.stack || e, JSON.stringify(ctx || {}).slice(0, 500)); },
    config: {
      telegramAdminChat: props.getProperty('TELEGRAM_ADMIN_CHAT') || '',
      // Live 是公開網站、示範管理員帳密公開：管理員一律唯讀（個資遮罩、不能寫入）
      readOnlyAdmin: true,
      // 下單限流：全站每 10 分鐘上限、同一支手機的待付款訂單上限（未付款訂單另由 expirePendingOrders 過期）
      orderRateMax: Number(props.getProperty('ORDER_RATE_MAX')) || 30,
      maxPendingPerPhone: 3,
      // 客服回覆轉發到 Telegram：預設關閉
      telegramAgentReply: props.getProperty('TELEGRAM_AGENT_REPLY') === 'true',
      owner: gasOwner(props)
    }
  };
  if (props.getProperty('NVIDIA_API_KEY')) deps.llm = gasLlm;
  return deps;
}

var _gasService = null;
function getService() {
  if (!_gasService) _gasService = createShopService(gasDeps());
  return _gasService;
}
