# Demo 模式：同一份核心換掉外部依賴

這個頁面沒有後端伺服器。按下按鈕時，請求交給頁面裡的 `service.handle()`，資料存在你瀏覽器的 localStorage。執行的程式是 `backend/core/*.js`，和 `node tools/test-meal.mjs` 測的是同一份，只把資料存取、時間、亂數、計數器換成瀏覽器版本。

部落格版只有遊客模式，沒有帳號也沒有登入，請求裡不帶任何身分資訊。右上角 🛠 API 可以看到每一次請求與回應的 JSON。

## 流程

```mermaid
flowchart TB
  subgraph Core["backend/core（同一份程式）"]
    S["createMealService(deps)"]
    M["modules：info、catalog……"]
    S --- M
  end
  subgraph Demo["Demo（瀏覽器，js/demo-backend.js）"]
    R1["LocalStorageRepo"]
    T1["現在時間 + 示範時鐘偏移"]
    X1["Math.random、記憶體計數器"]
  end
  subgraph Test["測試（tools/test-meal.mjs）"]
    R2["記憶體 repo"]
    T2["固定時鐘，可往後撥"]
    X2["固定種子亂數、記憶體計數器"]
  end
  S -- "deps 注入" --> Demo
  S -- "deps 注入" --> Test
```

第一次打開頁面時資料是空的，`DemoBackend.create()` 會呼叫 `service.seed()` 寫入餐廳、菜單與超商品類。之後重新整理都讀 localStorage 裡的資料。

## 本站實作

**Repository 介面**：Demo（`js/demo-backend.js` 的 `LocalStorageRepo`）與測試（`tools/test-meal.mjs` 的 `memoryRepo`）各實作一份，方法相同：

```
list(table) → rows（回傳副本）
insert(table, row)
update(table, keyField, id, patch) → row | null
remove(table, keyField, id)
reset({ table: rows })
```

遊客模式只讀資料表，核心只呼叫 `list` 與 `reset`（`service.seed()` 寫入示範資料時）。`insert`、`update`、`remove` 是保留的，沿用海味鮮市的介面：測試用 `update` 直接改資料列，例如把飲料格的品類全部停用，驗證保底只給類別；Demo 裡沒有任何程式呼叫它們。

**組裝 deps**（`js/demo-backend.js`，節錄）：

```js
var repo = LocalStorageRepo();
var created = createMealService({
  repo: repo,
  now: now,
  random: Math.random,
  counter: counter,
  logError: function (e) { console.error('[demo backend]', e); }
});
// 儲存空間寫不進去不會丟例外（save() 已接住）；seed 若因為其他原因失敗，service 維持 null，下一次請求整個重建
if (repo.isEmpty()) created.seed();
service = created;
```

- `repo`：`LocalStorageRepo`，整個資料庫存在 localStorage 的 `meal_demo_db`。
- `now`：現在時間加上 `meal_clock_offset`（示範時鐘）。
- `counter`：遊客頻率限制的計數，只放記憶體。
- 沒有 `lock`：遊客抽選只讀資料表，沒有要排隊的寫入。

**時間一律經過 `deps.now`**：核心的功能程式一律經 `ctx.now()`、`ctx.random()` 取得時間與亂數，這兩個再去呼叫注入的 `deps.now`、`deps.random`；只有沒注入時，`service.js` 才退回系統時間（`new Date()`）與 `Math.random()`。日期界線用台北時間計（`MealPlaces.taipei()`）。Demo 版的 `now` 是現在時間加上 localStorage 的 `meal_clock_offset`，右上角 🕒 示範時鐘就靠這個把時間撥到晚上或隔天，示範營業時間與跨午夜的店（見「示範時鐘」那篇）。

**資料表欄位都是純值**：集合存成 `'BEEF,PORK'`，Map 存 JSON 字串，時間存毫秒數字，日期存 `'YYYY-MM-DD'`。讀回時一律經 `Number()`、`ctx.bool()`、`ctx.list()` 轉換，所以同一份核心之後放到 Google Sheets 這種「全部變字串」的儲存也能用。

**資料版本**：`DB_VERSION` 是 2。第一版有帳號與會員資料表，改成只有遊客模式後拿掉了，所以遞增一次。資料表結構或 seed 形狀改了就遞增，舊瀏覽器裡的資料會自動重建。版本相符但內容被改壞（缺 `tables`，或 `MealSchema` 的某張表不是陣列）也一樣當成空資料重建，不然每次抽選都會是 500。頁尾的「重置示範資料」則是手動清掉 `meal_demo_db` 再 seed 一次。

**儲存空間出錯時改用記憶體**（`js/demo-backend.js`，節錄）：資料庫整份放在記憶體的 `db`，每次寫入再存回 localStorage。瀏覽器設定成封鎖網站資料（例如 Chrome 的「封鎖所有 Cookie」）時 `getItem` 會丟 `SecurityError`，空間滿了 `setItem` 會丟 `QuotaExceededError`。讀不到就當成沒有資料，寫不進去只記一筆警告，記憶體裡的示範資料照用，抽籤不受影響，只是重新整理頁面後要重新 seed：

```js
var db = null;
try { db = JSON.parse(localStorage.getItem(DB_KEY) || 'null'); } catch (e) { db = null; }
if (!usable(db)) db = { version: DB_VERSION, tables: {}, empty: true };

function save() {
  db.empty = false;
  try { localStorage.setItem(DB_KEY, JSON.stringify(db)); } catch (e) {
    console.warn('[demo backend] 示範資料無法寫入瀏覽器儲存空間，這次只放在記憶體', e);
  }
}
```

