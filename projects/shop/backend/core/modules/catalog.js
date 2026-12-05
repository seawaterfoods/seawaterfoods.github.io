/**
 * 商品目錄模組
 *
 * shopInfo（public）：回傳上架商品、分類與運費規則。
 * 商品量少，一次回傳讓前端做搜尋與篩選；量大時應改成伺服器端分頁查詢。
 *
 * Java 對照：
 *   @GetMapping("/api/products") Page<ProductDto> list(@ModelAttribute ProductQuery q, Pageable pageable)
 */
var ShopModules = ShopModules || [];
ShopModules.push(function (ctx) {
  ctx.onSeed(function (data) {
    var now = ctx.nowText();
    data.products = ShopSeed.products.map(function (p) {
      var row = {};
      Object.keys(p).forEach(function (k) { row[k] = p[k]; });
      row.active = true;
      row.updated_at = now;
      return row;
    });
  });

  /** 對外輸出的商品欄位（不把內部欄位直接丟出去，Java：Entity → DTO） */
  ctx.productView = function (p) {
    return {
      id: p.id, name: p.name, category: p.category, origin: p.origin, unit: p.unit,
      price: Number(p.price), stock: Number(p.stock), emoji: p.emoji, color: p.color,
      description: p.description, active: ctx.bool(p.active)
    };
  };

  ctx.route('shopInfo', 'public', function () {
    var products = ctx.repo.list('products')
      .filter(function (p) { return ctx.bool(p.active); })
      .map(ctx.productView);
    var categories = [];
    products.forEach(function (p) { if (categories.indexOf(p.category) < 0) categories.push(p.category); });
    return {
      storeName: ctx.config.storeName,
      products: products,
      categories: categories,
      shipping: { fee: ctx.config.shippingFee, freeThreshold: ctx.config.freeShipping }
    };
  });
});
