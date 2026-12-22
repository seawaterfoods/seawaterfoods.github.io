# 示範時鐘：把後端的時間撥到別的時候

營業時間的規則只有在特定時間才看得到：凌晨 3 點只剩 24 小時超商、跨午夜的店凌晨 1 點還能抽、關門前 30 分鐘就不算營業。總不能叫人半夜打開頁面來試，所以右上角有一個 🕒 示範時鐘，把後端看到的「現在」撥到你指定的時間。

撥過去之後時間會繼續往前走，影響的只有這個瀏覽器。頂部按鈕變成金色並顯示撥到的時間，代表目前有偏移；打開抽屜按「回到現在」就恢復。

## 流程

```mermaid
flowchart LR
  UI["🕒 抽屜<br/>選日期與時間（台北）"] --> OFF["offset = 指定時間 - 電腦時間<br/>localStorage meal_clock_offset"]
  OFF --> NOW["deps.now()<br/>= new Date(Date.now() + offset)"]
  NOW --> CTX["ctx.now()"]
  CTX --> OPEN["MealPlaces.isOpenAt<br/>營業時間、跨午夜"]
  CTX --> CLOSE["closesAt<br/>籤紙上的「營業到」"]
  NOW --> RATE["deps.counter<br/>一分鐘視窗"]
  NOW --> TODAY["今天抽過的籤<br/>以撥過的日期分天"]
```

在頁面上試：

| 撥到 | 選 📍 示範廣場搖一支籤 |
|---|---|
| 中午 12:00 | 餐廳與超商都會出現 |
| 凌晨 1:00 | 只剩跨午夜的店（營業到 02:00）與 24 小時超商 |
| 凌晨 3:00 | 只剩 24 小時超商，籤紙寫「24 小時營業」 |

## 本站實作

**只存一個數字**（`projects/meal-draw/js/demo-backend.js`，節錄）：偏移的毫秒數。存的是偏移，時間才會繼續走。偏移最多前後 400 天，localStorage 裡的值被改成 `1e300` 這種數字時，`Date.now() + 偏移` 會變成 Invalid Date，營業時間判斷與頻率限制的視窗都跟著失效，所以超出範圍、不是數字或讀不到都當成 0：

```js
var MAX_CLOCK_OFFSET = 400 * 86400000; // 最多撥前後 400 天；超過的值（例如被改成 1e300）會讓時間變成 Invalid Date

/** 示範時鐘偏移（毫秒）。用來示範營業時間與跨日，0 代表現在；讀不到或超出範圍也當成 0 */
function clockOffset() {
  var n;
  try { n = Number(localStorage.getItem(CLOCK_KEY)); } catch (e) { return 0; }
  return isFinite(n) && Math.abs(n) <= MAX_CLOCK_OFFSET ? n : 0;
}
function now() { return new Date(Date.now() + clockOffset()); }
/** 設定示範時鐘：傳 0 回到現在 */
function setClockOffset(ms) {
  if (!ms) localStorage.removeItem(CLOCK_KEY);
  else localStorage.setItem(CLOCK_KEY, String(Math.round(ms)));
}
```

`now` 交給 `createMealService({ now: now, ... })`。核心不知道有示範時鐘，它只呼叫 `ctx.now()`，而 `ctx.now()` 呼叫注入的 `deps.now`。

**輸入的是台北時間**（`js/ui-clock.js`，節錄）。`<input type="date">` 與 `<input type="time">` 的值接上 `+08:00` 再解析，不管你的電腦設在哪個時區，撥到的都是台北的那個時間：

```js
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
```

**寫不進去就不動**（`js/ui-clock.js`，節錄）：偏移存在 localStorage，瀏覽器封鎖儲存空間時 `setClockOffset` 會丟例外。`apply` 接住後只提示，頂部按鈕、抽屜內容與 `clock:changed` 事件都不動，畫面不會顯示一個其實沒套用的時間：

```js
function apply(offset, focus) {
  // 偏移存在 localStorage；被封鎖時寫不進去，時鐘維持原狀
  try { DemoBackend.setClockOffset(offset); } catch (e) {
    console.error('[clock]', e);
    UI.toast('瀏覽器儲存空間無法寫入，示範時鐘沒有改變', 3200);
    return;
  }
  refresh();
```

顯示時間也用核心的 `MealPlaces.taipei(date)` 換算，和後端判斷營業時間用的是同一個函式。