頁尾「重置示範資料」要先 `removeItem` 清掉舊資料，被封鎖時這一步會丟例外；`js/main.js` 接住後提示「瀏覽器儲存空間無法寫入，示範資料沒有重置」，資料維持原狀。

**模擬網路**（`js/api.js`）：請求與回應都先 JSON 序列化再解析，前後端不共用物件；中間加 100～250ms 延遲，按鈕的「處理中」狀態才看得到。`DemoBackend.service()` 在第一次請求時才建立示範資料，這一步發生在 `setTimeout` 的回呼裡，丟出的例外不會讓 Promise 失敗。儲存空間的錯誤已經在 `save()` 接住，`Api.call` 的 try/catch 留著接其他沒預期到的失敗，轉成 500「示範後端無法建立示範資料，請重新整理頁面再試」，籤筒才會顯示錯誤並解鎖。

**示範資料**：店家來源有 22 個（18 家餐廳、4 間超商門市），其中 15 家餐廳有菜單，共 88 道菜，另有 15 個超商品類。全部虛構，從 meal-draw 的 `demo-data.yml` 轉來。

## Java 對照

meal-draw 把時間與亂數集中成 bean，正式環境用系統時鐘：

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

測試用 `@Primary` 換成可以往後撥的時鐘與固定種子的亂數。這裡的 `tools/test-meal.mjs` 做的是同一件事（`setNow()` 與 `seeded()`）：

```java
// meal-draw：src/test/java/tw/mealdraw/draw/DrawTestConfig.java（節錄）
public static final Instant START = Instant.parse("2026-12-18T04:00:00Z"); // 週五 12:00 Asia/Taipei
public static final long SEED = 42L;

@Bean
@Primary
public MutableClock testClock() {
    return new MutableClock();
}

@Bean
@Primary
public Random testRandom() {
    return new Random(SEED);
}
```

遊客抽選的 Controller 從建構子拿到這些依賴，自己不建立：

```java
// meal-draw：src/main/java/tw/mealdraw/guest/GuestController.java（節錄）
public GuestController(Random random, Clock clock, PlaceSource placeSource, MenuLoader menuLoader,
        ConvenienceItemRepository convenienceItems, GuestRateLimiter limiter) {
    this.engine = new DrawEngine(random);
    this.clock = clock;
    this.placeSource = placeSource;
    this.menuLoader = menuLoader;
    this.convenienceItems = convenienceItems;
    this.limiter = limiter;
}
```

示範資料在啟動時由 `ApplicationRunner` 寫入（H2 記憶體資料庫，每次啟動都是全新資料），對應這裡的 `service.seed()`：

```java
// meal-draw：src/main/java/tw/mealdraw/catalog/DemoCatalog.java（節錄）
@Override
@Transactional
public void run(ApplicationArguments args) {
    LocalDate today = LocalDate.now(TAIPEI);
    for (RestaurantDef def : data.restaurants()) {
        if (restaurants.findByRef(def.ref()).isPresent()) {
            continue;
        }
        Restaurant restaurant = restaurants.save(
                new Restaurant(def.ref(), def.category(), def.dineIn(), def.takeout(), today));
        for (MenuItemDef item : def.menu()) {
            menuItems.save(new MenuItem(restaurant, item.name(), item.price(), item.portion(),
                    item.tags(), item.vegan()));
        }
    }
    // ……超商品類也是同樣的寫法
}
```

## 概念對照

| 本站 Demo | meal-draw | 說明 |
|---|---|---|
| `deps.repo`（LocalStorageRepo） | Spring Data JPA + H2 | 資料存取 |
| 沒有鎖 | 遊客：`@Transactional(readOnly = true)`；會員：`@Transactional` + `users.lockById` | 遊客抽選只讀；Java 版會員抽選要寫紀錄，才需要鎖（見「資安取捨」） |
| `deps.now`（含示範時鐘偏移） | `Clock` bean（`Asia/Taipei`） | 時間可替換 |
| `deps.random` | `Random` bean | 亂數可替換，測試用固定種子 |
| `deps.counter`（記憶體） | `GuestRateLimiter` | 遊客頻率限制的計數 |
| `service.seed()`（資料空的時候） | `DemoCatalog`（`ApplicationRunner`） | 示範資料 |
| `MealPlaces.source(MealSeed.places)` | `FakePlaceSource` + `demo-data.yml` | 虛構店家來源 |
| `DB_VERSION` 遞增重建 | `ddl-auto: create` | 結構變動時重建資料 |

## 面試重點

- **依賴反轉**：抽選規則不依賴 localStorage，也不依賴 JPA，兩邊都只依賴「repo、時間、亂數」這幾個抽象。換執行環境只要換 `deps`。
- **為什麼時間與亂數也要注入？** 營業時間、跨午夜、頻率限制的一分鐘視窗都跟時間有關，平均抽選跟亂數有關。不注入就只能寫「大概會過」的測試；注入之後可以把時間撥到關門前 29 分鐘，或用固定種子驗證抽出來的分布。
- **Demo 模式少了什麼？** 沒有鎖（遊客抽選只讀資料表），沒有登入，也不呼叫 AI。meal-draw 的會員功能（JWT 登入、問卷、每日上限、歷史）與 AI 換算問卷比重、推測菜單都沒搬過來：後端在訪客自己的瀏覽器裡，帳號與金鑰放進前端等於公開，只留遊客模式也比較好操作。完整清單在「Java 版才有的功能」。
- **localStorage 的限制**：容量有限、使用者可以自己改內容、換瀏覽器資料就不見。這裡只拿來示範，所以每個請求還是當成不可信的輸入驗證。
