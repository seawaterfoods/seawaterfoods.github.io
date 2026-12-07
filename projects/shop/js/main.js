/**
 * 進入點：初始化各模組、模式切換、API 紀錄、面試導覽列。
 */
(function () {
  'use strict';
  var $ = UI.$, esc = UI.esc;

  // ---------- 模式標籤（Demo / Live） ----------
  function renderMode() {
    var mode = Api.getMode();
    $('modePill').textContent = mode === 'demo' ? T('DEMO 模式') : 'LIVE・GAS';
    $('modePill').classList.toggle('live', mode === 'live');
  }

  function openModeDrawer() {
    var mode = Api.getMode();
    UI.drawer({
      owner: 'mode', title: '執行模式', help: 'demo-mode',
      body:
        '<p>' + T('目前：') + '<b>' + (mode === 'demo' ? T('Demo 模式') : T('Live 模式（Google Apps Script）')) + '</b></p>' +
        '<div class="msg info">' +
        T('<b>Demo</b>：後端程式直接在你的瀏覽器執行，資料存在 localStorage，完全離線也能操作。<br><b>Live</b>：請求送到 Google Apps Script，資料存在 Google Sheets，可收到 Email、使用 LLM 客服與 Telegram。') +
        '</div>' +
        (Api.hasLive()
          ? '<button class="primary" data-switch="' + (mode === 'demo' ? 'live' : 'demo') + '">' + T('切換到 {mode} 模式', { mode: mode === 'demo' ? 'Live' : 'Demo' }) + '</button>'
          : '<div class="msg err">' + T('尚未設定 GAS 網址（config.js 的 apiUrl），目前只能使用 Demo 模式。') + '</div>') +
        (mode === 'demo' ? '<button class="ghost" data-reset-local>' + T('清除本機 Demo 資料並重新載入') + '</button>' : '')
    });
  }

  // ---------- API 紀錄 ----------
  function openLog() {
    var logs = Api.logs();
    UI.drawer({
      owner: 'log', title: '🛠 API 紀錄', help: 'transport',
      body: '<p class="stock">' + T('最近 {n} 次請求（最新在上）。點開可看 request / response JSON。', { n: logs.length }) + '</p>' +
        '<div class="api-log">' + (logs.map(function (l) {
          var req = JSON.parse(JSON.stringify(l.req));
          if (req.password) req.password = '******';
          return '<details><summary><span class="' + (l.res.ok ? 'ok' : 'bad') + '">' + (l.res.ok ? '✔' : '✘ ' + esc(l.res.code)) + '</span>' +
            '<b>' + esc(l.req.action) + '</b><span class="stock">' + l.ms + 'ms・' + l.mode + '</span></summary>' +
            '<div>Request</div><pre>' + esc(JSON.stringify(req, null, 2)) + '</pre>' +
            '<div>Response</div><pre>' + esc(JSON.stringify(l.res, null, 2)) + '</pre></details>';
        }).join('') || '<div class="empty">' + T('尚無請求') + '</div>') + '</div>'
    });
  }

  // ---------- 面試導覽列 ----------
  function renderGuideBar() {
    if (UI.store('swf_guide_hidden') && !/guide=1/.test(location.search)) return;
    $('guideBar').classList.remove('hidden');
  }

  // ---------- 語言切換 ----------
  function renderLang() {
    var slot = document.createElement('span');
    slot.className = 'lang-switch';
    slot.innerHTML = '<button class="top-btn" id="langBtn" title="' + T('切換語言') + '" lang="' + (I18n.lang === 'en' ? 'zh-Hant' : 'en') + '">' +
      (I18n.lang === 'en' ? '中文' : 'EN') + '</button>' + UI.help('i18n', '多國語系實作');
    $('guideBtn').parentNode.insertBefore(slot, $('guideBtn'));
    $('langBtn').addEventListener('click', function () { I18n.set(I18n.lang === 'en' ? 'zh' : 'en'); });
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
    I18n.apply();
    renderLang();
    renderMode();
    bind();
    renderGuideBar();
    [Catalog, Cart, window.Auth, window.Checkout, window.Orders, window.Payment, window.Admin, window.Chat, window.Trace, window.Footer].forEach(function (m) {
      if (m && m.init) m.init();
    });
    Catalog.load();
    // ?help=<主題>：從作品集等外部頁面直接打開某篇說明（只接受已登記的主題）
    var helpId = new URLSearchParams(location.search).get('help');
    if (helpId && Help.topics.some(function (t) { return t.id === helpId; })) Help.open(helpId);
    else if (/guide=1/.test(location.search)) Help.guide();
  });
})();
