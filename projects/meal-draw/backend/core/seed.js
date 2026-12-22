/**
 * 示範資料：全部虛構，不含真實店家、品牌或客戶。從 meal-draw 的 demo-data.yml 轉來。
 *
 * - places：「店家來源」的資料（店名、座標、營業時間），只給 MealPlaces 讀，不寫進資料表。
 *   之後接 Google 時，ref 就是 place_id；依條款店名、座標不能長期保存，所以設計上每次都向來源取。
 *   格式：[ref, 店名, 類型, 緯度, 經度, 營業時間, 公休日]
 *   營業時間 HH:mm-HH:mm（關門時間小於開門時間代表跨過午夜）或 ALWAYS，以台北時間計。
 * - restaurants：我們自己整理的餐廳與菜單，seed 時寫進 restaurants、menu_items。
 *   格式：[ref, 類別, 可內用, 可外帶, [[菜名, 價格, 份量, 不吃標籤, 全素], ...]]
 *   R016～R018 刻意沒有菜單：抽選時會被記進待補菜單，再依店名推測。
 * - convenienceItems：所有超商共用的通用品類，價格是區間。
 *   格式：[品類, 格子, 價格下限, 價格上限, 不吃標籤, 全素]
 *
 * Java 對照：src/main/resources/demo-data.yml + DemoCatalog（ApplicationRunner）+ DemoAccounts。
 */
