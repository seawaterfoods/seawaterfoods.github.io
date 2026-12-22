# 抽選引擎：平均抽店、抽菜、配超商組合

按下「搖一支籤」後，決定吃什麼的是 `backend/core/engine.js` 的 `MealEngine`。它是純邏輯：不讀資料表、不看時鐘，時間、位置、店家與菜單都由呼叫的人傳進來，亂數也是建構時注入的函式。這和 meal-draw 的 `DrawEngine` 是同一個設計，Java 版建構子收 `java.util.Random`，這裡收 `random()`。

部落格版只搬了遊客會用到的三個方法：平均抽一家店（`drawStoreUniform`）、保底組合（`drawFallbackUniform`）、保底類別（`drawCategoryUniform`）。Java 版另有會員用的加權抽選（問卷比重、份量偏好、預算、不吃的東西、近期不重複），部落格版沒有會員，所以沒搬。

## 流程

```mermaid
flowchart TB
  IN["輸入：現在時間、使用者位置<br/>1500 公尺內的店、餐廳資料、菜單、超商品類"] --> SLOT["超商品類依格子分組<br/>只收啟用中的"]
  SLOT --> FILTER["逐家檢查，只留營業中的店"]
  FILTER -- "超商" --> C{"主食、配菜、飲料<br/>三格都有品類？"}
  FILTER -- "餐廳" --> R{"有資料而且有菜單"}
  C -- "是" --> OPEN["能抽的店"]
  R -- "是" --> OPEN
  OPEN --> EMPTY{"一家都沒有？"}
  EMPTY -- "是" --> NULL["回傳 null<br/>呼叫端改給保底"]
  EMPTY -- "否" --> PICK["平均抽一家<br/>Math.floor(random() * n)"]
  PICK -- "餐廳" --> DISH["從菜單平均抽一道"]
  PICK -- "超商" --> COMBO["三格各平均抽一個<br/>價格區間相加"]
```

保底（沒給位置，或附近沒有能抽的店）走另一條路：

```mermaid
flowchart LR
  F["drawFallbackUniform(品類)"] --> S{"三格齊全？"}
  S -- "是" --> CB["三格各抽一個"]
  S -- "否" --> NO["items 為空、價格為 null"]
  CB --> CAT["drawCategoryUniform()<br/>從 10 個非超商類別抽一個"]
  NO --> CAT
```

亂數的呼叫順序固定：抽店一次，餐廳再抽菜一次，超商依主食、配菜、飲料各一次；保底先抽組合再抽類別。和 Java 版一樣，所以同一個種子每次都抽出同一串結果。

## 本站實作

**每一次抽取都是同一個 `pick`**，對照 Java 的 `list.get(random.nextInt(list.size()))`。`random()` 回傳 0 以上、未滿 1 的數，乘上長度再無條件捨去，就是 0 到 n-1 的整數：

```js
// projects/meal-draw/backend/core/engine.js（節錄）
var MealEngine = function (random) {
  'use strict';

  var SLOTS = MealEnums.SLOTS;                 // MAIN、SIDE、DRINK，組合的順序固定
  var FOOD = MealEnums.FOOD_CATEGORIES;        // 非超商的 10 個類別

  /** Java：list.get(random.nextInt(list.size())) */
  function pick(list) {
    return list[Math.floor(random() * list.length)];
  }
```

**超商品類依格子分組**，停用的品類在這裡就濾掉。三格都至少有一個，超商才算「能抽」：

```js
// projects/meal-draw/backend/core/engine.js（節錄）
function bySlot(items) {
  var map = {};
  SLOTS.forEach(function (s) { map[s] = []; });
  items.forEach(function (i) {
    if (i.active && map[i.slot]) map[i.slot].push(i);
  });
  return map;
}

function ready(slots) {
  return SLOTS.every(function (s) { return slots[s].length > 0; });
}
```

**遊客抽店**：先篩出能抽的店，再平均抽一家。示範資料裡 R016～R018 三家餐廳刻意沒有菜單，也沒有餐廳資料列。R016 與 R018 在 1500 公尺內，因為 `restaurantsByRef[p.ref]` 查不到，在這一步被排除；R017 離示範廣場約 2 公里，呼叫端用 `ctx.places.nearby()` 取附近的店時就不在清單裡：

