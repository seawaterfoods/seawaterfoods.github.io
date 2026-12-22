# 遊客抽選 API 與頻率限制

按下「搖一支籤」，頁面呼叫的是 `guestDraw` 這個 action（`backend/core/modules/guest.js`）。它對應 meal-draw 的 `POST /api/guest/draws`：不用登入、不看問卷、不建任何紀錄，範圍固定 1500 公尺，營業中的店平均抽一家。

請求只有兩個欄位 `lat`、`lng`，要嘛都給、要嘛都不給。處理順序照 Java 版：先做頻率限制，再驗證位置，沒位置或附近沒店就給保底，有店就把引擎抽出的結果整理成一張結果卡。

## 流程

```mermaid
flowchart TB
  REQ["guestDraw {lat, lng}"] --> RATE{"這個來源<br/>這一分鐘已滿 20 次？"}
  RATE -- "是" --> E429["429 RATE_LIMITED<br/>請求太頻繁，請稍後再試"]
  RATE -- "否，計數 +1" --> VAL{"lat、lng 合法？"}
  VAL -- "只給一個、不是數字、超出範圍" --> E400["400 INVALID_BODY"]
  VAL -- "都沒給" --> FB1["保底<br/>TIP_NO_LOCATION"]
  VAL -- "都有給" --> NEAR["ctx.places.nearby(lat, lng, 1500)<br/>撈餐廳資料、菜單、超商品類"]
  NEAR --> ENG["MealEngine.drawStoreUniform"]
  ENG -- "null" --> FB2["保底<br/>TIP_NO_STORE"]
  ENG -- "餐廳或超商" --> CARD["結果卡<br/>店名、距離、營業到幾點、品項、價格"]
```

頻率限制排在最前面，所以驗證失敗的 400 也算一次請求；被 429 擋下的那次不再加一。一分鐘視窗從這個來源的第一次請求算起，滿 60 秒就是新的視窗。

在頁面上試：選 📍 示範廣場，連續按「搖一支籤」。一分鐘內第 21 次，籤紙的位置會換成錯誤訊息。打開 🛠 API 可以看到那次回應是 `{"ok":false,"code":"RATE_LIMITED","status":429,...}`。

## 本站實作

**頻率限制**（`projects/meal-draw/backend/core/modules/guest.js`，節錄）：計數器由 `deps.counter` 注入，核心只呼叫 `get` 和 `incr`：

```js
var RATE_LIMIT = 20;          // 每個視窗最多幾次
var RATE_WINDOW_SEC = 60;     // 固定一分鐘視窗

function checkRate(meta) {
  var counter = ctx.deps.counter;
  if (!counter) return;
  var key = 'guest:' + (meta.clientKey || 'local');
  if (counter.get(key) >= RATE_LIMIT) throw ctx.error('RATE_LIMITED', '請求太頻繁，請稍後再試');
  counter.incr(key, RATE_WINDOW_SEC);
}
```

鍵來自 `meta.clientKey`。`meta` 只有伺服器端的呼叫者能設定，前端送來的 JSON 碰不到它。Java 版用來源 IP 當鍵；Demo 全在你的瀏覽器裡，只有你一個來源，`Api.call` 不傳 `meta`，鍵固定是 `guest:local`，示範的是同一套規則。

**驗證位置**：

```js
function location(req) {
  var lat = req.lat == null ? null : req.lat;
  var lng = req.lng == null ? null : req.lng;
  if ((lat === null) !== (lng === null)) throw ctx.bad('lat 與 lng 要一起給，或都不給');
  if (lat === null) return null;
  if (typeof lat !== 'number' || !isFinite(lat) || lat < -90 || lat > 90) throw ctx.bad('lat 必須是 -90～90 的數字');
  if (typeof lng !== 'number' || !isFinite(lng) || lng < -180 || lng > 180) throw ctx.bad('lng 必須是 -180～180 的數字');
  return { lat: lat, lng: lng };
}
```

**路由本身**，和 `GuestController.draw` 一行對一行：

```js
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
```

