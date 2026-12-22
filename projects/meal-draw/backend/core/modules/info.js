/**
 * 頁面需要的公開資訊：示範地點與代碼表（類別、超商格子的名稱、遊客的搜尋半徑）。
 *
 * 部落格版只有遊客模式，沒有登入與帳號，這個 action 和遊客抽選都是公開的。
 * Java 版的 AuthController、JwtService、DemoAccounts 沒有搬過來。
 */
var MealModules = MealModules || [];
MealModules.push(function (ctx) {
  ctx.route('demoInfo', 'public', function () {
    return {
      location: MealSeed.location,
      enums: {
        categories: MealEnums.CATEGORIES, slots: MealEnums.SLOTS, labels: MealEnums.label,
        defaultRadius: MealEnums.DEFAULT_RADIUS
      }
    };
  });
});
