/**
 * 頁面需要的公開資訊：示範地點與代碼表。
 *
 * 部落格版只有遊客模式，沒有登入與帳號，這個 action 和之後的遊客抽選都是公開的。
 * Java 版的 AuthController、JwtService、DemoAccounts 沒有搬過來。
 */
var MealModules = MealModules || [];
MealModules.push(function (ctx) {
  ctx.route('demoInfo', 'public', function () {
    return {
      location: MealSeed.location,
      enums: {
        categories: MealEnums.CATEGORIES, tags: MealEnums.TAGS, portions: MealEnums.PORTIONS,
        transports: MealEnums.TRANSPORTS, slots: MealEnums.SLOTS, tastes: MealEnums.TASTES,
        budgets: MealEnums.BUDGETS, labels: MealEnums.label, radius: MealEnums.radius,
        defaultRadius: MealEnums.DEFAULT_RADIUS
      }
    };
  });
});