var MealSeed = {
  location: { name: '示範廣場', lat: 25.033, lng: 121.5654 },

  /** 示範帳號（虛構）。密碼公開在登入畫面上，資料只存在自己的瀏覽器裡。 */
  accounts: [
    ['user1', 'demo-user1', 'USER'],
    ['user2', 'demo-user2', 'USER'],
    ['admin', 'demo-admin', 'ADMIN']
  ],

  places: [
    ['R001', '麵條研究所', 'RESTAURANT', 25.0361, 121.566, '11:00-21:00', []],
    ['R002', '轉角便當', 'RESTAURANT', 25.03253, 121.57133, '10:30-20:30', []],
    ['R003', '飯桌日常', 'RESTAURANT', 25.02539, 121.56234, '11:00-02:00', []],
    ['R004', '和風小食堂', 'RESTAURANT', 25.02962, 121.55514, '11:30-21:30', ['MONDAY']],
    ['R005', '首爾小廚', 'RESTAURANT', 25.04312, 121.55895, '11:00-22:00', []],
    ['R006', '慢火義式廚房', 'RESTAURANT', 25.02032, 121.57049, '11:00-22:00', []],
    ['R007', '快點漢堡屋', 'RESTAURANT', 25.0454, 121.57688, '10:00-02:00', []],
    ['R008', '晨光早午餐', 'RESTAURANT', 25.0375, 121.5568, '07:00-15:00', []],
    ['R009', '綠葉輕食', 'RESTAURANT', 25.02581, 121.57915, '09:00-20:00', []],
    ['R010', '暖鍋鋪子', 'RESTAURANT', 25.01742, 121.55547, '17:00-02:00', []],
    ['R011', '老街牛肉麵', 'RESTAURANT', 25.03977, 121.58592, '11:00-21:00', ['TUESDAY']],
    ['R012', '阿福飯堂', 'RESTAURANT', 25.033, 121.54059, '11:00-20:30', []],
    ['R013', '月台便當舖', 'RESTAURANT', 25.0144, 121.58263, '10:00-19:30', ['SUNDAY']],
    ['R014', '拉麵橫丁', 'RESTAURANT', 25.05751, 121.57524, '11:30-22:00', ['WEDNESDAY']],
    ['R015', '辣味韓食館', 'RESTAURANT', 25.04687, 121.54715, '11:00-21:30', []],
    ['R016', '巷口小吃部', 'RESTAURANT', 25.02365, 121.57136, '11:00-21:00', []],
    ['R017', '夜貓麵攤', 'RESTAURANT', 25.02144, 121.55019, '18:00-03:00', []],
    ['R018', '日光簡餐', 'RESTAURANT', 25.03222, 121.56051, '08:00-17:00', ['SUNDAY']],
    ['C001', '超商甲 示範門市', 'CONVENIENCE', 25.03534, 121.56391, 'ALWAYS', []],
    ['C002', '超商乙 示範門市', 'CONVENIENCE', 25.02715, 121.5654, 'ALWAYS', []],
    ['C003', '超商甲 示範二店', 'CONVENIENCE', 25.0384, 121.57571, 'ALWAYS', []],
    ['C004', '超商丙 示範門市', 'CONVENIENCE', 25.03915, 121.54675, 'ALWAYS', []]
  ],
  restaurants: [
    ['R001', 'NOODLE', true, true, [
      ['紅燒牛肉麵', 160, 'MEDIUM', ['BEEF'], false],
      ['清燉牛肉麵', 180, 'LARGE', ['BEEF'], false],
      ['陽春麵', 60, 'SMALL', [], false],
      ['麻辣乾拌麵', 110, 'MEDIUM', ['SPICY', 'PORK'], false],
      ['香菇素麵', 90, 'MEDIUM', [], true],
      ['海鮮湯麵', 150, 'LARGE', ['SEAFOOD'], false]
    ]],
    ['R002', 'BENTO', true, true, [
      ['排骨便當', 100, 'MEDIUM', ['PORK'], false],
      ['雞腿便當', 110, 'LARGE', [], false],
      ['素食便當', 90, 'MEDIUM', [], true],
      ['魚排便當', 105, 'MEDIUM', ['SEAFOOD'], false],
      ['滷蛋便當', 75, 'SMALL', ['EGG_DAIRY'], false],
      ['招牌三寶便當', 130, 'LARGE', ['PORK', 'EGG_DAIRY'], false]
    ]],
    ['R003', 'RICE', true, false, [
      ['滷肉飯', 50, 'SMALL', ['PORK'], false],
      ['雞肉飯', 55, 'SMALL', [], false],
      ['控肉飯', 90, 'MEDIUM', ['PORK'], false],
      ['麻婆豆腐飯', 95, 'MEDIUM', ['PORK', 'SPICY'], false],
      ['蔬菜燴飯', 85, 'MEDIUM', [], true],
      ['牛肉炒飯', 120, 'LARGE', ['BEEF'], false],
      ['蝦仁炒飯', 130, 'LARGE', ['SEAFOOD', 'EGG_DAIRY'], false]
    ]],
    ['R004', 'JAPANESE', true, true, [
      ['鮭魚丼', 180, 'MEDIUM', ['SEAFOOD'], false],
      ['親子丼', 140, 'MEDIUM', ['EGG_DAIRY'], false],
      ['豬排咖哩飯', 160, 'LARGE', ['PORK', 'SPICY'], false],
      ['野菜天婦羅御膳', 170, 'LARGE', [], true],
      ['味噌湯定食', 120, 'SMALL', [], false],
      ['牛肉燒肉丼', 190, 'LARGE', ['BEEF'], false]
    ]],
    ['R005', 'KOREAN', true, true, [
      ['石鍋拌飯', 150, 'MEDIUM', ['BEEF', 'EGG_DAIRY'], false],
      ['泡菜豆腐鍋', 140, 'MEDIUM', ['SPICY', 'PORK'], false],
      ['海鮮煎餅', 130, 'MEDIUM', ['SEAFOOD', 'EGG_DAIRY'], false],
      ['素食拌飯', 130, 'MEDIUM', [], true],
      ['辣炒年糕', 90, 'SMALL', ['SPICY'], false],
      ['部隊鍋', 260, 'LARGE', ['SPICY', 'PORK'], false]
    ]],
    ['R006', 'WESTERN', true, false, [
      ['奶油培根義大利麵', 190, 'MEDIUM', ['PORK', 'EGG_DAIRY'], false],
      ['番茄蔬菜義大利麵', 160, 'MEDIUM', [], true],
      ['海鮮燉飯', 230, 'LARGE', ['SEAFOOD'], false],
      ['嫩煎雞腿排', 220, 'LARGE', [], false],
      ['瑪格麗特披薩', 200, 'MEDIUM', ['EGG_DAIRY'], false],
      ['經典牛排', 320, 'LARGE', ['BEEF'], false],
      ['凱薩沙拉', 110, 'SMALL', ['EGG_DAIRY'], false]
    ]],
    ['R007', 'FASTFOOD', true, true, [
      ['牛肉堡', 95, 'MEDIUM', ['BEEF'], false],
      ['炸雞堡', 85, 'MEDIUM', [], false],
      ['魚排堡', 90, 'MEDIUM', ['SEAFOOD'], false],
      ['素食蔬菜堡', 80, 'MEDIUM', [], true],
      ['大份薯條', 50, 'SMALL', [], true],
      ['雙層牛肉堡餐', 180, 'LARGE', ['BEEF', 'EGG_DAIRY'], false]
    ]],
    ['R008', 'BRUNCH', true, true, [
      ['火腿蛋吐司', 60, 'SMALL', ['PORK', 'EGG_DAIRY'], false],
      ['鮪魚三明治', 70, 'SMALL', ['SEAFOOD', 'EGG_DAIRY'], false],
      ['起司蛋餅', 50, 'SMALL', ['EGG_DAIRY'], false],
      ['蔬菜歐姆蛋', 120, 'MEDIUM', ['EGG_DAIRY'], false],
      ['水果優格碗', 100, 'MEDIUM', ['EGG_DAIRY'], true],
      ['豪華早午餐盤', 180, 'LARGE', ['PORK', 'EGG_DAIRY'], false]
    ]],
    ['R009', 'LIGHT', true, true, [
      ['烤雞胸沙拉', 130, 'MEDIUM', [], false],
      ['藜麥蔬菜碗', 140, 'MEDIUM', [], true],
      ['鮭魚酪梨碗', 190, 'LARGE', ['SEAFOOD'], false],
      ['豆腐沙拉', 100, 'SMALL', [], true],
      ['牛肉溫沙拉', 170, 'MEDIUM', ['BEEF'], false],
      ['蔬果汁', 70, 'SMALL', [], true]
    ]],
    ['R010', 'HOTPOT', true, false, [
      ['麻辣鍋(單人)', 280, 'LARGE', ['SPICY', 'PORK'], false],
      ['清湯蔬菜鍋', 220, 'MEDIUM', [], true],
      ['海鮮鍋', 320, 'LARGE', ['SEAFOOD'], false],
      ['牛肉鍋', 300, 'LARGE', ['BEEF'], false],
      ['豬肉片小鍋', 200, 'MEDIUM', ['PORK'], false],
      ['蛋餃鍋', 180, 'SMALL', ['EGG_DAIRY', 'PORK'], false]
    ]],
    ['R011', 'NOODLE', true, true, [
      ['半筋半肉麵', 200, 'LARGE', ['BEEF'], false],
      ['番茄牛肉麵', 190, 'LARGE', ['BEEF'], false],
      ['小碗牛肉湯麵', 120, 'SMALL', ['BEEF'], false],
      ['榨菜肉絲麵', 110, 'MEDIUM', ['PORK'], false],
      ['清爽蔬菜麵', 95, 'MEDIUM', [], true]
    ]],
    ['R012', 'RICE', true, true, [
      ['焢肉飯', 85, 'MEDIUM', ['PORK'], false],
      ['香腸蛋炒飯', 90, 'MEDIUM', ['PORK', 'EGG_DAIRY'], false],
      ['三杯雞飯', 110, 'MEDIUM', ['SPICY'], false],
      ['素滷飯', 60, 'SMALL', [], true],
      ['蚵仔煎飯', 100, 'MEDIUM', ['SEAFOOD', 'EGG_DAIRY'], false]
    ]],
    ['R013', 'BENTO', true, true, [
      ['鐵路式排骨便當', 110, 'MEDIUM', ['PORK'], false],
      ['牛腩便當', 150, 'LARGE', ['BEEF'], false],
      ['鮭魚便當', 140, 'MEDIUM', ['SEAFOOD'], false],
      ['田園素食便當', 95, 'MEDIUM', [], true],
      ['雙拼大份便當', 160, 'LARGE', ['PORK'], false]
    ]],
    ['R014', 'JAPANESE', true, false, [
      ['豚骨拉麵', 180, 'LARGE', ['PORK', 'EGG_DAIRY'], false],
      ['味噌拉麵', 170, 'MEDIUM', ['PORK'], false],
      ['辣味擔擔拉麵', 175, 'MEDIUM', ['SPICY', 'PORK'], false],
      ['蔬菜拉麵', 150, 'MEDIUM', [], true],
      ['煎餃(六顆)', 70, 'SMALL', ['PORK'], false],
      ['海鮮拉麵', 200, 'LARGE', ['SEAFOOD'], false]
    ]],
    ['R015', 'KOREAN', true, true, [
      ['辣炒豬肉飯', 130, 'MEDIUM', ['SPICY', 'PORK'], false],
      ['海帶芽湯套餐', 120, 'SMALL', [], false],
      ['烤牛肉飯', 170, 'LARGE', ['BEEF'], false],
      ['素泡菜炒飯', 110, 'MEDIUM', ['SPICY'], true],
      ['韓式炸雞', 200, 'LARGE', ['SPICY'], false]
    ]]
  ],
  convenienceItems: [
    ['三角飯糰', 'MAIN', 30, 45, ['SEAFOOD'], false],
    ['雞胸肉便當', 'MAIN', 70, 95, [], false],
    ['素食便當', 'MAIN', 75, 90, [], true],
    ['義大利麵', 'MAIN', 65, 85, ['PORK'], false],
    ['微波滷肉飯', 'MAIN', 55, 75, ['PORK'], false],
    ['辣味涼麵', 'MAIN', 50, 65, ['SPICY'], false],
    ['茶葉蛋', 'SIDE', 10, 15, ['EGG_DAIRY'], false],
    ['沙拉', 'SIDE', 45, 65, [], true],
    ['關東煮', 'SIDE', 15, 30, ['PORK'], false],
    ['香蕉', 'SIDE', 15, 25, [], true],
    ['烤地瓜', 'SIDE', 35, 60, [], true],
    ['無糖綠茶', 'DRINK', 20, 30, [], true],
    ['鮮奶', 'DRINK', 30, 45, ['EGG_DAIRY'], false],
    ['黑咖啡', 'DRINK', 25, 40, [], true],
    ['優酪乳', 'DRINK', 25, 35, ['EGG_DAIRY'], false]
  ]
};
