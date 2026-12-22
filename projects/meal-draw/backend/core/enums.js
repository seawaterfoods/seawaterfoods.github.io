/**
 * 固定的代碼表：類別、不吃的標籤、份量、交通方式、超商格子、口味、預算。
 * 問卷、餐廳、抽選、管理頁共用同一份，順序固定（詢問時依這個順序找第一個類別）。
 *
 * Java 對照：tw.mealdraw.catalog 的 enum Category、Tag、Portion、Transport、Slot，
 *           以及 Questionnaire.Taste 與 Questionnaire.BUDGETS。
 */
var MealEnums = (function () {
  'use strict';

  var CATEGORIES = [
    ['NOODLE', '麵食'], ['RICE', '飯類'], ['BENTO', '便當'], ['JAPANESE', '日式'], ['KOREAN', '韓式'],
    ['WESTERN', '西式'], ['FASTFOOD', '速食'], ['BRUNCH', '早午餐'], ['LIGHT', '輕食'], ['HOTPOT', '火鍋'],
    ['CONVENIENCE', '超商']
  ];
  var TAGS = [['BEEF', '牛肉'], ['PORK', '豬肉'], ['SEAFOOD', '海鮮'], ['SPICY', '辣'], ['EGG_DAIRY', '蛋奶']];
  var PORTIONS = [['SMALL', '小'], ['MEDIUM', '中'], ['LARGE', '大']];
  var TRANSPORTS = [['WALK', '步行', 800], ['BIKE', '腳踏車', 2000], ['SCOOTER', '機車', 3000], ['CAR', '開車', 5000]];
  var SLOTS = [['MAIN', '主食'], ['SIDE', '配菜'], ['DRINK', '飲料']];
  var TASTES = [['LIGHT', '清淡'], ['HEAVY', '重口味'], ['SPICY', '愛吃辣'], ['SWEET', '偏甜']];

  function codes(list) { return list.map(function (x) { return x[0]; }); }
  function labels(list) {
    var m = {};
    list.forEach(function (x) { m[x[0]] = x[1]; });
    return m;
  }

  var radius = {};
  TRANSPORTS.forEach(function (t) { radius[t[0]] = t[2]; });

  return {
    CATEGORIES: codes(CATEGORIES),
    /** 非超商的 10 個類別：問卷「喜歡的類型」與保底類別都從這裡選 */
    FOOD_CATEGORIES: codes(CATEGORIES).filter(function (c) { return c !== 'CONVENIENCE'; }),
    TAGS: codes(TAGS),
    PORTIONS: codes(PORTIONS),
    TRANSPORTS: codes(TRANSPORTS),
    SLOTS: codes(SLOTS),
    TASTES: codes(TASTES),
    BUDGETS: [100, 150, 200, 300],
    /** 沒回答交通方式時的搜尋半徑（公尺） */
    DEFAULT_RADIUS: 1500,
    radius: radius,
    label: {
      category: labels(CATEGORIES), tag: labels(TAGS), portion: labels(PORTIONS),
      transport: labels(TRANSPORTS), slot: labels(SLOTS), taste: labels(TASTES)
    },
    /** 菜色來源：CURATED 整理過；AI_GUESS 依店名推測；USER_REPORT 兩位使用者回報相近價格後確認 */
    SOURCE_NOTE: {
      CURATED: null,
      AI_GUESS: 'AI 推測，請向店家確認',
      USER_REPORT: '使用者回報的菜色與價格，成分請向店家確認'
    },
    has: function (list, v) { return list.indexOf(v) >= 0; }
  };
})();