```js
// projects/meal-draw/backend/core/engine.js（節錄）
function drawStoreUniform(now, lat, lng, places, restaurantsByRef, menus, convenienceItems) {
  var slots = bySlot(convenienceItems);
  var convenienceReady = ready(slots);
  var open = places.filter(function (p) {
    if (!MealPlaces.isOpenAt(p.hours, now)) return false;
    if (p.kind === 'CONVENIENCE') return convenienceReady;
    return !!restaurantsByRef[p.ref] && (menus[p.ref] || []).length > 0;
  });
  if (!open.length) return null;

  var p = pick(open);
  var distance = MealPlaces.meters(lat, lng, p.lat, p.lng);
  if (p.kind === 'CONVENIENCE') return convenienceResult(p, combo(slots), distance);
  var r = restaurantsByRef[p.ref];
  return {
    kind: 'RESTAURANT', place: p, restaurant: r, item: pick(menus[p.ref]),
    distance: distance, category: r.category
  };
}
```

營業時間判斷在 `MealPlaces.isOpenAt`（`place.js`）：每天一段時間，可以跨過午夜，距離關門不到 30 分鐘就當作不營業。

**保底**：組合與類別都平均抽，湊不出組合時只給類別：

```js
// projects/meal-draw/backend/core/engine.js（節錄）
function drawCategoryUniform() {
  return pick(FOOD);
}

function drawFallbackUniform(convenienceItems) {
  var slots = bySlot(convenienceItems);
  var items = ready(slots) ? combo(slots) : [];
  var category = drawCategoryUniform();
  return {
    category: category, items: items,
    priceMin: items.length ? sum(items, 'priceMin') : null,
    priceMax: items.length ? sum(items, 'priceMax') : null
  };
}
```

**結果識別字** `MealEngine.resultKey(result)`：餐廳是 `R001:3`，超商組合是 `C001:2,8,13`（品類編號由小到大），保底組合的店家編號是 `FALLBACK`。Java 版用它做「近期不重複」；遊客模式不存紀錄，用不到，保留下來對照 Java 的 resultKey 格式，測試會驗證格式一致。

**測試**（`tools/tests-meal/03-engine.test.mjs`）用固定種子的 `seeded()` 和自己組的小資料驗證規則：公休日、關門前 30 分鐘、跨午夜、沒有菜單的店、超商缺一格、保底類別不含超商、`random()` 回 0 時抽到第一個。另外注入一個會計數的假亂數，確認呼叫次數：餐廳 2 次，超商 4 次，保底組合齊全 4 次，缺一格只抽類別 1 次。另外拿示範資料抽多次，檢查每家能抽的店被抽到的次數落在期望值上下 25% 以內，以及同一個種子抽出同一串結果。

## Java 對照

meal-draw 的 `DrawEngine` 也不碰資料庫與 Spring，`Random` 從建構子進來。遊客抽店：

```java
// meal-draw：src/main/java/tw/mealdraw/draw/DrawEngine.java（節錄）
/** 純邏輯的抽選引擎：不碰資料庫與 Spring，隨機來源由外部注入。 */
public class DrawEngine {

    private static final List<Slot> SLOTS = List.of(Slot.MAIN, Slot.SIDE, Slot.DRINK);

    private final Random random;

    public DrawEngine(Random random) {
        this.random = random;
    }

    public Optional<DrawResult> drawStoreUniform(ZonedDateTime now, double lat, double lng, List<Place> places,
            Map<String, Restaurant> restaurantsByRef, Map<Restaurant, List<MenuItem>> menus,
            List<ConvenienceItem> convenienceItems) {
        Map<Slot, List<ConvenienceItem>> bySlot = bySlot(convenienceItems.stream().filter(ConvenienceItem::isActive).toList());
        boolean convenienceReady = SLOTS.stream().noneMatch(s -> bySlot.get(s).isEmpty());
        List<Place> open = new ArrayList<>();
        for (Place p : places) {
            if (!p.hours().isOpenAt(now)) {
                continue;
            }
            if (p.kind() == PlaceKind.CONVENIENCE) {
                if (convenienceReady) {
                    open.add(p);
                }
            } else {
                Restaurant r = restaurantsByRef.get(p.ref());
                if (r != null && !menus.getOrDefault(r, List.of()).isEmpty()) {
                    open.add(p);
                }
            }
        }
        if (open.isEmpty()) {
            return Optional.empty();
        }
        Place p = open.get(random.nextInt(open.size()));
        if (p.kind() == PlaceKind.CONVENIENCE) {
            List<ConvenienceItem> combo = new ArrayList<>();
            for (Slot s : SLOTS) {
                List<ConvenienceItem> options = bySlot.get(s);
                combo.add(options.get(random.nextInt(options.size())));
            }
            return Optional.of(convenienceResult(p, combo, Distance.meters(lat, lng, p.lat(), p.lng())));
        }
        Restaurant r = restaurantsByRef.get(p.ref());
        List<MenuItem> dishes = menus.get(r);
        MenuItem item = dishes.get(random.nextInt(dishes.size()));
        return Optional.of(new RestaurantPick(p, r, item, Distance.meters(lat, lng, p.lat(), p.lng())));
    }
```