**結果卡**照 `DrawResponse` 的欄位：`id kind category categoryLabel storeName distanceMeters closesAt dineIn takeout items price priceRange curatedOn tip menuNote`。遊客沒有紀錄，`id` 一律是 `null`。餐廳帶 `price`，超商與保底帶 `priceRange`（例如 `"95~135"`）。`closesAt` 是目前這段營業時間的關門時間，跨午夜的店中午抽到會顯示 `02:00`，24 小時的超商是 `null`：

```js
function storeResponse(result, now) {
  var closesAt = MealPlaces.closesAt(result.place.hours, now);
  var base = {
    id: null, kind: result.kind, category: result.category, categoryLabel: label(result.category),
    storeName: result.place.name, distanceMeters: result.distance, closesAt: closesAt, tip: null
  };
  // …超商：items 三樣、priceRange、curatedOn 取最晚的品類整理日期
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
```

部落格版的示範資料全是整理過的菜（`CURATED`），`menuNote` 都是 `null`。依店名推測菜單、使用者回報菜價是 Java 版的會員功能，部落格版沒做（見「Java 版才有的功能」）；結果卡的這兩個分支照 Java 版留著，測試直接改資料列來驗。

**Demo 的計數器**（`js/demo-backend.js`，節錄）只放記憶體，重新整理頁面就歸零。視窗用 `deps.now` 判斷，也就是含示範時鐘偏移的時間，和核心看到的「現在」一致：

```js
function createCounter(clock) {
  var counters = {};
  function live(c, t) { return c && c.start <= t && t < c.until; }
  return {
    get: function (key) {
      var c = counters[key];
      return live(c, clock()) ? c.count : 0;
    },
    incr: function (key, ttlSec) {
      var t = clock();
      var c = counters[key];
      if (!live(c, t)) c = counters[key] = { count: 0, start: t, until: t + ttlSec * 1000 };
      return ++c.count;
    }
  };
}
var counter = createCounter(function () { return now().getTime(); });
```

`c.start <= t` 這個條件是給示範時鐘用的：時鐘往回撥時，舊視窗的開始時間會在「未來」，當作過期，不然會被卡住。往前撥超過一分鐘，`t < c.until` 不成立，視窗也會重開。`tools/test-meal.mjs` 用 `node:vm` 載入這個檔案，拿同一個 `createCounter` 配固定時鐘來測。

**前端**（`js/ui-draw.js`）：📍 示範廣場的座標來自 `demoInfo`；🧭 用我的位置呼叫 `navigator.geolocation`，座標取到小數點後 4 位，只放在頁面記憶體；拒絕或逾時就提示並改成 🚫 不給位置；等定位時已經改選別的位置，就只提示，不蓋掉使用者的選擇。籤筒搖約 1 秒，和 API 請求同時進行，兩邊都完成才攤開籤紙。「今天抽過的籤」存在這個分頁的 sessionStorage，不經過後端。

**測試**：`tools/tests-meal/04-guest.test.mjs`，第 21 次 429、驗證失敗也算次數、61 秒後恢復、滿 60 秒那一刻就是新視窗、時鐘往回撥或往前撥都重新計數、不同 `clientKey` 分開算，以及三種結果卡的每個欄位。

## Java 對照

```java
// meal-draw：src/main/java/tw/mealdraw/guest/GuestController.java（節錄）
/** 訪客抽選：不登入、不建紀錄、不碰偏好與待補菜單，半徑固定 1500 公尺，品項均勻隨機。 */
@RestController
@RequestMapping("/api/guest")
public class GuestController {

    @PostMapping("/draws")
    @Transactional(readOnly = true)
    public DrawResponse draw(HttpServletRequest http, @RequestBody(required = false) DrawRequest body) {
        // 流量檢查在最前面：之後即使是 422 也算一次請求
        limiter.check(http.getRemoteAddr());
        DrawRequest request = body == null ? DrawRequest.none() : body;
        request.validate();
        if (!request.hasLocation()) {
            return DrawResponse.fallback(null, engine.drawFallbackUniform(convenienceItems.findByActiveTrue()),
                    FallbackPick.TIP_NO_LOCATION);
        }
        ZonedDateTime now = ZonedDateTime.now(clock);
        List<Place> places = placeSource.nearby(request.lat(), request.lng(), Transport.DEFAULT_RADIUS);
        List<String> restaurantRefs = places.stream().filter(p -> p.kind() == PlaceKind.RESTAURANT)
                .map(Place::ref).toList();
        Map<String, Restaurant> restaurantsByRef = menuLoader.restaurantsByRef(restaurantRefs);
        List<ConvenienceItem> items = convenienceItems.findByActiveTrue();
        // 遊客沒有個人條件，抽不到就表示附近沒有能抽的店，直接給保底
        return engine.drawStoreUniform(now, request.lat(), request.lng(), places, restaurantsByRef,
                menuLoader.menus(restaurantsByRef.values()), items)
                .map(result -> DrawResponse.store(null, result, now))
                .orElseGet(() -> DrawResponse.fallback(null, engine.drawFallbackUniform(items),
                        FallbackPick.TIP_NO_STORE));
    }
}
```

