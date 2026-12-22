# 保底結果：沒位置或附近沒店

有兩種情況抽不到附近的店：使用者沒給位置，或給了位置但 1500 公尺內沒有營業中、能抽的店。這時候 `guestDraw` 不回錯誤，而是給一張保底籤：一組不綁門市的超商組合（主食、配菜、飲料，附價格區間），加上一個非超商的食物類別，讓人自己二選一，籤紙上方的 `tip` 說明為什麼是保底。

這是 meal-draw 設計文件 5.5 節在 2026-12-19 改定的規則，取代原本「沒有定位只抽類別」。

## 流程

```mermaid
flowchart TB
  A["guestDraw"] --> L{"有 lat、lng？"}
  L -- "沒有" --> T1["tip：沒有提供位置……"]
  L -- "有" --> S["drawStoreUniform"]
  S -- "抽到店" --> OK["餐廳或超商的籤"]
  S -- "null" --> T2["tip：附近目前沒有營業中的店……"]
  T1 --> F["drawFallbackUniform(啟用中的品類)"]
  T2 --> F
  F --> C{"主食、配菜、飲料<br/>三格都有品類？"}
  C -- "是" --> BOTH["超商組合 + 一個類別<br/>priceRange 是三格加總"]
  C -- "否" --> CAT["只給類別<br/>items 為空、priceRange 為 null"]
```

在頁面上試：

| 怎麼做 | 會看到 |
|---|---|
| 選 🚫 不給位置，搖一支籤 | 「沒有提供位置，先給你超商組合或一個類別；開啟定位或選示範地點可以抽附近的店」 |
| 選 🧭 用我的位置，允許定位 | 你附近沒有這些虛構店家，所以是「附近目前沒有營業中的店，先給你超商組合或一個類別」 |
| 選 📍 示範廣場，用 🕒 示範時鐘撥到凌晨 3:00 | 不是保底：示範廣場附近有 24 小時超商，凌晨只會抽到超商 |

## 本站實作

兩句提示照抄 Java 的 `FallbackPick`（`projects/meal-draw/backend/core/modules/guest.js`，節錄）：

```js
var TIP_NO_LOCATION = '沒有提供位置，先給你超商組合或一個類別；開啟定位或選示範地點可以抽附近的店';
var TIP_NO_STORE = '附近目前沒有營業中的店，先給你超商組合或一個類別';
```

組合與類別由引擎抽（見「抽選引擎」那篇的 `drawFallbackUniform`），這裡把它整理成結果卡：

```js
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
```

日期存成 `'YYYY-MM-DD'` 字串，字串比大小就是日期先後，不用轉成 `Date`。

回應長這樣（品項與類別每次不同）：

```json
{
  "id": null, "kind": "FALLBACK", "category": "NOODLE", "categoryLabel": "麵食",
  "storeName": null, "distanceMeters": null, "closesAt": null, "dineIn": null, "takeout": null,
  "items": ["微波滷肉飯", "沙拉", "無糖綠茶"], "price": null, "priceRange": "120~170",
  "curatedOn": "2026-12-22", "tip": "沒有提供位置，先給你超商組合或一個類別；開啟定位或選示範地點可以抽附近的店",
  "menuNote": null, "ok": true
}
```

**籤紙**（`js/ui-draw.js`）：保底的印章寫「保底」，最上面是 `tip`，接著是超商組合與價格區間，中間一行「或者」，下面是「去吃麵食」這類的類別。`items` 是空的時候只顯示類別。

**測試**（`tools/tests-meal/04-guest.test.mjs`）：兩種 tip、保底的每個欄位、價格區間等於三格加總、整理日期取最晚的品類、停用整個飲料格之後只給類別。

## Java 對照