**頻率限制的視窗也跟著示範時鐘走**：Demo 的計數器用同一個 `now()`。時鐘往回撥時，舊視窗的開始時間落在「未來」，計數器把它當作過期，不會卡住。往前撥超過一分鐘，視窗一樣會重開。測試用 `node:vm` 載入 `js/demo-backend.js` 的 `createCounter`，這兩種情況都有測。

**測試不需要示範時鐘**：`tools/test-meal.mjs` 直接注入固定時鐘，`setNow('2026-12-23 03:00')` 就能把時間撥到凌晨：

```js
// tools/test-meal.mjs（節錄）
const clock = { now: opt.now || at('2026-12-22 12:00') };
// …
now: () => new Date(clock.now.getTime()),
// …
const setNow = s => { clock.now = typeof s === 'string' ? at(s) : s; };
```

## Java 對照

meal-draw 沒有示範時鐘的畫面，但「時間由外部注入」是同一個設計。正式環境的 `Clock` 是一個 bean：

```java
// meal-draw：src/main/java/tw/mealdraw/config/TimeConfig.java
/** 時間與亂數來源：集中成 bean，測試可以用固定的取代。日期界線一律以 Asia/Taipei 計。 */
@Configuration
public class TimeConfig {

    public static final ZoneId ZONE = ZoneId.of("Asia/Taipei");

    @Bean
    Clock clock() {
        return Clock.system(ZONE);
    }

    @Bean
    Random random() {
        return new Random();
    }
}
```

測試用 `@Primary` 換成可以往後撥的時鐘，這就是示範時鐘在 Java 裡的對應物：

```java
// meal-draw：src/test/java/tw/mealdraw/draw/DrawTestConfig.java（節錄）
public static final Instant START = Instant.parse("2026-12-18T04:00:00Z"); // 週五 12:00 Asia/Taipei

public static class MutableClock extends Clock {
    private volatile Instant now = START;

    public void advance(java.time.Duration d) {
        now = now.plus(d);
    }

    @Override
    public ZoneId getZone() {
        return ZoneId.of("Asia/Taipei");
    }

    @Override
    public Instant instant() {
        return now;
    }
}
```

用到時間的地方一律從 `clock` 取，例如遊客抽選：

```java
// meal-draw：src/main/java/tw/mealdraw/guest/GuestController.java（節錄）
ZonedDateTime now = ZonedDateTime.now(clock);
```

## 概念對照

| 本站 | meal-draw（Java） | 說明 |
|---|---|---|
| `deps.now` | `Clock` bean | 時間從外面注入 |
| `ctx.now()` | `ZonedDateTime.now(clock)`、`clock.instant()` | 程式裡取時間的唯一入口 |
| `Date.now() + meal_clock_offset` | `Clock.offset(base, duration)` | 現在加一段偏移，時間照樣走 |
| 測試的 `setNow(...)` | `MutableClock.advance(...)` | 測試時把時間撥到指定時刻 |
| `MealPlaces.taipei(date)` | `withZoneSameInstant(ZoneId.of("Asia/Taipei"))` | 日期界線以台北時間計 |
| 🕒 抽屜 | 沒有 | 部落格版才有的示範工具 |

Java 的 `Clock.offset` 是標準函式庫本來就有的方法，meal-draw 沒有用到；這裡列出來是因為它和示範時鐘的做法相同。

## 面試重點

- **為什麼不直接改電腦時間？** 改系統時間會影響整台電腦，瀏覽器的憑證檢查、其他分頁都會受影響。只改注入給核心的 `now`，影響範圍就只有這個示範。
- **存偏移還是存絕對時間？** 存絕對時間，時間就停住了，抽完一次再抽，`closesAt` 與頻率限制的視窗都不會變。存偏移，時間照樣往前走，行為和真的在那個時間打開頁面一樣。
- **為什麼要指定 `+08:00`？** 營業時間是台北時間。使用者的電腦如果設在別的時區，`new Date('2026-12-23T03:00')` 會被當成當地時間，撥到的就不是台北的凌晨 3 點。
- **可追問**：「core 怎麼保證沒有偷偷用 `new Date()`？」核心的功能程式只透過 `ctx.now()` 取時間，`service.js` 只有在沒注入 `deps.now` 時才退回 `new Date()`。測試注入固定時鐘，如果哪裡偷用系統時間，營業時間的測試在不同時刻跑會得到不同結果。
