# 商品瀏覽、搜尋與分類

商品清單由 `shopInfo` 一次取得，搜尋與分類在前端完成。這個做法只適合商品數量少的情境，下面也說明數量變大時要怎麼改。

## 流程

```mermaid
sequenceDiagram
  participant UI as 前端
  participant Svc as shopInfo
  participant Repo as products 表
  UI->>Svc: {action:"shopInfo"}
  Svc->>Repo: list('products')
  Repo-->>Svc: 全部商品
  Svc->>Svc: 過濾 active=true，Entity → DTO
  Svc-->>UI: {products, categories, shipping}
  Note over UI: 搜尋框、分類標籤<br/>都在前端即時過濾，不再打 API
```

## 本站實作

後端只回傳上架商品，並把資料轉成對外格式：

```js
// backend/core/modules/catalog.js
ctx.productView = function (p) {
  return {
    id: p.id, name: p.name, category: p.category, origin: p.origin, unit: p.unit,
    price: Number(p.price), stock: Number(p.stock),     // Sheets 讀出來可能是字串，統一轉型
    emoji: p.emoji, color: p.color, description: p.description, active: ctx.bool(p.active)
  };
};

ctx.route('shopInfo', 'public', function () {
  var products = ctx.repo.list('products')
    .filter(function (p) { return ctx.bool(p.active); })    // 下架商品不出現
    .map(ctx.productView);
  ...
});
```

前端過濾：

```js
// projects/shop/js/ui-catalog.js
var list = state.products.filter(function (p) {
  if (currentCat && p.category !== currentCat) return false;
  return !q || (p.name + p.category + p.origin + p.description).toLowerCase().indexOf(q) >= 0;
});
```

庫存顯示分三段：`0` 顯示缺貨並停用按鈕、`1～5` 顯示「僅剩 N 件」、其餘顯示現貨。所有輸出到畫面的字串都經過 `UI.esc()` 跳脫，避免 XSS。

## Java 對照

商品多的時候，搜尋應該交給後端，並且要分頁：

```java
// 查詢條件
public record ProductQuery(String keyword, String category) {}

@GetMapping("/api/products")
public Page<ProductDto> search(ProductQuery q,
                               @PageableDefault(size = 20, sort = "id") Pageable pageable) {
    return productService.search(q, pageable);
}
```

```java
// 用 Specification 動態組查詢條件
public class ProductSpecs {
    public static Specification<Product> active() {
        return (root, query, cb) -> cb.isTrue(root.get("active"));
    }
    public static Specification<Product> keyword(String kw) {
        return (root, query, cb) -> kw == null || kw.isBlank() ? null
                : cb.like(cb.lower(root.get("name")), "%" + kw.toLowerCase() + "%");
    }
    public static Specification<Product> category(String c) {
        return (root, query, cb) -> c == null ? null : cb.equal(root.get("category"), c);
    }
}

@Transactional(readOnly = true)
public Page<ProductDto> search(ProductQuery q, Pageable pageable) {
    var spec = Specification.where(ProductSpecs.active())
            .and(ProductSpecs.keyword(q.keyword()))
            .and(ProductSpecs.category(q.category()));
    return productRepository.findAll(spec, pageable).map(ProductDto::from);
}
```

```java
// Entity → DTO：用 record 定義對外欄位
public record ProductDto(String id, String name, String category, int price, int stock) {
    public static ProductDto from(Product p) {
        return new ProductDto(p.getId(), p.getName(), p.getCategory(), p.getPrice(), p.getStock());
    }
}
```

熱門商品列表可加快取：

```java
@Cacheable(cacheNames = "products", key = "'active'")
public List<ProductDto> activeProducts() { ... }

@CacheEvict(cacheNames = "products", allEntries = true)   // 後台修改商品時清除
public void saveProduct(ProductForm form) { ... }
```

## 概念對照

| 本站 | Java / Spring | 適用情境 |
|---|---|---|
| 一次回傳全部、前端過濾 | `findAll()` | 商品少（幾十筆），省 API 次數 |
| （未實作） | `Pageable` + `Page<T>` | 商品多，必須分頁 |
| `filter` 關鍵字 | `Specification` / QueryDSL / `LIKE` | 動態查詢條件 |
| （未實作） | Elasticsearch / 全文檢索 | 中文斷詞、相關性排序 |
| `productView()` | DTO / `record` | 隱藏內部欄位 |
| `ctx.bool(p.active)` 軟下架 | `@Where(clause="active = true")` 或查詢條件 | 保留歷史訂單關聯 |
| （未實作） | `@Cacheable` + Redis | 讀多寫少的資料 |

## 面試重點

- **什麼時候前端過濾、什麼時候後端查詢？** 資料量小且變動不頻繁時，一次載入可以減少請求數，搜尋也即時。資料量一大，傳輸量、記憶體與首屏時間都會出問題，就必須改後端分頁。
- **`LIKE '%keyword%'` 的問題**：前綴是萬用字元時用不到索引，資料量大會全表掃描。可以改用全文索引或搜尋引擎。
- **為什麼要 DTO？** 避免把內部欄位（成本價、供應商）意外輸出，也讓資料庫結構變動時不影響 API 合約。
- **快取的一致性**：後台修改商品後要清快取，否則前台看到舊價格。下單時一律以資料庫價格為準，不能信任快取或前端傳來的價格。
