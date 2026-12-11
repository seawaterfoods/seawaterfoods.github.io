/**
 * 安裝與維運函式：在 Apps Script 編輯器上方選擇函式後按「執行」。
 *
 * setup()               第一次部署前執行：建立試算表、產生金鑰、寫入示範資料、安裝每日重置
 * dailyReset()          每日 04:00 由觸發器呼叫
 * expirePendingOrders() 每小時由觸發器呼叫：取消逾時未付款的訂單、回補庫存
 * installTriggers()     重新安裝上面兩個觸發器（更新程式後執行一次）
 * setTelegramWebhook()  設定好 TELEGRAM_BOT_TOKEN 與 WEB_APP_URL 後執行
 * testLlm()             測試 NVIDIA API Key 是否可用
 * showStatus()          列出目前設定（金鑰只顯示是否存在）
 */
function setup() {
  var props = gasProps();
  var ssId = props.getProperty('SHEET_ID');
  var ss;
  if (ssId) {
    ss = SpreadsheetApp.openById(ssId);
  } else {
    // 試算表建立在「執行 setup 的帳號」自己的雲端硬碟
    ss = SpreadsheetApp.create('海味鮮市 示範資料庫');
    props.setProperty('SHEET_ID', ss.getId());
  }
  if (!props.getProperty('JWT_SECRET')) props.setProperty('JWT_SECRET', gasRandomHex(64));
  if (!props.getProperty('TELEGRAM_WEBHOOK_SECRET')) props.setProperty('TELEGRAM_WEBHOOK_SECRET', gasRandomHex(32));

  _gasService = null;
  getService().seed();
  removeDefaultSheet(ss);
  installTriggers();

  Logger.log('完成。試算表：' + ss.getUrl());
  Logger.log('下一步：部署 → 新增部署作業 → 網頁應用程式（執行身分：我；存取權：所有人），把 /exec 網址填到 config.js 的 apiUrl。');
}

function removeDefaultSheet(ss) {
  ['工作表1', 'Sheet1'].forEach(function (n) {
    var sh = ss.getSheetByName(n);
    if (sh && ss.getSheets().length > 1 && sh.getLastRow() === 0) ss.deleteSheet(sh);
  });
}

function installTriggers() {
  ScriptApp.getProjectTriggers()
    .filter(function (t) { return ['dailyReset', 'expirePendingOrders'].indexOf(t.getHandlerFunction()) >= 0; })
    .forEach(function (t) { ScriptApp.deleteTrigger(t); });         // 避免重複安裝
  ScriptApp.newTrigger('dailyReset').timeBased().atHour(4).everyDays(1).inTimezone('Asia/Taipei').create();
  ScriptApp.newTrigger('expirePendingOrders').timeBased().everyHours(1).create();
}

/** 舊名稱，保留相容 */
function installDailyReset() { installTriggers(); }

function expirePendingOrders() {
  var hours = Number(gasProps().getProperty('ORDER_EXPIRE_HOURS')) || 2;
  var ids = getService().expirePendingOrders(hours);
  Logger.log('自動取消 ' + ids.length + ' 張逾時未付款訂單' + (ids.length ? '：' + ids.join(', ') : ''));
}

function dailyReset() {
  var s = getService();
  gasLock(gasDeps().repo)(function () { s.seed(); });
  Logger.log('示範資料已重置');
}

function setTelegramWebhook() {
  var props = gasProps();
  var token = props.getProperty('TELEGRAM_BOT_TOKEN');
  var url = props.getProperty('WEB_APP_URL');
  if (!token || !url) throw new Error('請先在 Script Properties 設定 TELEGRAM_BOT_TOKEN 與 WEB_APP_URL');
  var hook = url + '?tg=' + props.getProperty('TELEGRAM_WEBHOOK_SECRET');
  var res = UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/setWebhook', {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({ url: hook, allowed_updates: ['message'], drop_pending_updates: true }),
    muteHttpExceptions: true
  });
  Logger.log(res.getContentText());
  // 註冊指令選單（輸入 / 時出現）
  UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/setMyCommands', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    payload: JSON.stringify({ commands: [
      { command: 'start', description: '開始使用' },
      { command: 'orders', description: '查看我在這裡下的訂單' },
      { command: 'human', description: '轉接真人客服' },
      { command: 'ai', description: '切回 AI 客服' }
    ] })
  });
}

/** 實打一次 LLM（含工具定義），確認金鑰與模型可用、模型會不會呼叫工具 */
function testLlm() {
  var trace = [];
  var r = gasLlm([
    { role: 'system', content: '你是海鮮電商的客服，商品資訊要用工具查。' },
    { role: 'user', content: '干貝還有貨嗎？' }
  ], { tools: [{ type: 'function', function: { name: 'search_products', description: '搜尋商品',
    parameters: { type: 'object', properties: { keyword: { type: 'string' } } } } }], trace: trace });
  Logger.log('模型：' + JSON.stringify(gasModels()));
  Logger.log('嘗試：' + JSON.stringify(trace));
  Logger.log(r ? '回應：' + JSON.stringify(r.message).slice(0, 500) : '失敗：請檢查 NVIDIA_API_KEY 與 NVIDIA_MODEL');
}

function showStatus() {
  var p = gasProps().getProperties();
  ['SHEET_ID', 'NVIDIA_MODEL', 'NVIDIA_FALLBACK_MODEL', 'MAIL_ENABLED', 'TELEGRAM_ADMIN_CHAT', 'WEB_APP_URL'].forEach(function (k) {
    Logger.log(k + ' = ' + (p[k] || '（未設定）'));
  });
  ['JWT_SECRET', 'NVIDIA_API_KEY', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_WEBHOOK_SECRET'].forEach(function (k) {
    Logger.log(k + ' = ' + (p[k] ? '已設定' : '（未設定）'));
  });
  Logger.log('觸發器：' + ScriptApp.getProjectTriggers().map(function (t) { return t.getHandlerFunction(); }).join(', '));
}