頻率限制是一個 `@Component`，固定一分鐘視窗、記憶體內計數。IP 只當計數的鍵，不寫進 log 也不存檔，視窗過期就清掉：

```java
// meal-draw：src/main/java/tw/mealdraw/guest/GuestRateLimiter.java（節錄）
/** 訪客的每 IP 流量限制：固定一分鐘視窗、記憶體內計數。IP 只當計數的鍵，不記錄、不存檔，視窗過期就清掉。 */
@Component
public class GuestRateLimiter {

    static final int LIMIT = 20;
    static final Duration WINDOW = Duration.ofMinutes(1);

    private record Window(Instant start, int count) {
    }

    public synchronized void check(String ip) {
        Instant now = clock.instant();
        windows.values().removeIf(w -> !now.isBefore(w.start().plus(WINDOW)));
        Window w = windows.get(ip);
        if (w == null) {
            w = new Window(now, 0);
        }
        if (w.count() >= LIMIT) {
            throw new ApiException(HttpStatus.TOO_MANY_REQUESTS, "RATE_LIMITED", "請求太頻繁，請稍後再試");
        }
        windows.put(ip, new Window(w.start(), w.count() + 1));
    }
}
```

位置驗證是 record 上的方法：

```java
// meal-draw：src/main/java/tw/mealdraw/draw/DrawRequest.java（節錄）
/** lat、lng 要嘛都給、要嘛都不給；都不給就只抽類別。 */
public record DrawRequest(Double lat, Double lng) {

    public void validate() {
        if ((lat == null) != (lng == null)) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_BODY", "lat and lng must be given together");
        }
        if (lat != null && (lat.isNaN() || lat < -90 || lat > 90)) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_BODY", "lat must be between -90 and 90");
        }
        if (lng != null && (lng.isNaN() || lng < -180 || lng > 180)) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_BODY", "lng must be between -180 and 180");
        }
    }
}
```

結果卡的餐廳分支：

```java
// meal-draw：src/main/java/tw/mealdraw/draw/DrawResponse.java（節錄）
public static DrawResponse store(Long id, DrawResult result, ZonedDateTime now) {
    Place place = result.place();
    String closesAt = place.hours().closesAt(now).map(Object::toString).orElse(null);
    Category c = result.category();
    return switch (result) {
        case RestaurantPick p -> new DrawResponse(id, "RESTAURANT", c.name(), c.label(), place.name(),
                p.distanceMeters(), closesAt, p.r().isGuessed() ? null : p.r().isDineIn(),
                p.r().isGuessed() ? null : p.r().isTakeout(), List.of(p.item().getName()),
                p.item().getPrice(), null,
                // 推測的店或推測的菜都沒人整理過，不顯示整理日期
                p.r().isGuessed() || p.item().getSource() == MenuSource.AI_GUESS ? null
                        : p.r().getMenuCuratedOn(),
                null, p.item().getSource().note(), null);
        // …ConveniencePick 分支
    };
}
```

測試把 `GuestApiTest` 的案例翻過來：

```java
// meal-draw：src/test/java/tw/mealdraw/guest/GuestApiTest.java（節錄）
@Test
void guest_errorsStillCountTowardLimit() throws Exception {
    for (int i = 0; i < 20; i++) {
        guest("{\"lat\":25.0}").andExpect(status().isBadRequest());
    }
    guest(DEMO).andExpect(status().isTooManyRequests());
}

@Test
void guest_newWindow_allowedAgain() throws Exception {
    for (int i = 0; i < 20; i++) {
        guest(null).andExpect(status().isOk());
    }
    guest(null).andExpect(status().isTooManyRequests());
    clock.advance(Duration.ofSeconds(61));
    guest(null).andExpect(status().isOk());
}
```

