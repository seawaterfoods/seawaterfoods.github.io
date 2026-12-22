/**
 * 資料表定義（欄位清單 + 主鍵）。Demo 模式存在 localStorage 的 JSON；
 * 欄位刻意都是純值（集合用逗號字串、物件用 JSON 字串），之後要放進 Google Sheets 也不用改核心。
 *
 * 不存的資料：店名、店的座標、使用者座標、健康資料。抽選紀錄只存店的外部編號 ref，
 * 歷史紀錄讀取時才向店家來源查店名。
 *
 * Java 對照：@Entity AppUser、Preference、Restaurant、MenuItem、ConvenienceItem、DrawRecord、
 *           PendingMenu、MenuReport（JPA + H2）。
 */
var MealSchema = {
  users: ['id', 'username', 'role', 'pass_salt', 'pass_hash'],
  // 每位使用者一筆。questionnaire 與各類別的 Map 都存 JSON 字串
  preferences: ['user_id', 'questionnaire', 'base', 'adjust', 'skip', 'lowered_at', 'declined_on',
    'pending_type', 'pending_category'],
  restaurants: ['ref', 'category', 'dine_in', 'takeout', 'curated_on', 'guessed'],
  menu_items: ['id', 'ref', 'name', 'price', 'portion', 'tags', 'vegan', 'source'],
  convenience_items: ['id', 'name', 'slot', 'price_min', 'price_max', 'tags', 'vegan', 'curated_on', 'active'],
  // summary：只有我們自己的資料（菜名或品類、價格），沒有店名與座標
  draws: ['id', 'user_id', 'created_at', 'store_ref', 'result_key', 'category', 'status', 'accepted_at', 'summary'],
  pending_menus: ['ref', 'first_seen', 'last_seen', 'seen_count', 'status'],
  menu_reports: ['id', 'draw_id', 'user_id', 'ref', 'name', 'name_key', 'price', 'created_at']
};

var MealKeys = {
  users: 'id', preferences: 'user_id', restaurants: 'ref', menu_items: 'id', convenience_items: 'id',
  draws: 'id', pending_menus: 'ref', menu_reports: 'id'
};
