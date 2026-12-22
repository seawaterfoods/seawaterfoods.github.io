/**
 * 進入點：綁定共用按鈕、初始化各模組、讀取 demoInfo、處理 ?help= 與 ?guide=1。
 *
 * 各功能模組（遊客抽選、示範時鐘……）用 UI.on('draw') 之類的事件接上，
 * main.js 只負責把它們依序 init，不直接呼叫功能本身。
 */
(function () {
  'use strict';
  var $ = UI.$;

  // ---------- 位置選擇（實際取得位置在抽選功能裡處理） ----------
  function setPlace(mode) {
    UI.state.place = mode;
    document.querySelectorAll('#places .chip').forEach(function (c) {
      var on = c.getAttribute('data-place') === mode;
      c.classList.toggle('on', on);
      c.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    UI.emit('place:changed', mode);
  }

  function draw() {
    if (!UI.emit('draw', { place: UI.state.place })) UI.toast('抽選功能還在路上');
  }

  // ---------- 重置示範資料：按兩次才執行，避免誤觸 ----------
  function resetDemo(btn) {
    if (!btn.classList.contains('confirm')) {
      btn.classList.add('confirm');
      btn.textContent = '再按一次確認重置';
      clearTimeout(resetDemo._t);
      resetDemo._t = setTimeout(function () { btn.classList.remove('confirm'); btn.textContent = '重置示範資料'; }, 4000);
      return;
    }
    clearTimeout(resetDemo._t);
    btn.classList.remove('confirm');
    btn.textContent = '重置示範資料';
    DemoBackend.reset();
    UI.toast('示範資料已重置：餐廳、菜單與超商品類回到初始狀態');
    UI.emit('data:reset');
  }

  function bind() {
    $('logBtn').addEventListener('click', Log.open);
    $('guideBtn').addEventListener('click', Help.guide);
    $('overlay').addEventListener('click', UI.closeAll);
    $('drawerClose').addEventListener('click', UI.closeAll);
    $('drawBtn').addEventListener('click', draw);
    $('tube').addEventListener('click', draw);
    $('places').addEventListener('click', function (e) {
      var c = e.target.closest('[data-place]');
      if (c) setPlace(c.getAttribute('data-place'));
    });
    $('resetBtn').addEventListener('click', function () { resetDemo(this); });
  }

  document.addEventListener('DOMContentLoaded', function () {
    bind();
    // 一個模組初始化失敗不能拖垮其他模組
    [window.Log].forEach(function (m) {
      if (!m || !m.init) return;
      try { m.init(); } catch (e) { console.error('[init]', e); }
    });

    Api.call('demoInfo').then(function (info) {
      UI.state.info = info;
      $('placeName').textContent = info.location.name;
      UI.emit('info', info);
    }).catch(function (e) { UI.toast('讀取示範資料失敗：' + e.message, 4000); });

    // ?help=<主題>：從作品集或日誌直接打開某篇說明（只接受已登記的主題）
    var params = new URLSearchParams(location.search);
    var helpId = params.get('help');
    if (helpId && Help.topics.some(function (t) { return t.id === helpId; })) Help.open(helpId);
    else if (params.get('guide') === '1') Help.guide();
  });
})();
