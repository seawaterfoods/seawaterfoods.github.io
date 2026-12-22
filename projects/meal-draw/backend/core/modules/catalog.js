/**
 * 我們自己的店家資料：餐廳（類別、內用外帶、菜單整理日期）、菜單、超商通用品類。
 * 把資料表的列轉成抽選引擎用的物件（數字、布林、陣列），抽選、遊客、管理頁共用。
 *
 * Java 對照：Restaurant、MenuItem、ConvenienceItem 實體 + MenuLoader + DemoCatalog。
 */
var MealModules = MealModules || [];
MealModules.push(function (ctx) {
  function restaurant(r) {
    return {
      ref: String(r.ref), category: String(r.category), dineIn: ctx.bool(r.dine_in), takeout: ctx.bool(r.takeout),
      curatedOn: r.curated_on ? String(r.curated_on) : null, guessed: ctx.bool(r.guessed)
    };
  }
  function menuItem(m) {
    return {
      id: Number(m.id), ref: String(m.ref), name: String(m.name), price: Number(m.price), portion: String(m.portion),
      tags: ctx.list(m.tags), vegan: ctx.bool(m.vegan), source: String(m.source || 'CURATED')
    };
  }
  function convenienceItem(c) {
    return {
      id: Number(c.id), name: String(c.name), slot: String(c.slot), priceMin: Number(c.price_min),
      priceMax: Number(c.price_max), tags: ctx.list(c.tags), vegan: ctx.bool(c.vegan),
      curatedOn: c.curated_on ? String(c.curated_on) : null, active: ctx.bool(c.active)
    };
  }

  ctx.catalog = {
    restaurant: restaurant,
    menuItem: menuItem,
    convenienceItem: convenienceItem,

    /** 指定外部編號中，我們有資料的餐廳：{ref: restaurant} */
    restaurantsByRef: function (refs) {
      var want = {};
      refs.forEach(function (r) { want[r] = true; });
      var out = {};
      ctx.repo.list('restaurants').forEach(function (r) {
        if (want[String(r.ref)]) out[String(r.ref)] = restaurant(r);
      });
      return out;
    },
    /** 這些餐廳的菜單：{ref: [menuItem]} */
    menus: function (restaurantsByRef) {
      var out = {};
      ctx.repo.list('menu_items').forEach(function (m) {
        var ref = String(m.ref);
        if (restaurantsByRef[ref]) (out[ref] = out[ref] || []).push(menuItem(m));
      });
      return out;
    },
    activeConvenience: function () {
      return ctx.repo.list('convenience_items').map(convenienceItem).filter(function (c) { return c.active; });
    }
  };

  ctx.onSeed(function (data) {
    var today = ctx.today();
    var itemId = 0;
    MealSeed.restaurants.forEach(function (r) {
      data.restaurants.push({ ref: r[0], category: r[1], dine_in: r[2], takeout: r[3], curated_on: today, guessed: false });
      r[4].forEach(function (m) {
        data.menu_items.push({
          id: ++itemId, ref: r[0], name: m[0], price: m[1], portion: m[2], tags: m[3].join(','),
          vegan: m[4], source: 'CURATED'
        });
      });
    });
    MealSeed.convenienceItems.forEach(function (c, i) {
      data.convenience_items.push({
        id: i + 1, name: c[0], slot: c[1], price_min: c[2], price_max: c[3], tags: c[4].join(','),
        vegan: c[5], curated_on: today, active: true
      });
    });
  });
});
