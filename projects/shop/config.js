/**
 * 海味鮮市前端設定
 *
 * apiUrl：GAS Web App 部署後的網址（https://script.google.com/macros/s/xxxx/exec）
 *         留空時只有 Demo 模式（後端程式直接在瀏覽器執行，資料存在 localStorage）
 * telegramBot：Telegram Bot 的 username（不含 @），留空則不顯示 Telegram 區塊
 *
 * 這兩個值都會公開在前端，不是機密。API Key、JWT 金鑰等機密只存在 GAS 的 Script Properties。
 */
window.SHOP_CONFIG = {
  apiUrl: 'https://script.google.com/macros/s/AKfycbw83OunuhsZEj0U2CZjUwJjTqoGml9phK_Twkop1M3ZllGElFNhFaqf6jWbS63o7PqW/exec',
  telegramBot: ''
};
