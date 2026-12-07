# Browsing, search and categories

`shopInfo` returns the whole product list at once, and search and category filters run in the frontend. That only suits a small catalog; below is how to change it as the catalog grows.

## Flow

```mermaid
sequenceDiagram
  participant UI as Frontend
  participant Svc as shopInfo
  participant Repo as products table
  UI->>Svc: {action:"shopInfo"}
  Svc->>Repo: list('products')
  Repo-->>Svc: all products
  Svc->>Svc: keep active=true, Entity → DTO
  Svc-->>UI: {products, categories, shipping}
  Note over UI: The search box and category chips<br/>filter instantly in the frontend, no more API calls
```

## Implementation

The backend returns only listed products, converted to the public shape:

```js
// backend/core/modules/catalog.js
ctx.productView = function (p) {
  return {
    id: p.id, name: p.name, category: p.category, origin: p.origin, unit: p.unit,
    price: Number(p.price), stock: Number(p.stock),     // Sheets may return strings, so convert
    emoji: p.emoji, color: p.color, description: p.description, active: ctx.bool(p.active)
  };
};

ctx.route('shopInfo', 'public', function () {
  var products = ctx.repo.list('products')
    .filter(function (p) { return ctx.bool(p.active); })    // unlisted products are hidden
    .map(ctx.productView);
  ...
});
```

Frontend filtering:

```js
// projects/shop/js/ui-catalog.js
var list = state.products.filter(function (p) {
  if (currentCat && p.category !== currentCat) return false;
  return !q || (p.name + p.category + p.origin + p.description).toLowerCase().indexOf(q) >= 0;
});
```

Stock has three states: `0` shows "out of stock" and disables the button, `1–5` shows "only N left", anything else shows in stock. Every string written to the page goes through `UI.esc()` to prevent XSS.

## Java Equivalent

With a large catalog, search belongs on the backend, with paging:

```java
// Query parameters
public record ProductQuery(String keyword, String category) {}

@GetMapping("/api/products")
public Page<ProductDto> search(ProductQuery q,
                               @PageableDefault(size = 20, sort = "id") Pageable pageable) {
    return productService.search(q, pageable);
}
```

```java
// Build query conditions dynamically with Specification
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
// Entity → DTO: a record defines the public fields
public record ProductDto(String id, String name, String category, int price, int stock) {
    public static ProductDto from(Product p) {
        return new ProductDto(p.getId(), p.getName(), p.getCategory(), p.getPrice(), p.getStock());
    }
}
```

Popular lists can be cached:

```java
@Cacheable(cacheNames = "products", key = "'active'")
public List<ProductDto> activeProducts() { ... }

@CacheEvict(cacheNames = "products", allEntries = true)   // clear when an admin edits a product
public void saveProduct(ProductForm form) { ... }
```

## Concept Mapping

| This site | Java / Spring | When to use |
|---|---|---|
| Return everything, filter in the frontend | `findAll()` | Small catalog (dozens of items), fewer API calls |
| (not implemented) | `Pageable` + `Page<T>` | Large catalog, paging required |
| `filter` by keyword | `Specification` / QueryDSL / `LIKE` | Dynamic query conditions |
| (not implemented) | Elasticsearch / full-text search | Chinese word segmentation, relevance ranking |
| `productView()` | DTO / `record` | Hide internal fields |
| `ctx.bool(p.active)` soft unlisting | `@Where(clause="active = true")` or a query condition | Keeps links from past orders |
| (not implemented) | `@Cacheable` + Redis | Read-heavy, rarely changing data |

## Interview Points

- **When to filter in the frontend vs. query the backend?** With little data that rarely changes, loading it once saves requests and makes search instant. As data grows, payload size, memory and first paint all suffer, and you need backend paging.
- **The problem with `LIKE '%keyword%'`:** a leading wildcard can't use an index, so large tables get full scans. Use a full-text index or a search engine.
- **Why DTOs?** They prevent leaking internal fields (cost price, supplier) and keep the API contract stable when the database changes.
- **Cache consistency:** clear the cache when an admin edits a product, or the store shows old prices. Placing an order always uses the database price, never a cached or client-supplied one.
