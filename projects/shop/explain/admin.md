# 後台：訂單流轉與商品管理

用「🧰 管理員」一鍵登入後，右上角會出現「🧰 後台」。進入後先看到「📊 總覽」儀表板（見「總覽儀表板」說明），另外可以依狀態機推進訂單、新增修改與下架商品、查看寄信紀錄、重置示範資料，以及做併發下單測試。

所有後台 API 都以 `admin` 權限註冊，一般會員就算直接呼叫 API 也會得到 403。

## 流程

```mermaid
sequenceDiagram
  participant A as 管理員
  participant UI as 後台頁面
  participant S as adminSetStatus
  participant O as transitionOrder
  participant N as notify 模組
  A->>UI: 點「→ 已出貨」
  UI->>S: {order_id, status:"已出貨", token}
  S->>S: 路由檢查 role = admin
  S->>O: transitionOrder(id, "已出貨", {type:"admin"})
  O->>O: 鎖內檢查狀態機、寫 history
  O-->>S: 新的訂單
  O->>N: 發布 order:status
  N->>N: 寫 outbox、寄出貨通知信
  S-->>UI: {order}
  UI->>UI: 依 order.next 重新顯示可用按鈕
```

商品的生命週期：

```mermaid
stateDiagram-v2
  [*] --> 上架: 新增商品
  上架 --> 上架: 修改價格、庫存
  上架 --> 已下架: 下架（軟刪除）
  已下架 --> 上架: 編輯時勾選「上架」
```

## 本站實作

後台按鈕不寫死，而是依後端回傳的 `next` 產生：

```js
// js/ui-admin.js
var actions = o.next.map(function (st) {
  return '<button data-set-status="' + st + '">→ ' + st + '</button>';
});
```

所以狀態規則只存在後端一處，前端不會和後端不一致。

商品儲存（`backend/core/modules/admin.js`）：

```js
ctx.route('adminSaveProduct', 'admin', function (req) {
  var data = {
    name: ctx.text(p.name, '品名', { max: 40 }),
    price: ctx.int(p.price, '價格', 1, 100000),
    stock: ctx.int(p.stock, '庫存', 0, 9999),
    color: ctx.text(p.color, '顏色', { pattern: /^#[0-9a-fA-F]{6}$/ }),   // 會被放進 style，必須驗證格式
    ...
  };
  return ctx.withLock(function () {
    if (p.id) return { product: ctx.repo.update('products', 'id', p.id, data) };
    data.id = 下一個編號;
    ctx.repo.insert('products', data);
  });
});
```

下架用軟刪除：

```js
ctx.route('adminDeleteProduct', 'admin', function (req) {
  ctx.repo.update('products', 'id', id, { active: false });   // 不真的刪除
});
```

訂單明細在下單時就複製了品名與單價（`order_items.name`、`price`），所以商品改價或下架，歷史訂單仍然正確。

統計（訂單數、已收款營收、各狀態數量、低庫存提醒）在 `adminOrders` 裡即時計算。

**Live 模式唯讀**：Live 的示範管理員（`demo-admin`）看得到總覽、訂單、商品、客服對話與 AI 追蹤，但姓名只留第一個字、手機遮罩、地址與 Email 不回傳，客服對話與追蹤裡的手機、Email 也會遮罩；改訂單狀態、編輯或下架商品、回覆客服、重置資料都會被後端以 `admin-write` 擋下。完整操作請用 Demo 模式。

## Java 對照

```java
@RestController
@RequestMapping("/api/admin")
@PreAuthorize("hasRole('ADMIN')")
@RequiredArgsConstructor
public class AdminController {
    private final OrderService orderService;
    private final ProductService productService;

    @GetMapping("/orders")
    public Page<AdminOrderDto> orders(@RequestParam(required = false) OrderStatus status,
                                      @RequestParam(required = false) String q, Pageable pageable) {
        return orderService.search(status, q, pageable);
    }

    @PatchMapping("/orders/{orderId}/status")
    public OrderDto setStatus(@PathVariable String orderId, @Valid @RequestBody StatusChange req,
                              @AuthenticationPrincipal Jwt admin) {
        return orderService.transition(orderId, req.status(), Actor.admin(admin.getClaim("name")), req.note());
    }

    @PostMapping("/products")
    public ProductDto create(@Valid @RequestBody ProductForm form) { return productService.create(form); }

    @PutMapping("/products/{id}")
    public ProductDto update(@PathVariable String id, @Valid @RequestBody ProductForm form) {
        return productService.update(id, form);
    }

    @DeleteMapping("/products/{id}")
    public void deactivate(@PathVariable String id) { productService.deactivate(id); }
}

public record ProductForm(
        @NotBlank @Size(max = 40) String name,
        @NotBlank String category,
        @Min(1) @Max(100_000) int price,
        @Min(0) @Max(9_999) int stock,
        @Pattern(regexp = "^#[0-9a-fA-F]{6}$") String color,
        @Size(max = 300) String description,
        boolean active) {}
```

軟刪除可以交給 Hibernate：

```java
@Entity
@SQLDelete(sql = "UPDATE product SET active = false WHERE id = ?")
@SQLRestriction("active = true")             // Hibernate 6.3+，查詢自動排除已下架
public class Product { ... }
```

後台操作的稽核紀錄可以用 Spring Data Envers 或 AOP 記錄「誰、何時、改了什麼」：

```java
@Audited                                      // Hibernate Envers：自動保存每次修改的版本
public class Product { ... }
```

## 概念對照

| 本站 | Java / Spring | 說明 |
|---|---|---|
| `ctx.route('admin…', 'admin')` | `@PreAuthorize("hasRole('ADMIN')")` | 整個後台需要管理員 |
| 依 `order.next` 顯示按鈕 | `status.next()` 回傳給前端 | 規則只在後端 |
| `ctx.int()` / `ctx.text()` | `@Valid` + Bean Validation | 後台輸入一樣要驗證 |
| `active: false` | `@SQLDelete` + `@SQLRestriction` | 軟刪除 |
| `order_items` 複製品名單價 | 訂單明細快照 | 商品變動不影響歷史 |
| `history` 記錄操作者 | Envers / AOP 稽核 | 誰做了什麼 |
| 即時計算統計 | SQL `GROUP BY` / 報表批次 / 物化檢視 | 量大時要預先彙總 |

## 面試重點

- **後台也要做輸入驗證**：管理員帳號也可能被盜，或管理員輸入錯誤。例如顏色欄位會被放進 `style` 屬性，不驗證就有 XSS 風險。
- **為什麼軟刪除？** 訂單、報表都會參照商品，硬刪除會造成外鍵錯誤或歷史資料缺漏。代價是查詢都要記得加 `active = true`，所以常用框架層級的過濾。
- **訂單明細要存快照**：品名、單價、折扣都要在下單當下複製，不能只存商品 ID 再去查，否則商品改價後舊訂單金額就對不上。
- **後台統計的效能**：本站每次都掃全部訂單，資料多時應改成 SQL 彙總、快取，或用排程產生日報表。處理方式是先找出查詢瓶頸，再決定要重整資料結構、加索引還是預先計算。
