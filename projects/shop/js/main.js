/**
 * 進入點：初始化各模組、模式切換、API 紀錄、面試導覽列。
 */
(function () {
  'use strict';
  var $ = UI.$, esc = UI.esc;

  // ---------- 模式標籤（Demo / Live） ----------
  function renderMode() {
    var mode = Api.getMode();
    $('modePill').textContent = mode === 'demo' ? 'DEMO 模式' : 'LIVE・GAS';
    $('modePill').classList.toggle('live', mode === 'live');
  }

  function openModeDrawer() {
    var mode = Api.getMode();
    UI.drawer({
      owner: 'mode', title: '執行模式', help: 'demo-mode',
      body:
        '<p>目前：<b>' + (mode === 'demo' ? 'Demo 模式' : 'Live 模式（Google Apps Script）') + '</b></p>' +
        '<div class="msg info">' +
        '<b>Demo</b>：後端程式直接在你的瀏覽器執行，資料存在 localStorage，完全離線也能操作。<br>' +
        '<b>Live</b>：請求送到 Google Apps Script，資料存在 Google Sheets，可收到 Email、使用 LLM 客服與 Telegram。' +
        '</div>' +
        (Api.hasLive()
          ? '<button class="primary" data-switch="' + (mode === 'demo' ? 'live' : 'demo') + '">切換到 ' + (mode === 'demo' ? 'Live' : 'Demo') + ' 模式</button>'
          : '<div class="msg err">尚未設定 GAS 網址（config.js 的 apiUrl），目前只能使用 Demo 模式。</div>') +
        (mode === 'demo' ? '<button class="ghost" data-reset-local>清除本機 Demo 資料並重新載入</button>' : '')
    });
  }

  // ---------- API 紀錄 ----------
  function openLog() {
    var logs = Api.logs();
    UI.drawer({
      owner: 'log', title: '🛠 API 紀錄', help: 'transport',
      body: '<p class="stock">最近 ' + logs.length + ' 次請求（最新在上）。點開可看 request / response JSON。</p>' +
        '<div class="api-log">' + (logs.map(function (l) {
          var req = JSON.parse(JSON.stringify(l.req));
          if (req.password) req.password = '******';
          return '<details><summary><span class="' + (l.res.ok ? 'ok' : 'bad') + '">' + (l.res.ok ? '✔' : '✘ ' + esc(l.res.code)) + '</span>' +
            '<b>' + esc(l.req.action) + '</b><span class="stock">' + l.ms + 'ms・' + l.mode + '</span></summary>' +
            '<div>Request</div><pre>' + esc(JSON.stringify(req, null, 2)) + '</pre>' +
            '<div>Response</div><pre>' + esc(JSON.stringify(l.res, null, 2)) + '</pre></details>';
        }).join('') || '<div class="empty">尚無請求</div>') + '</div>'
    });
  }

  // ---------- 面試導覽列 ----------
  function renderGuideBar() {
    if (UI.store('swf_guide_hidden') && !/guide=1/.test(location.search)) return;
    $('guideBar').classList.remove('hidden');
  }

  function bind() {
    $('modePill').addEventListener('click', openModeDrawer);
    $('logBtn').addEventListener('click', openLog);
    $('cartBtn').addEventListener('click', Cart.open);
    $('guideBtn').addEventListener('click', Help.guide);
    $('overlay').addEventListener('click', UI.closeAll);
    $('drawerClose').addEventListener('click', UI.closeAll);
    $('guideBar').addEventListener('click', function (e) {
      if (e.target.closest('[data-guide-open]')) Help.guide();
      if (e.target.closest('[data-guide-hide]')) { $('guideBar').classList.add('hidden'); UI.store('swf_guide_hidden', true); }
    });
    $('drawer').addEventListener('click', function (e) {
      var sw = e.target.closest('[data-switch]');
      if (sw) Api.setMode(sw.getAttribute('data-switch'));
      if (e.target.closest('[data-reset-local]')) {
        ['swf_demo_db', 'swf_demo_secret', 'swf_token', 'swf_cart'].forEach(function (k) { localStorage.removeItem(k); });
        location.reload();
      }
    });
    Api.on('log', function () { if (UI.drawerIs('log')) openLog(); });
  }

  document.addEventListener('DOMContentLoaded', function () {
    renderMode();
    bind();
    renderGuideBar();
    [Catalog, Cart, window.Auth, window.Checkout, window.Orders, window.Payment, window.Admin, window.Chat, window.Trace, window.Footer].forEach(function (m) {
      if (m && m.init) m.init();
    });
    Catalog.load();
    if (/guide=1/.test(location.search)) Help.guide();
  });
})();