## 概念對照

| 本站 | meal-draw（Java） | 說明 |
|---|---|---|
| `ctx.route('guestDraw', 'public', …)` | `@PostMapping("/api/guest/draws")` + `permitAll()` | 不用登入的端點 |
| `meta.clientKey`（Demo 固定 `local`） | `http.getRemoteAddr()` | 頻率限制的鍵，由伺服器端決定 |
| `deps.counter` 的 `get`／`incr` | `GuestRateLimiter` 的 `Map<String, Window>` | 記憶體計數，固定一分鐘視窗 |
| `checkRate` 排在 `location` 前面 | `limiter.check` 排在 `request.validate()` 前面 | 錯誤的請求也算次數 |
| `ctx.bad(…)` → 400 | `ApiException(BAD_REQUEST, "INVALID_BODY", …)` | 訊息改成中文 |
| `typeof lat !== 'number'` | `Double lat` 由 Jackson 轉型 | Java 版型別錯在進 controller 前就回 400；本站在 handler 裡自己檢查 |
| `fallbackResponse`／`storeResponse` | `DrawResponse.fallback`／`DrawResponse.store` | 兩個工廠方法，欄位相同 |
| `id: null` | `DrawResponse.store(null, …)` | 遊客沒有紀錄 |
| 不寫任何資料表 | `@Transactional(readOnly = true)` | 遊客抽選唯讀 |

Java 版的 `DrawResponse` 還有一個 `question` 欄位，是會員抽選時順帶的詢問，遊客一律是 `null`。部落格版沒有會員，回應裡沒放這個欄位。

## 面試重點

- **為什麼頻率限制排在驗證前面？** 驗證放前面的話，送壞掉的請求不會被計數，有人可以一直送錯的格式探測，伺服器照樣要解析與回應。Java 版在 controller 裡先 `limiter.check` 再 `request.validate()`，所以 `{"lat":25.0}` 這種只給一個的請求也算一次，`guest_errorsStillCountTowardLimit` 就是在測這件事。不過 Java 版只管得到進了 controller 的請求：讀不懂的本文（壞 JSON、`{"lat":true}`）在 Jackson 轉成 `DrawRequest` 時就失敗，由 `ProblemHandlers.handleHttpMessageNotReadable` 回 400，不會計數；`{"lat":"25.0"}` 這種字串數字則會被 Jackson 轉成 `Double` 接受。部落格版沒有這一層，`guestDraw` 的請求一律進 handler，先計數再檢查，型別錯也算一次，lat、lng 只收 number。
- **被擋下的請求要不要加一？** Java 版不加：先看計數，已經 20 次就丟例外，`windows.put` 不會執行。所以視窗一到就恢復，不會因為持續被擋而一直延長。部落格版的 `checkRate` 照這個順序寫。
- **固定視窗有什麼缺點？** 在視窗交界前後各送 20 次，短時間內可以送到 40 次。要更平滑可以用滑動視窗或 token bucket。遊客抽選是唯讀操作，固定視窗夠用，也最容易測。
- **IP 當鍵會不會有隱私問題？** Java 版的 IP 只放在記憶體的 Map 當鍵，不寫 log、不存檔，視窗過期就清掉。部落格版連 IP 都沒有，全部在你的瀏覽器裡。
- **為什麼回應的欄位那麼多 `null`？** 三種結果共用一個形狀，前端只要看 `kind` 決定版面，不用猜哪個欄位存不存在。`null` 有意義：`closesAt` 是 `null` 代表 24 小時營業，`dineIn` 是 `null` 代表不知道。
- **可追問**：「多台伺服器時頻率限制怎麼辦？」記憶體計數只在單一個 JVM 有效，多台要把計數放到共用的地方（例如 Redis 的 `INCR` 加過期時間）。部落格版的 `deps.counter` 是介面，換實作就好，核心不用改。
