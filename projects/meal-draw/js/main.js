/**
 * 進入點：綁定共用按鈕、初始化各模組、讀取 demoInfo、處理 ?help= 與 ?guide=1。
 *
 * 各功能模組（ui-log、ui-draw、ui-clock）自己綁定按鈕，
 * main.js 只負責把它們依序 init，不直接呼叫功能本身。
 */
(function () {
  'use strict';
  var $ = UI.$;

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
    // 儲存空間被封鎖時清不掉舊資料，維持原狀並提示
    try { DemoBackend.reset(); } catch (e) {
      console.error('[reset]', e);
      UI.toast('瀏覽器儲存空間無法寫入，示範資料沒有重置', 4000);
      return;
    }
    UI.toast('示範資料已重置：餐廳、菜單與超商品類回到初始狀態');
  }

  function bind() {
    $('logBtn').addEventListener('click', Log.open);
    $('guideBtn').addEventListener('click', Help.guide);
    $('overlay').addEventListener('click', UI.closeAll);
    $('drawerClose').addEventListener('click', UI.closeAll);
    $('resetBtn').addEventListener('click', function () { resetDemo(this); });
  }

  document.addEventListener('DOMContentLoaded', function () {
    bind();
    // 一個模組初始化失敗不能拖垮其他模組
    [window.Log, window.Draw, window.Clock].forEach(function (m) {
      if (!m || !m.init) return;
      try { m.init(); } catch (e) { console.error('[init]', e); }
    });

    Api.call('demoInfo').then(function (info) {
      UI.state.info = info;
      $('placeName').textContent = info.location.name;
    }).catch(function (e) { UI.toast('讀取示範資料失敗：' + e.message, 4000); });

    // ?help=<主題>：從作品集或日誌直接打開某篇說明（只接受已登記的主題）
    var params = new URLSearchParams(location.search);
    var helpId = params.get('help');
    if (helpId && Help.topics.some(function (t) { return t.id === helpId; })) Help.open(helpId);
    else if (params.get('guide') === '1') Help.guide();
  });
})();
