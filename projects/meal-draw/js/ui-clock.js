/**
 * 🕒 示範時鐘：把後端看到的「現在」撥到別的時間，示範營業時間、跨午夜的店、凌晨只剩超商。
 *
 * 只寫一個數字：localStorage 的 meal_clock_offset（毫秒），DemoBackend 的 deps.now 是「現在 + 偏移」。
 * 時間會繼續往前走；頻率限制的一分鐘視窗也用同一個時間。日期與時間都以台北時間輸入。
 */
var Clock = (function () {
  'use strict';
  var $ = UI.$, esc = UI.esc;
  var WEEK = ['日', '一', '二', '三', '四', '五', '六'];
  var PRESETS = [
    ['12:00', '中午 12:00'],
    ['19:00', '晚上 7:00'],
    ['01:00', '凌晨 1:00（跨午夜的店還開著）'],
    ['03:00', '凌晨 3:00（只剩 24 小時超商）']
  ];

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  /** 台北時間 → {ymd, hm, week} */
  function parts(date) {
    var t = MealPlaces.taipei(date);
    return { ymd: t.ymd, hm: pad(Math.floor(t.sec / 3600)) + ':' + pad(Math.floor(t.sec / 60) % 60), week: WEEK[t.dow] };
  }
  function text(date) { var p = parts(date); return p.ymd + ' ' + p.hm + '（星期' + p.week + '）'; }

  function refresh() {
    var b = $('clockBtn');
    var off = DemoBackend.clockOffset();
    b.classList.toggle('on', !!off);
    if (off) {
      var p = parts(DemoBackend.now());
      b.textContent = '🕒 ' + p.ymd.slice(5).replace('-', '/') + ' ' + p.hm;
      b.title = '示範時鐘已調整：' + text(DemoBackend.now()) + '，點開可以改回現在';
    } else {
      b.textContent = '🕒 示範時鐘';
      b.title = '把後端的時間撥到別的時候，試營業時間';
    }
  }

  function open() {
    var now = DemoBackend.now(), p = parts(now), off = DemoBackend.clockOffset();
    UI.drawer({
      owner: 'clock', title: '🕒 示範時鐘', help: 'demo-clock',
      body:
        '<p class="muted" style="margin-top:0;font-size:14px">把後端看到的「現在」撥到別的時間，用來試營業時間與跨午夜的店。' +
        '只影響這個瀏覽器，撥過去之後時間照樣往前走。</p>' +
        '<div class="msg info">後端的現在：<b>' + esc(text(now)) + '</b>' +
        (off ? '<br>你電腦的現在：' + esc(text(new Date())) : '<br>目前沒有偏移，就是現在') + '</div>' +
        '<div class="form">' +
        '<fieldset><legend>快速切換（用下面的日期）</legend><div class="row" style="flex-wrap:wrap">' +
        PRESETS.map(function (x) {
          return '<button type="button" class="small-btn" data-preset="' + x[0] + '">' + esc(x[1]) + '</button>';
        }).join('') + '</div></fieldset>' +
        '<label class="field">日期<input type="date" id="clockDate" value="' + esc(p.ymd) + '"></label>' +
        '<label class="field">時間（台北）<input type="time" id="clockTime" value="' + esc(p.hm) + '"></label>' +
        '</div>',
      foot:
        '<button type="button" class="btn" id="clockNow"' + (off ? '' : ' disabled') + '>回到現在</button>' +
        '<button type="button" class="btn primary" id="clockSet">套用</button>'
    });
  }

  /** focus：重畫抽屜後要拿回焦點的按鈕（選擇器），不然焦點會掉到 body */
  function apply(offset, focus) {
    // 偏移存在 localStorage；被封鎖時寫不進去，時鐘維持原狀
    try { DemoBackend.setClockOffset(offset); } catch (e) {
      console.error('[clock]', e);
      UI.toast('瀏覽器儲存空間無法寫入，示範時鐘沒有改變', 3200);
      return;
    }
    refresh();
    UI.emit('clock:changed');
    UI.toast(offset ? '示範時鐘：' + text(DemoBackend.now()) : '示範時鐘回到現在', 2600);
    open();
    var b = focus && $('drawer').querySelector(focus);
    if (b && !b.disabled) b.focus({ preventScroll: true });
  }

  function setTo(ymd, hm, focus) {
    hm = String(hm || '').slice(0, 5);
    var ms = Date.parse(ymd + 'T' + hm + ':00+08:00');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd) || !/^\d{2}:\d{2}$/.test(hm) || isNaN(ms)) {
      UI.toast('日期或時間格式不對', 2600);
      return;
    }
    var max = DemoBackend.MAX_CLOCK_OFFSET;
    if (Math.abs(ms - Date.now()) > max) {
      // 日期欄改回示範時鐘目前的日期，免得畫面上留著沒套用的日期
      $('clockDate').value = parts(DemoBackend.now()).ymd;
      UI.toast('示範時鐘最多撥到前後 400 天（' + parts(new Date(Date.now() - max)).ymd + ' 到 ' +
        parts(new Date(Date.now() + max)).ymd + '），日期已改回目前的示範日期', 4000);
      return;
    }
    apply(ms - Date.now(), focus);
  }

  function init() {
    $('clockBtn').addEventListener('click', open);
    $('drawer').addEventListener('click', function (e) {
      if (!UI.drawerIs('clock')) return;
      var preset = e.target.closest('[data-preset]');
      if (preset) {
        var hm = preset.getAttribute('data-preset');
        setTo($('clockDate').value, hm, '[data-preset="' + hm + '"]');
        return;
      }
      if (e.target.closest('#clockSet')) { setTo($('clockDate').value, $('clockTime').value, '#clockSet'); return; }
      // 回到現在之後這顆按鈕會停用，焦點改放「套用」
      if (e.target.closest('#clockNow')) apply(0, '#clockSet');
    });
    refresh();
    // 每 30 秒更新頂部按鈕，並通知其他畫面（例如「今天抽過的籤」跨過午夜要換一天）
    setInterval(function () { refresh(); UI.emit('clock:tick'); }, 30000);
  }

  return { init: init, open: open };
})();
