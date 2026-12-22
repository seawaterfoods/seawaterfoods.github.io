/**
 * API 傳輸層：前端所有請求都經過 Api.call(action, data)。
 *
 * 這個版本只有 Demo 模式：直接呼叫瀏覽器裡的 service.handle()。
 * 中間刻意做兩件事，讓行為和走網路一致：
 *   1. 請求與回應都先 JSON 序列化再解析，前後端不共用物件參照。
 *   2. 加 100～250ms 延遲，畫面上的「處理中」與連點保護才測得到。
 *
 * 每一次請求都記進 API 紀錄（右上角 🛠 API），token 與密碼會遮掉。
 *
 * Java 對照：前端 fetch('/api/draws', {headers: {Authorization: 'Bearer ' + token}})；
 *           這裡 token 放在 body 的 token 欄位，由 service 的 authenticator 驗證。
 */
var Api = (function () {
  'use strict';

  var TOKEN_KEY = 'meal_token';
  var logs = [];
  var listeners = {};

  function on(evt, fn) { (listeners[evt] = listeners[evt] || []).push(fn); }
  function emit(evt, data) { (listeners[evt] || []).forEach(function (fn) { fn(data); }); }

  function token() { return localStorage.getItem(TOKEN_KEY); }

  function call(action, data) {
    var body = { action: action };
    Object.keys(data || {}).forEach(function (k) { body[k] = data[k]; });
    var t = token();
    if (t && body.token === undefined) body.token = t;

    var started = Date.now();
    return new Promise(function (resolve) {
      setTimeout(function () {
        var res = DemoBackend.service().handle(JSON.parse(JSON.stringify(body)));
        resolve(JSON.parse(JSON.stringify(res)));
      }, 100 + Math.random() * 150);
    }).then(function (res) {
      record(body, res, Date.now() - started);
      if (!res.ok) {
        if (res.code === 'UNAUTHENTICATED' && body.token) emit('unauthorized', res);
        var err = new Error(res.error || '發生錯誤');
        err.code = res.code;
        err.status = res.status;
        err.response = res;
        throw err;
      }
      return res;
    });
  }

  /** 紀錄裡不留可用的 token 與密碼 */
  function redact(obj) {
    var out = JSON.parse(JSON.stringify(obj || {}));
    if (typeof out.token === 'string') out.token = out.token.slice(0, 10) + '…（已遮蔽）';
    if (out.password !== undefined) out.password = '******';
    return out;
  }

  function record(req, res, ms) {
    logs.unshift({ at: new Date(), req: redact(req), res: redact(res), ms: ms });
    if (logs.length > 60) logs.pop();
    emit('log', logs[0]);
  }

  return {
    call: call,
    on: on,
    logs: function () { return logs; },
    token: token,
    tokenKey: TOKEN_KEY
  };
})();
