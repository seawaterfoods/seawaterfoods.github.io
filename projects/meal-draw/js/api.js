/**
 * API 傳輸層：前端所有請求都經過 Api.call(action, data)。
 *
 * 這個版本只有 Demo 模式：直接呼叫瀏覽器裡的 service.handle()。
 * 中間刻意做兩件事，讓行為和走網路一致：
 *   1. 請求與回應都先 JSON 序列化再解析，前後端不共用物件參照。
 *   2. 加 100～250ms 延遲，畫面上的「處理中」與連點保護才測得到。
 *
 * 每一次請求都記進 API 紀錄（右上角 🛠 API）。部落格版只有遊客模式，請求裡沒有身分資訊。
 *
 * Java 對照：前端 fetch('/api/guest/draws', {method: 'POST', body: JSON.stringify(...)})。
 */
var Api = (function () {
  'use strict';

  var logs = [];
  var listeners = {};

  function on(evt, fn) { (listeners[evt] = listeners[evt] || []).push(fn); }
  function emit(evt, data) { (listeners[evt] || []).forEach(function (fn) { fn(data); }); }

  function call(action, data) {
    var body = { action: action };
    Object.keys(data || {}).forEach(function (k) { body[k] = data[k]; });

    var started = Date.now();
    return new Promise(function (resolve) {
      setTimeout(function () {
        // 第一次呼叫時 DemoBackend.service() 才建立示範資料。儲存空間寫不進去時 Demo 後端改用記憶體，不會丟例外；
        // 這裡接的是其他沒預期到的失敗。計時器裡丟出的例外不會讓 Promise 失敗，要自己接住轉成錯誤回應，畫面才會顯示錯誤、解鎖按鈕。
        try {
          var res = DemoBackend.service().handle(JSON.parse(JSON.stringify(body)));
          resolve(JSON.parse(JSON.stringify(res)));
        } catch (e) {
          console.error('[api]', e);
          resolve({ ok: false, code: 'INTERNAL_ERROR', status: 500, error: '示範後端無法建立示範資料，請重新整理頁面再試' });
        }
      }, 100 + Math.random() * 150);
    }).then(function (res) {
      record(body, res, Date.now() - started);
      if (!res.ok) {
        var err = new Error(res.error || '發生錯誤');
        err.code = res.code;
        err.status = res.status;
        err.response = res;
        throw err;
      }
      return res;
    });
  }

  /** 存副本：呼叫端之後改動回應物件，不會影響紀錄 */
  function copy(o) { return JSON.parse(JSON.stringify(o || {})); }

  function record(req, res, ms) {
    logs.unshift({ at: new Date(), req: copy(req), res: copy(res), ms: ms });
    if (logs.length > 60) logs.pop();
    emit('log', logs[0]);
  }

  return {
    call: call,
    on: on,
    logs: function () { return logs; }
  };
})();