```java
// meal-draw：src/main/java/tw/mealdraw/draw/FallbackPick.java
/**
 * 保底結果：沒有定位或附近沒有能抽的店時，給一組不綁門市的超商組合和一個非超商的類別，讓使用者自己挑。
 * 條件嚴到湊不出組合時 items 為空，價格為 null。
 */
public record FallbackPick(Category category, List<ConvenienceItem> items, Integer priceMin, Integer priceMax) {

    public static final String COMBO_REF = "FALLBACK";
    public static final String TIP_NO_LOCATION = "沒有提供位置，先給你超商組合或一個類別；開啟定位或選示範地點可以抽附近的店";
    public static final String TIP_NO_STORE = "附近目前沒有營業中的店，先給你超商組合或一個類別";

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
// meal-draw：src/main/java/tw/mealdraw/draw/DrawResponse.java（節錄）
/** 保底結果卡。訪客沒有紀錄，id 傳 null。 */
public static DrawResponse fallback(Long id, FallbackPick f, String tip) {
    Category c = f.category();
    return new DrawResponse(id, "FALLBACK", c.name(), c.label(), null, null, null, null, null,
            f.items().stream().map(ConvenienceItem::getName).toList(), null,
            f.priceMin() == null ? null : f.priceMin() + "~" + f.priceMax(),
            f.items().stream().map(ConvenienceItem::getCuratedOn).max(Comparator.naturalOrder()).orElse(null),
            tip, null, null);
}
```

```java
// meal-draw：src/test/java/tw/mealdraw/guest/GuestApiTest.java（節錄）
@Test
void guest_withoutLocation_fallback() throws Exception {
    guest(null).andExpect(status().isOk())
            .andExpect(jsonPath("$.kind").value("FALLBACK"))
            .andExpect(jsonPath("$.items.length()").value(3))
            .andExpect(jsonPath("$.category").value(Matchers.not("CONVENIENCE")))
            .andExpect(jsonPath("$.tip").value(Matchers.containsString("沒有提供位置")))
            .andExpect(jsonPath("$.storeName").value(Matchers.nullValue()));
}

@Test
void guest_nothingNearby_fallback() throws Exception {
    guest(FAR_AWAY).andExpect(status().isOk())
            .andExpect(jsonPath("$.kind").value("FALLBACK"))
            .andExpect(jsonPath("$.tip").value(Matchers.containsString("附近目前沒有營業中的店")));
}
```

## 概念對照

| 本站 | meal-draw（Java） | 說明 |
|---|---|---|
| `TIP_NO_LOCATION`、`TIP_NO_STORE` | `FallbackPick` 的兩個常數 | 文字相同 |
| `fallbackResponse(f, tip)` | `DrawResponse.fallback(null, f, tip)` | 保底結果卡 |
| `priceMin == null ? null : min + '~' + max` | 同一個三元運算 | 湊不出組合時價格為 `null` |
| `latestCurated(items)` | `max(Comparator.naturalOrder())` | 組合裡最晚的整理日期 |
| 日期字串比大小 | `LocalDate` 比較 | `'YYYY-MM-DD'` 的字典序就是日期順序 |
| 遊客的類別平均抽 | 會員的類別依問卷比重抽 | 部落格版沒有會員 |

Java 版的會員也會拿到保底，規則多幾條：組合遵守不吃的東西、全素、預算，避開今天抽過的同一組；保底結果照樣算進每日上限，也能按「就吃這個」。範圍內有店、只是全被會員的條件濾掉時，回 422 `NO_CANDIDATE` 請使用者放寬條件，而不是保底。這些部落格版都沒有。

## 面試重點

- **為什麼沒位置不回錯誤？** 使用者拒絕定位不是錯誤，是正常的選擇。回 400 或 422 只會讓畫面出現一個紅框，使用者還是不知道要吃什麼。給一組超商組合（哪一家都買得到）加一個類別，至少有兩個能直接拿去用的答案。
- **保底和「條件太嚴」怎麼分？** 看是誰造成的。附近根本沒有營業中的店，是環境造成的，給保底；會員的預算或不吃的東西把店全濾掉，是條件造成的，回 422 請他放寬。遊客沒有條件，所以只有前一種。
- **為什麼 `tip` 放在回應裡，不在前端判斷？** 只有後端知道是哪一種情況。前端只看到 `kind: 'FALLBACK'`，分不出是沒位置還是附近沒店。把原因放進回應，前端照著顯示就好。
- **可追問**：「三格少一格時為什麼不給兩樣？」超商組合的定義是主食、配菜、飲料各一，少一格就不是一餐。湊不出來就只給類別，`items` 為空、價格為 `null`，籤紙也只顯示類別。
