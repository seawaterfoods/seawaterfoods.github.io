/**
 * 遊客抽選：不登入、不建任何紀錄，範圍固定 1500 公尺，營業中的店平均抽一家。
 *
 *   guestDraw {lat, lng}   兩個都給：抽附近的店，抽不到給保底（TIP_NO_STORE）
 *   guestDraw {}           都不給：直接給保底（TIP_NO_LOCATION）
 *
 * 處理順序照 Java 版：頻率限制 → 驗證 lat/lng → 沒位置給保底 → 抽店 → 抽不到給保底。
 * 頻率限制排在最前面，所以驗證失敗的 400 也算一次請求。
 *
 * 回應形狀照 DrawResponse：
 *   {id, kind, category, categoryLabel, storeName, distanceMeters, closesAt, dineIn, takeout,
 *    items, price, priceRange, curatedOn, tip, menuNote}
 * id 一律 null（遊客沒有紀錄）。
 *
 * Java 對照：guest/GuestController、guest/GuestRateLimiter、draw/DrawRequest、
 *           draw/DrawResponse 的 fallback() 與 store()、draw/FallbackPick 的兩個 TIP。
 */
var MealModules = MealModules || [];
MealModules.push(function (ctx) {
  var RATE_LIMIT = 20;          // 每個視窗最多幾次
  var RATE_WINDOW_SEC = 60;     // 固定一分鐘視窗

  var TIP_NO_LOCATION = '沒有提供位置，先給你超商組合或一個類別；開啟定位或選示範地點可以抽附近的店';
  var TIP_NO_STORE = '附近目前沒有營業中的店，先給你超商組合或一個類別';

  /**
   * 遊客頻率限制。Java 版用來源 IP 當鍵，只放記憶體、不記錄 IP；
   * 這裡的鍵來自伺服器端的 meta.clientKey，Demo 全在瀏覽器裡，沒有給就固定 'local'。
   * 先看計數，超過才擋；被擋下的請求不再加一（同 GuestRateLimiter.check）。
   */
  function checkRate(meta) {
    var counter = ctx.deps.counter;
    if (!counter) return;
    var key = 'guest:' + (meta.clientKey || 'local');
    if (counter.get(key) >= RATE_LIMIT) throw ctx.error('RATE_LIMITED', '請求太頻繁，請稍後再試');
    counter.incr(key, RATE_WINDOW_SEC);
  }

  /** lat、lng 要嘛都給、要嘛都不給（DrawRequest.validate） */
  function location(req) {
    var lat = req.lat == null ? null : req.lat;
    var lng = req.lng == null ? null : req.lng;
    if ((lat === null) !== (lng === null)) throw ctx.bad('lat 與 lng 要一起給，或都不給');
    if (lat === null) return null;
    if (typeof lat !== 'number' || !isFinite(lat) || lat < -90 || lat > 90) throw ctx.bad('lat 必須是 -90～90 的數字');
    if (typeof lng !== 'number' || !isFinite(lng) || lng < -180 || lng > 180) throw ctx.bad('lng 必須是 -180～180 的數字');
    return { lat: lat, lng: lng };
  }

  function label(category) { return MealEnums.label.category[category] || category; }
  function names(items) { return items.map(function (i) { return i.name; }); }

  /** 品類整理日期取最晚的一個；都沒有就是 null（Java：max(Comparator.naturalOrder())） */
  function latestCurated(items) {
    var max = null;
    items.forEach(function (i) { if (i.curatedOn && (max === null || i.curatedOn > max)) max = i.curatedOn; });
    return max;
  }

  /** DrawResponse.fallback */
  function fallbackResponse(f, tip) {
    return {
      id: null, kind: 'FALLBACK', category: f.category, categoryLabel: label(f.category),
      storeName: null, distanceMeters: null, closesAt: null, dineIn: null, takeout: null,
      items: names(f.items), price: null,
      priceRange: f.priceMin == null ? null : f.priceMin + '~' + f.priceMax,
      curatedOn: latestCurated(f.items), tip: tip, menuNote: null
    };
  }

  /** DrawResponse.store：closesAt 是目前這段營業時間的關門時間，24 小時營業為 null */
  function storeResponse(result, now) {
    var closesAt = MealPlaces.closesAt(result.place.hours, now);
    var base = {
      id: null, kind: result.kind, category: result.category, categoryLabel: label(result.category),
      storeName: result.place.name, distanceMeters: result.distance, closesAt: closesAt, tip: null
    };
    if (result.kind === 'CONVENIENCE') {
      base.dineIn = null;
      base.takeout = null;
      base.items = names(result.items);
      base.price = null;
      base.priceRange = result.priceMin + '~' + result.priceMax;
      base.curatedOn = latestCurated(result.items);
      base.menuNote = null;
      return base;
    }
    var r = result.restaurant, item = result.item;
    // 推測的店不知道內用外帶；推測的店或推測的菜都沒人整理過，不顯示整理日期
    base.dineIn = r.guessed ? null : r.dineIn;
    base.takeout = r.guessed ? null : r.takeout;
    base.items = [item.name];
    base.price = item.price;
    base.priceRange = null;
    base.curatedOn = r.guessed || item.source === 'AI_GUESS' ? null : r.curatedOn;
    base.menuNote = MealEnums.SOURCE_NOTE[item.source] || null;
    return base;
  }

  ctx.route('guestDraw', 'public', function (req, meta) {
    // 流量檢查在最前面：之後即使是 400 也算一次請求
    checkRate(meta);
    var loc = location(req);
    var engine = MealEngine(ctx.random);
    var items = ctx.catalog.activeConvenience();
    if (!loc) return fallbackResponse(engine.drawFallbackUniform(items), TIP_NO_LOCATION);

    var now = ctx.now();
    var places = ctx.places.nearby(loc.lat, loc.lng, MealEnums.DEFAULT_RADIUS);
    var refs = places.filter(function (p) { return p.kind === 'RESTAURANT'; }).map(function (p) { return p.ref; });
    var restaurantsByRef = ctx.catalog.restaurantsByRef(refs);
    var result = engine.drawStoreUniform(now, loc.lat, loc.lng, places, restaurantsByRef,
      ctx.catalog.menus(restaurantsByRef), items);
    // 遊客沒有個人條件，抽不到就表示附近沒有能抽的店，直接給保底
    if (!result) return fallbackResponse(engine.drawFallbackUniform(items), TIP_NO_STORE);
    return storeResponse(result, now);
  });
});