保底與分組：

```java
// meal-draw：src/main/java/tw/mealdraw/draw/DrawEngine.java（節錄）
/** 遊客保底用：從非超商的類別平均抽一個。 */
public CategoryPick drawCategoryUniform() {
    List<Category> pool = List.of(Category.values()).stream().filter(c -> c != Category.CONVENIENCE).toList();
    return new CategoryPick(pool.get(random.nextInt(pool.size())));
}

/** 遊客的保底：組合與類別都平均抽，不看任何條件。 */
public FallbackPick drawFallbackUniform(List<ConvenienceItem> convenienceItems) {
    Map<Slot, List<ConvenienceItem>> bySlot = bySlot(convenienceItems.stream().filter(ConvenienceItem::isActive).toList());
    List<ConvenienceItem> combo = new ArrayList<>();
    if (SLOTS.stream().noneMatch(s -> bySlot.get(s).isEmpty())) {
        for (Slot s : SLOTS) {
            List<ConvenienceItem> options = bySlot.get(s);
            combo.add(options.get(random.nextInt(options.size())));
        }
    }
    return FallbackPick.of(drawCategoryUniform().category(), combo);
}

private Map<Slot, List<ConvenienceItem>> bySlot(List<ConvenienceItem> items) {
    Map<Slot, List<ConvenienceItem>> map = new EnumMap<>(Slot.class);
    for (Slot s : SLOTS) {
        map.put(s, new ArrayList<>());
    }
    for (ConvenienceItem i : items) {
        map.get(i.getSlot()).add(i);
    }
    return map;
}

private DrawResult convenienceResult(Place p, List<ConvenienceItem> combo, int distance) {
    int min = combo.stream().mapToInt(ConvenienceItem::getPriceMin).sum();
    int max = combo.stream().mapToInt(ConvenienceItem::getPriceMax).sum();
    return new ConveniencePick(p, List.copyOf(combo), min, max, distance);
}
```

結果的型別是 record，`DrawResult` 是 sealed interface，只允許餐廳與超商兩種。這裡用 `kind` 欄位區分：

```java
// meal-draw：src/main/java/tw/mealdraw/draw/DrawResult.java（節錄，省略 import）
public sealed interface DrawResult permits RestaurantPick, ConveniencePick {

    Place place();

    int distanceMeters();

    Category category();

    /** 店家 ref 加上品項編號，用來做「近期不重複」判斷。 */
    String resultKey();
}
```

```java
// meal-draw：src/main/java/tw/mealdraw/draw/FallbackPick.java（節錄）
public record FallbackPick(Category category, List<ConvenienceItem> items, Integer priceMin, Integer priceMax) {

    public static final String COMBO_REF = "FALLBACK";

    static FallbackPick of(Category category, List<ConvenienceItem> combo) {
        if (combo.isEmpty()) {
            return new FallbackPick(category, List.of(), null, null);
        }
        int min = combo.stream().mapToInt(ConvenienceItem::getPriceMin).sum();
        int max = combo.stream().mapToInt(ConvenienceItem::getPriceMax).sum();
        return new FallbackPick(category, List.copyOf(combo), min, max);
    }
}
```

