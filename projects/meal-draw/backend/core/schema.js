/**
 * 資料表定義（欄位清單 + 主鍵）。Demo 模式存在 localStorage 的 JSON；
 * 欄位刻意都是純值（集合用逗號字串），之後要放進 Google Sheets 也不用改核心。
 *
 * 部落格版只有遊客模式，只有我們自己整理的店家資料三張表，不存任何使用者資料。
 * 店名與店的座標也不進資料表：餐廳只存店家來源的外部編號 ref，顯示時才向來源查。
 *
 * Java 對照：@Entity Restaurant、MenuItem、ConvenienceItem（JPA + H2）。
 *           Java 版另有 AppUser、Preference、DrawRecord、PendingMenu、MenuReport，屬於會員功能，這裡沒做。
 */
var MealSchema = {
  restaurants: ['ref', 'category', 'dine_in', 'takeout', 'curated_on', 'guessed'],
  menu_items: ['id', 'ref', 'name', 'price', 'portion', 'tags', 'vegan', 'source'],
  convenience_items: ['id', 'name', 'slot', 'price_min', 'price_max', 'tags', 'vegan', 'curated_on', 'active']
};

var MealKeys = {
  restaurants: 'ref', menu_items: 'id', convenience_items: 'id'
};
