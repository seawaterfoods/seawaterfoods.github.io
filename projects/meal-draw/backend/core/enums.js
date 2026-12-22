/**
 * 固定的代碼表：類別、超商格子、菜色來源的提醒文字、遊客的搜尋半徑。
 * 餐廳資料、抽選引擎、結果卡共用同一份，順序固定（超商組合依主食、配菜、飲料排列）。
 *
 * 部落格版只有遊客模式，問卷用的代碼（口味、預算、份量、交通方式、不吃的標籤）沒有搬過來。
 * 示範資料裡的份量（SMALL、MEDIUM、LARGE）與標籤（BEEF、PORK…）照 Java 版留著，遊客抽選不看它們。
 *
 * Java 對照：tw.mealdraw.catalog 的 enum Category、Slot、MenuSource.note()、Transport.DEFAULT_RADIUS。
 */
var MealEnums = (function () {
  'use strict';

  var CATEGORIES = [
    ['NOODLE', '麵食'], ['RICE', '飯類'], ['BENTO', '便當'], ['JAPANESE', '日式'], ['KOREAN', '韓式'],
    ['WESTERN', '西式'], ['FASTFOOD', '速食'], ['BRUNCH', '早午餐'], ['LIGHT', '輕食'], ['HOTPOT', '火鍋'],
    ['CONVENIENCE', '超商']
  ];
  var SLOTS = [['MAIN', '主食'], ['SIDE', '配菜'], ['DRINK', '飲料']];

  function codes(list) { return list.map(function (x) { return x[0]; }); }
  function labels(list) {
    var m = {};
    list.forEach(function (x) { m[x[0]] = x[1]; });
    return m;
  }

  return {
    CATEGORIES: codes(CATEGORIES),
    /** 非超商的 10 個類別：遊客保底的類別從這裡抽 */
    FOOD_CATEGORIES: codes(CATEGORIES).filter(function (c) { return c !== 'CONVENIENCE'; }),
    SLOTS: codes(SLOTS),
    /** 遊客的搜尋半徑（公尺）。Java 版會員依交通方式 800～5000 公尺，遊客固定用這個 */
    DEFAULT_RADIUS: 1500,
    label: { category: labels(CATEGORIES), slot: labels(SLOTS) },
    /**
     * 菜色來源的提醒：CURATED 整理過；AI_GUESS 依店名推測；USER_REPORT 兩位使用者回報相近價格後確認。
     * 推測與回報是 Java 版的會員功能，部落格版的示範資料都是 CURATED，結果卡沿用 Java 版的判斷。
     */
    SOURCE_NOTE: {
      CURATED: null,
      AI_GUESS: 'AI 推測，請向店家確認',
      USER_REPORT: '使用者回報的菜色與價格，成分請向店家確認'
    }
  };
})();