```java
// meal-draw：src/main/java/tw/mealdraw/draw/ConveniencePick.java（節錄）
static String comboKey(String ref, List<ConvenienceItem> items) {
    return ref + ":" + items.stream().map(ConvenienceItem::getId).sorted()
            .map(String::valueOf).collect(Collectors.joining(","));
}
```

Java 測試也是固定種子 `new Random(42)`，直接 new 引擎，不啟動 Spring：

```java
// meal-draw：src/test/java/tw/mealdraw/draw/DrawEngineTest.java（節錄）
@Test
void guestUniform_skipsClosedAndMenuless() {
    OpeningHours closed = OpeningHours.parse("09:00-21:00", EnumSet.allOf(DayOfWeek.class));
    Restaurant r = restaurant("R1", Category.RICE, closed, true);
    dish(r, 100, Portion.MEDIUM, Set.of(), false);
    openRestaurant("R2", Category.NOODLE); // 沒有菜單
    assertThat(engine.drawStoreUniform(NOON, 25.0, 121.5, places, restaurants, menus, convenience)).isEmpty();
}
```

## 概念對照

| 本站 | meal-draw（Java） | 說明 |
|---|---|---|
| `MealEngine(random)` | `new DrawEngine(random)` | 亂數從外面注入，引擎本身沒有狀態 |
| `Math.floor(random() * n)` | `random.nextInt(n)` | 0 到 n-1 的整數 |
| 測試的 `seeded(42)`（mulberry32） | `new Random(42)` | 固定種子，結果可重現；兩邊演算法不同，抽出的數字不會一樣 |
| 回傳 `null` | `Optional.empty()` | 附近沒有能抽的店，由呼叫端改給保底 |
| `kind: 'RESTAURANT'`／`'CONVENIENCE'` | `sealed interface DrawResult` + record | 區分結果種類 |
| 保底物件 `{category, items, priceMin, priceMax}` | `record FallbackPick` | 湊不出組合時價格為 `null`（Java 用 `Integer`） |
| `bySlot()` 回傳物件 | `EnumMap<Slot, List<…>>` | 依格子分組，順序照 `SLOTS` |
| `MealPlaces.isOpenAt(p.hours, now)` | `p.hours().isOpenAt(now)` | 營業時間，含跨午夜與關門前 30 分鐘 |
| `MealPlaces.meters()` | `Distance.meters()` | haversine 距離，四捨五入成公尺 |
| `MealEngine.resultKey()` | `DrawResult.resultKey()`、`comboKey()` | 結果識別字 |
| 沒搬 | `drawStore`、`drawCategory`、`weightedPick`、`findCombo`、`drawFallback`、`hasDrawableStore`、`dishAllowed`、`portionWeight` 等會員用的方法 | 會員用的加權、份量偏好、預算、不吃的東西、近期不重複 |

## 面試重點

- **為什麼引擎要做成純邏輯？** 抽選規則（營業時間、能不能抽、平均分布）不需要資料庫。把資料讀取留在呼叫端，引擎只收清單、回結果，測試時直接 new 一個、餵小資料就能驗，Java 版的 `DrawEngineTest` 也不用啟動 Spring。搬到瀏覽器時整支照著翻，只換掉 `Random` 和集合型別。
- **亂數怎麼測？** 注入固定種子，同一個種子保證同一串結果；要驗特定分支時直接注入 `() => 0` 這種假亂數，確定抽到第一個。分布則是抽很多次再看每家的次數，門檻給寬一點，避免換了亂數演算法就誤報。
- **「平均」是平均什麼？** 遊客模式是先平均抽店，再從那家的菜單平均抽菜，所以菜色多的店，每道菜被抽到的機會反而比較小。這是 Java 版的規則，部落格版照搬。會員模式才依問卷比重加權。
- **超商為什麼要三格齊全？** 超商的結果是一組主食、配菜、飲料。任何一格的品類全被停用，就湊不出組合，那就乾脆不把超商放進候選，免得抽到一半才發現給不出結果。保底組合也是同一條規則，湊不出來就只給類別。
- **可追問**：「Java 的 `nextInt(n)` 和 `Math.floor(Math.random() * n)` 一樣嗎？」用途一樣，都是 0 到 n-1；但 `nextInt` 內部用拒絕取樣避免偏差，浮點數乘法在 n 很大時理論上會有極小的偏差。這裡的清單都很短，實際上看不出差別。
