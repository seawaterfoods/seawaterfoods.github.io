/**
 * 🛠 API 紀錄：最近的請求與回應 JSON（token 與密碼已在 Api 遮掉）。
 * 抽屜開著時有新請求會即時更新。
 */
var Log = (function () {
  'use strict';
  var esc = UI.esc;

  function time(d) {
    return d.toLocaleTimeString('zh-TW', { hour12: false });
  }

  function open() {
    var logs = Api.logs();
    UI.drawer({
      owner: 'log', title: '🛠 API 紀錄', help: 'demo-mode',
      body:
        '<p class="muted" style="margin-top:0;font-size:14px">最近 ' + logs.length + ' 次請求，新的在上面。點開看 request 與 response。' +
        '請求沒有離開瀏覽器，是直接交給頁面裡的 service.handle()。</p>' +
        '<div class="log">' + (logs.map(function (l) {
          return '<details><summary>' +
            '<span class="' + (l.res.ok ? 'good' : 'bad') + '">' + (l.res.ok ? '✔' : '✘ ' + esc(l.res.status) + ' ' + esc(l.res.code)) + '</span> ' +
            '<b>' + esc(l.req.action) + '</b> <span class="muted">' + time(l.at) + '・' + l.ms + 'ms</span></summary>' +
            '<div>Request</div><pre>' + esc(JSON.stringify(l.req, null, 2)) + '</pre>' +
            '<div>Response</div><pre>' + esc(JSON.stringify(l.res, null, 2)) + '</pre></details>';
        }).join('') || '<div class="empty">還沒有請求</div>') + '</div>'
    });
  }

  function init() {
    Api.on('log', function () { if (UI.drawerIs('log')) open(); });
  }

  return { init: init, open: open };
})();
