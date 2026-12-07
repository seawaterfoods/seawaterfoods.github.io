/**
 * 頁尾：Telegram 客服入口（config.js 有設定 telegramBot 才顯示）
 */
var Footer = (function () {
  'use strict';
  function init() {
    var bot = (window.SHOP_CONFIG || {}).telegramBot;
    var slot = UI.$('footSlot');
    if (!slot) return;
    if (!bot) {
      slot.innerHTML = '<h4>' + T('Telegram 客服') + '</h4><p>' + T('部署 GAS 並設定 Bot 後，這裡會顯示 Telegram 連結與 QR Code。') + '</p>' +
        '<p><span class="link" data-help="telegram">' + T('Telegram Bot 實作說明') + '</span></p>';
      return;
    }
    var url = 'https://t.me/' + encodeURIComponent(bot);
    slot.innerHTML = '<h4>' + T('Telegram 客服') + ' ' + UI.help('telegram', 'Telegram Bot 實作') + '</h4>' +
      '<p>' + T('手機掃描或點連結，和網站客服是同一個後端。') + '</p>' +
      '<a href="' + url + '" target="_blank" rel="noopener"><img class="tg-qr" alt="Telegram QR Code" width="120" height="120" ' +
      'src="https://api.qrserver.com/v1/create-qr-code/?size=240x240&margin=8&data=' + encodeURIComponent(url) + '"></a>' +
      '<p><a href="' + url + '" target="_blank" rel="noopener">@' + UI.esc(bot) + '</a></p>';
  }
  return { init: init };
})();
