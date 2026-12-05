/**
 * 示範資料。「重置示範資料」與每日自動重置都會回到這份內容。
 * 商品與店家皆為虛構，訂單不會實際出貨或收款。
 */
var ShopSeed = {
  products: [
    { id: 'P001', name: '台灣白蝦（大）', category: '蝦蟹貝', origin: '屏東', unit: '600g / 盒', price: 420, stock: 25, emoji: '🦐', color: '#e8775a',
      description: '產地急速冷凍，每盒約 30–35 尾。鹽烤、汆燙或做蝦仁炒蛋都適合。' },
    { id: 'P002', name: '活凍草蝦', category: '蝦蟹貝', origin: '雲林', unit: '500g / 盒', price: 520, stock: 12, emoji: '🦐', color: '#c9573c',
      description: '殼薄肉Q，適合胡椒蝦、酒蒸。解凍後請於 24 小時內烹調。' },
    { id: 'P003', name: '北海道生食級干貝', category: '蝦蟹貝', origin: '日本北海道', unit: '1kg / 盒', price: 1880, stock: 6, emoji: '🐚', color: '#d4a373',
      description: 'L 尺寸，約 26–30 顆。冷藏退冰後可直接生食，或兩面香煎 30 秒。' },
    { id: 'P004', name: '花蓮帶殼蛤蜊', category: '蝦蟹貝', origin: '花蓮', unit: '1kg / 包', price: 260, stock: 40, emoji: '🦪', color: '#9c8b74',
      description: '已吐沙處理，煮湯、塔香炒蛤蜊都很方便。' },
    { id: 'P005', name: '挪威鮭魚切片', category: '魚類', origin: '挪威', unit: '350g / 片', price: 390, stock: 30, emoji: '🐟', color: '#f08a5d',
      description: '中段厚切，油花均勻。乾煎兩面各 3 分鐘即可。' },
    { id: 'P006', name: '挪威薄鹽鯖魚', category: '魚類', origin: '挪威', unit: '2 片 / 包', price: 180, stock: 50, emoji: '🐟', color: '#5c7a99',
      description: '低溫薄鹽處理，氣炸鍋 180°C 12 分鐘就能上桌。' },
    { id: 'P007', name: '台南無刺虱目魚肚', category: '魚類', origin: '台南', unit: '180g / 片', price: 150, stock: 3, emoji: '🐟', color: '#8aa1b1',
      description: '專人手工去刺，適合煮粥或煎到表皮微焦。' },
    { id: 'P008', name: '澎湖野生透抽', category: '頭足類', origin: '澎湖', unit: '2 尾 / 包', price: 480, stock: 15, emoji: '🦑', color: '#b56576',
      description: '船凍一夜干等級，三杯、汆燙沾五味醬都好吃。' },
    { id: 'P009', name: '軟絲圈', category: '頭足類', origin: '台灣', unit: '300g / 包', price: 320, stock: 0, emoji: '🦑', color: '#9d4f5f',
      description: '已切圈去膜，免處理直接下鍋。目前缺貨，可試試澎湖透抽。' },
    { id: 'P010', name: '手工花枝丸', category: '加工品', origin: '基隆', unit: '600g / 包', price: 280, stock: 35, emoji: '🍢', color: '#6d597a',
      description: '花枝漿含量高，吃得到花枝塊。火鍋、炸物皆宜。' },
    { id: 'P011', name: '一口烏魚子', category: '加工品', origin: '雲林', unit: '150g / 盒', price: 650, stock: 8, emoji: '🎁', color: '#b07d3b',
      description: '已烤熟切片，退冰即食，送禮自用兩相宜。' },
    { id: 'P012', name: '鮮味海鮮火鍋組', category: '組合', origin: '多產地', unit: '約 1.5kg / 組', price: 1280, stock: 10, emoji: '🍲', color: '#2a9d8f',
      description: '白蝦、蛤蜊、透抽、鮭魚、花枝丸一次到齊，2–4 人份。' }
  ],

  /** 示範帳號（密碼會在建立時以 PBKDF2 雜湊，不會以明文存放） */
  /** 常見問題：整份放進 AI 客服的 system prompt（量小、不常變）。商品會變動，不放 prompt，一律用工具查 */
  faq: [
    { id: 'F01', question: '運費怎麼算？', answer: '冷凍宅配運費 NT$160，訂單滿 NT$1,500 免運。' },
    { id: 'F02', question: '可以用什麼方式付款？', answer: '信用卡（線上付款，示範網站請用測試卡 4242 4242 4242 4242）或銀行轉帳（下單後 3 天內）。' },
    { id: 'F03', question: '多久會出貨？', answer: '付款後 1～2 個工作天出貨，冷凍宅配 1～2 天送達。指定到貨日需由真人客服確認。' },
    { id: 'F04', question: '收到後怎麼保存、解凍？', answer: '收到請立即冷凍。解凍建議前一晚移到冷藏室慢慢退冰，退冰後不建議再冷凍。' },
    { id: 'F05', question: '商品有問題可以退換嗎？', answer: '生鮮商品不適用七天鑑賞期；到貨有損壞請於 24 小時內拍照，由真人客服處理。' },
    { id: 'F06', question: '客服時間？', answer: 'AI 客服 24 小時；真人客服週一至週五 10:00–18:00。' }
  ],
  accounts: [
    { id: 'U-ADMIN', email: 'admin@seawater.example', name: '店長小海', phone: '0900000001', role: 'admin', password: 'admin1234' },
    { id: 'U-DEMO', email: 'member@seawater.example', name: '示範會員', phone: '0912345678', role: 'member', password: 'member1234' }
  ]
};
