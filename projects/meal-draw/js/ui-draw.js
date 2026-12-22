/**
 * 遊客抽選的畫面：位置選擇、籤筒動畫、籤紙、今天抽過的籤。
 *
 * - 位置：📍 示範廣場（座標來自 demoInfo）、🧭 用我的位置（navigator.geolocation）、🚫 不給位置。
 *   定位失敗就提示並改成不給位置。真實位置附近沒有虛構店家，會拿到保底，籤紙上的 tip 會說明。
 * - 籤筒：搖動約 1 秒，同時呼叫 guestDraw；兩邊都好了才攤開籤紙。籤筒是 <button>，Enter、空白鍵都能抽。
 * - 籤紙三種版面：餐廳（一道菜）、超商（主食＋配菜＋飲料）、保底（超商組合或一個類別，二選一）。
 * - 今天抽過的籤：只存在這個分頁的 sessionStorage，不經過後端。
 */
var Draw = (function () {
  'use strict';
  var $ = UI.$, esc = UI.esc;

  var TODAY_KEY = 'meal_today_draws';
  var SHAKE_MS = 1100;
  var drawing = false;
  var myCoords = null;     // 這次開頁面取得的真實位置，只放記憶體
  var count = 0;

  function reducedMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  // ---------- 位置 ----------
  function setPlace(mode) {
    UI.state.place = mode;
    document.querySelectorAll('#places .chip').forEach(function (c) {
      var on = c.getAttribute('data-place') === mode;
      c.classList.toggle('on', on);
      c.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    UI.emit('place:changed', mode);
  }

  function geoMessage(e) {
    if (e && e.code === 1) return '你沒有允許定位';
    if (e && e.code === 3) return '定位逾時';
    return '取得不到你的位置';
  }

  /** 真實位置取到小數點後 4 位（約 10 公尺），只用在這次請求，不存起來 */
  var locating = null;      // 定位進行中的 Promise：點選後馬上按抽，不會再問一次
  function locate() {
    if (myCoords) return Promise.resolve(myCoords);
    if (locating) return locating;
    if (!navigator.geolocation) return Promise.reject(new Error('這個瀏覽器不支援定位'));
    locating = new Promise(function (resolve, reject) {
      navigator.geolocation.getCurrentPosition(function (p) {
        var round = function (n) { return Math.round(n * 10000) / 10000; };
        myCoords = { lat: round(p.coords.latitude), lng: round(p.coords.longitude) };
        resolve(myCoords);
      }, function (e) { reject(new Error(geoMessage(e))); }, { timeout: 10000, maximumAge: 300000 });
    });
    locating.then(function () { locating = null; }, function () { locating = null; });
    return locating;
  }

  function useMine() {
    var chip = document.querySelector('#places [data-place="mine"]');
    chip.classList.add('busy');
    return locate().then(function (c) {
      UI.toast('已取得你的位置。附近沒有虛構店家的話，會拿到保底結果', 3500);
      return c;
    }, function (e) {
      UI.toast(e.message + '，改成不給位置', 3500);
      setPlace('none');
      return null;
    }).then(function (c) { chip.classList.remove('busy'); return c; });
  }

  /** 依目前的位置選擇，回傳 {lat, lng} 或 null（不給位置） */
  function currentLocation() {
    var mode = UI.state.place;
    if (mode === 'none') return Promise.resolve(null);
    if (mode === 'mine') return useMine();
    var info = UI.state.info;
    if (!info) return Promise.reject(new Error('示範資料還在載入，請稍候再抽'));
    return Promise.resolve({ lat: info.location.lat, lng: info.location.lng });
  }

  // ---------- 籤筒 ----------
  function shake() {
    var tube = $('tube');
    var sticks = tube.querySelectorAll('.stick');
    tube.classList.remove('shake');
    sticks.forEach(function (s) { s.classList.remove('out'); });
    void tube.offsetWidth;   // 重新觸發動畫
    tube.classList.add('shake');
    sticks[Math.floor(Math.random() * sticks.length)].classList.add('out');
  }

  function draw() {
    if (drawing) return;
    drawing = true;
    var btn = $('drawBtn'), tube = $('tube');
    btn.disabled = true;
    tube.setAttribute('aria-busy', 'true');
    var reduce = reducedMotion();
    shake();
    var request = currentLocation().then(function (loc) { return Api.call('guestDraw', loc || {}); });
    Promise.all([request, wait(reduce ? 200 : SHAKE_MS)]).then(function (r) {
      show(r[0], reduce);
    }, showError).then(function () {
      drawing = false;
      btn.disabled = false;
      tube.removeAttribute('aria-busy');
      tube.classList.remove('shake');
    });
  }

  // ---------- 籤紙 ----------
  function slotLabels() {
    var info = UI.state.info;
    if (!info) return ['主食', '配菜', '飲料'];
    return info.enums.slots.map(function (s) { return info.enums.labels.slot[s]; });
  }
  function range(r) {
    var p = String(r).split('~');
    return '$' + esc(p[0]) + '～$' + esc(p[1]);
  }
  function combo(items) {
    var labels = slotLabels();
    return '<div class="combo">' + items.map(function (name, i) {
      return '<span><small>' + esc(labels[i] || '') + '</small>' + esc(name) + '</span>';
    }).join('') + '</div>';
  }
  function facts(list) {
    list = list.filter(Boolean);
    return list.length ? '<ul class="facts">' + list.map(function (f) { return '<li>' + f + '</li>'; }).join('') + '</ul>' : '';
  }
  function serviceModes(r) {
    if (r.dineIn == null || r.takeout == null) return '內用外帶請向店家確認';
    return (r.dineIn ? '可內用' : '不能內用') + '・' + (r.takeout ? '可外帶' : '不能外帶');
  }
  function common(r) {
    return [
      '📍 距離約 ' + esc(r.distanceMeters) + ' 公尺',
      r.closesAt ? '🕘 營業到 ' + esc(r.closesAt) : '🕘 24 小時營業'
    ];
  }

  function slipHtml(r, n) {
    var body;
    if (r.kind === 'RESTAURANT') {
      body =
        '<span class="seal">' + esc(r.categoryLabel) + '</span>' +
        '<div class="kind">第 ' + n + ' 支籤・餐廳</div>' +
        '<h2>' + esc(r.items[0]) + '</h2>' +
        '<div class="store">' + esc(r.storeName) + '</div>' +
        '<div class="price">$' + esc(r.price) + '</div>' +
        facts(common(r).concat([
          serviceModes(r),
          r.curatedOn ? '🗓 菜單整理於 ' + esc(r.curatedOn) : null
        ])) +
        (r.menuNote ? '<div class="note">' + esc(r.menuNote) + '</div>' : '');
    } else if (r.kind === 'CONVENIENCE') {
      body =
        '<span class="seal">超商</span>' +
        '<div class="kind">第 ' + n + ' 支籤・超商組合</div>' +
        '<h2>' + esc(r.storeName) + '</h2>' +
        combo(r.items) +
        '<div class="price">' + range(r.priceRange) + '</div>' +
        facts(common(r).concat([r.curatedOn ? '🗓 品類整理於 ' + esc(r.curatedOn) : null]));
    } else {
      body =
        '<span class="seal">保底</span>' +
        '<p class="tip">' + esc(r.tip) + ' ' + UI.help('fallback', '保底結果怎麼來的') + '</p>' +
        '<div class="kind">第 ' + n + ' 支籤・保底結果' + (r.items.length ? '，兩個選一個' : '') + '</div>' +
        (r.items.length ?
          '<h2>超商組合</h2>' + combo(r.items) +
          '<div class="price">' + range(r.priceRange) + '</div>' +
          facts([r.curatedOn ? '🗓 品類整理於 ' + esc(r.curatedOn) : null, '不綁門市，哪一家超商都買得到']) +
          '<div class="or">或者</div>' : '') +
        '<h2>去吃' + esc(r.categoryLabel) + '</h2>' +
        '<p class="muted" style="margin:0">附近挑一家' + esc(r.categoryLabel) + '的店。</p>';
    }
    return '<article class="slip" id="slip" tabindex="-1" aria-label="抽到的籤">' + body +
      '<div class="actions">' +
      '<button type="button" class="btn primary" data-redraw>再抽一次</button>' +
      UI.help(r.kind === 'FALLBACK' ? 'fallback' : 'guest', '這支籤怎麼抽出來的') +
      '</div></article>';
  }

  function show(res, reduce) {
    count++;
    $('result').innerHTML = slipHtml(res, count);
    remember(res);
    var slip = $('slip');
    slip.focus({ preventScroll: true });
    slip.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'nearest' });
  }

  function showError(e) {
    var limited = e && e.code === 'RATE_LIMITED';
    $('result').innerHTML = UI.errorHtml(e) +
      (limited ? '<p class="muted" style="font-size:14px">遊客每分鐘最多抽 20 次，從這一分鐘的第一次算起，過了一分鐘就能再抽。 ' +
        UI.help('guest', '遊客頻率限制') + '</p>' : '');
    UI.toast(e && e.message ? e.message : '抽選失敗', 3000);
  }

  // ---------- 今天抽過的籤（sessionStorage，不經後端） ----------
  function loadToday() {
    try { return JSON.parse(sessionStorage.getItem(TODAY_KEY) || '[]'); } catch (e) { return []; }
  }
  function saveToday(list) {
    try { sessionStorage.setItem(TODAY_KEY, JSON.stringify(list.slice(0, 30))); } catch (e) { /* 存不了就算了 */ }
  }
  /** 「今天」以後端看到的台北時間計，示範時鐘撥到別天就看那天的籤 */
  function todayYmd() { return MealPlaces.taipei(DemoBackend.now()).ymd; }

  function remember(r) {
    var at = DemoBackend.now().getTime();
    var entry = { at: at, ymd: MealPlaces.taipei(at).ymd, kind: r.kind };
    if (r.kind === 'RESTAURANT') { entry.title = r.items[0]; entry.sub = r.storeName + '・$' + r.price; }
    else if (r.kind === 'CONVENIENCE') { entry.title = r.items.join('＋'); entry.sub = r.storeName; }
    else {
      entry.title = r.items.length ? r.items.join('＋') + ' 或 ' + r.categoryLabel : r.categoryLabel;
      entry.sub = '保底結果';
    }
    var list = loadToday();
    list.unshift(entry);
    saveToday(list);
    renderToday();
  }

  var KIND_LABEL = { RESTAURANT: '餐廳', CONVENIENCE: '超商', FALLBACK: '保底' };
  var KIND_CLASS = { RESTAURANT: 'ACCEPTED', CONVENIENCE: 'DRAWN', FALLBACK: 'SKIPPED' };

  function hhmm(ms) {
    var sec = MealPlaces.taipei(ms).sec;
    var h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60;
    return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
  }

  function renderToday() {
    var ymd = todayYmd();
    var list = loadToday().filter(function (e) { return e.ymd === ymd; });
    $('todayCard').innerHTML =
      '<h3>🎋 今天抽過的籤 <span class="muted" style="font-size:13px;font-weight:400">' + esc(ymd) + '</span></h3>' +
      (list.length ?
        '<ul class="history">' + list.map(function (e) {
          return '<li><time>' + hhmm(e.at) + '</time><span><b>' + esc(e.title) + '</b><br><span class="muted">' + esc(e.sub) +
            '</span></span><span class="status ' + (KIND_CLASS[e.kind] || '') + '">' + esc(KIND_LABEL[e.kind] || e.kind) + '</span></li>';
        }).join('') + '</ul>' +
        '<p style="margin-top:10px">只存在這個分頁的 sessionStorage，關掉分頁就沒了，後端不建任何紀錄。 ' +
        '<button type="button" class="small-btn" id="todayClear">清掉</button></p>'
        : '<div class="empty">還沒抽過。這裡只是頁面上的暫存，後端不建任何紀錄。</div>');
  }

  function init() {
    $('drawBtn').addEventListener('click', draw);
    $('tube').addEventListener('click', draw);
    $('places').addEventListener('click', function (e) {
      var c = e.target.closest('[data-place]');
      if (!c) return;
      var mode = c.getAttribute('data-place');
      setPlace(mode);
      if (mode === 'mine') useMine();
    });
    $('result').addEventListener('click', function (e) {
      if (e.target.closest('[data-redraw]')) draw();
    });
    $('todayCard').addEventListener('click', function (e) {
      if (e.target.closest('#todayClear')) { saveToday([]); renderToday(); }
    });
    UI.on('clock:changed', renderToday);
    renderToday();
  }

  return { init: init, draw: draw, setPlace: setPlace };
})();
