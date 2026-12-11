/**
 * API 傳輸層：前端所有請求都經過 Api.call(action, data)。
 *
 * - Demo 模式：直接呼叫瀏覽器內的 service.handle()（中間做一次 JSON 序列化，模擬網路）
 * - Live 模式：POST 到 GAS Web App 網址
 *
 * 為什麼用 Content-Type: text/plain？
 *   GAS 的 doPost 無法處理 CORS 預檢（OPTIONS）。text/plain 屬於「簡單請求」，
 *   瀏覽器不會送預檢，GAS 回應又帶有 Access-Control-Allow-Origin: *，所以可以跨網域呼叫。
 *   代價是無法自訂 Authorization header，因此 JWT 放在 body 的 token 欄位。
 */
var Api = (function () {
  'use strict';

  var cfg = window.SHOP_CONFIG || {};
  var MODE_KEY = 'swf_mode';
  var TOKEN_KEY = 'swf_token';
  var demo = null;
  var logs = [];
  var listeners = {};

  function getMode() {
    if (!cfg.apiUrl) return 'demo';
    return localStorage.getItem(MODE_KEY) || 'live';
  }
  function setMode(mode) {
    localStorage.setItem(MODE_KEY, mode);
    localStorage.removeItem(TOKEN_KEY); // 兩邊金鑰不同，token 不能共用
    location.reload();
  }

  function on(evt, fn) { (listeners[evt] = listeners[evt] || []).push(fn); }
  function emit(evt, data) { (listeners[evt] || []).forEach(function (fn) { fn(data); }); }

  function newRequestId() {
    // 冪等鍵：用安全亂數（Math.random 可預測），別人猜不到
    var a = new Uint8Array(12);
    crypto.getRandomValues(a);
    return Date.now().toString(36) + '-' + Array.prototype.map.call(a, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
  }

  function demoService() {
    if (!demo) demo = DemoBackend.create();
    return demo;
  }

  /** opt.quiet：背景輪詢用，成功時不寫入 API 紀錄，避免洗版 */
  function call(action, data, opt) {
    opt = opt || {};
    var body = { action: action, requestId: newRequestId() };
    Object.keys(data || {}).forEach(function (k) { body[k] = data[k]; });
    var token = localStorage.getItem(TOKEN_KEY);
    if (token && body.token === undefined) body.token = token;

    var mode = getMode();
    var started = Date.now();
    var promise;
    if (mode === 'demo') {
      promise = new Promise(function (resolve) {
        // 模擬網路延遲，並透過 JSON 序列化確保前後端不共用物件參照
        setTimeout(function () {
          resolve(JSON.parse(JSON.stringify(demoService().handle(JSON.parse(JSON.stringify(body))))));
        }, 120 + Math.random() * 180);
      });
    } else {
      promise = fetch(cfg.apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(body),
        redirect: 'follow'
      }).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      }).catch(function (e) {
        return { ok: false, code: 'NETWORK', error: '無法連線到後端（' + e.message + '），可切換到 Demo 模式試用' };
      });
    }

    return promise.then(function (res) {
      var boring = opt.quiet && res.ok;
      if (!boring) record(mode, body, res, Date.now() - started);
      if (!res.ok) {
        if (res.code === 'UNAUTHORIZED' && body.token) emit('unauthorized', res);
        var err = new Error(res.error || '發生錯誤');
        err.code = res.code;
        err.response = res;
        throw err;
      }
      return res;
    });
  }

  function record(mode, req, res, ms) {
    logs.unshift({ at: new Date(), mode: mode, req: req, res: res, ms: ms });
    if (logs.length > 60) logs.pop();
    emit('log', logs[0]);
  }

  return {
    call: call,
    on: on,
    getMode: getMode,
    setMode: setMode,
    hasLive: function () { return !!cfg.apiUrl; },
    logs: function () { return logs; },
    tokenKey: TOKEN_KEY,
    demoService: demoService
  };
})();
