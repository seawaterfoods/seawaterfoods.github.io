/**
 * 多國語系（繁中 / English）
 *
 * - 以「中文原文」當 key：T('加入購物車') 在英文模式回傳 'Add to cart'，查不到就回傳原文，所以漏翻不會壞畫面
 * - 變數用 {name}：T('僅剩 {n} 件', { n: 3 })
 * - 後端訊息（錯誤、狀態）也走 T()：字典查不到時再套 patterns（例如「XX不可空白」）
 * - 商品資料不改資料表：示範商品依 id 對照英文（js/i18n-en.js 的 products），管理員改過品名就顯示原文
 * - 語言存在 localStorage（swf_lang），也可用 ?lang=en 指定；切換時重新載入頁面
 *
 * Java 對照：Spring MessageSource + messages_en.properties，LocaleResolver 決定語言。
 */
var I18n = (function () {
  'use strict';
  var KEY = 'swf_lang';
  var dict = {}, patterns = [], products = {};

  function detect() {
    var q = /[?&]lang=(en|zh)\b/.exec(location.search);
    if (q) return q[1];
    try { var saved = localStorage.getItem(KEY); if (saved === 'en' || saved === 'zh') return saved; } catch (e) { /* 無痕模式 */ }
    return /^en/i.test(navigator.language || '') ? 'en' : 'zh';
  }
  var lang = detect();
  document.documentElement.lang = lang === 'en' ? 'en' : 'zh-Hant';

  function fill(s, vars) {
    return vars ? s.replace(/\{(\w+)\}/g, function (m, k) { return vars[k] !== undefined ? vars[k] : m; }) : s;
  }

  function t(s, vars) {
    if (s == null) return '';
    s = String(s);
    if (lang !== 'en') return fill(s, vars);
    if (Object.prototype.hasOwnProperty.call(dict, s)) return fill(dict[s], vars);
    for (var i = 0; i < patterns.length; i++) {
      var m = patterns[i][0].exec(s);
      if (m) return patterns[i][1](m, t);
    }
    return fill(s, vars);
  }

  function set(l) {
    try { localStorage.setItem(KEY, l); } catch (e) { /* ignore */ }
    var url = location.href.replace(/([?&])lang=(en|zh)&?/, '$1').replace(/[?&]$/, '');
    location.href = url;
  }

  /** 靜態 HTML：data-i18n（文字）、data-i18n-html（含標籤）、data-i18n-attr="placeholder,title" */
  function apply(root) {
    if (lang !== 'en') return;
    root = root || document;
    Array.prototype.forEach.call(root.querySelectorAll('[data-i18n]'), function (el) { el.textContent = t(el.textContent.trim()); });
    Array.prototype.forEach.call(root.querySelectorAll('[data-i18n-html]'), function (el) { el.innerHTML = t(el.innerHTML.trim()); });
    Array.prototype.forEach.call(root.querySelectorAll('[data-i18n-attr]'), function (el) {
      el.getAttribute('data-i18n-attr').split(',').forEach(function (a) {
        if (el.hasAttribute(a)) el.setAttribute(a, t(el.getAttribute(a)));
      });
    });
  }

  /** 商品顯示用的翻譯副本；只翻譯「仍是示範原始品名」的商品 */
  function product(p) {
    if (lang !== 'en' || !p) return p;
    var e = products[p.id];
    var out = Object.assign({}, p, { category: t(p.category) });
    if (e && e.zh === p.name) {
      out.name = e.name; out.unit = e.unit; out.origin = e.origin; out.description = e.description;
    } else {
      out.origin = t(p.origin);
    }
    return out;
  }

  /** 訂單明細裡的品名快照（中文）→ 英文；只認得示範商品 */
  function productName(zh) {
    if (lang !== 'en') return zh;
    for (var id in products) if (products[id].zh === zh) return products[id].name;
    return zh;
  }

  function add(d, pats, prods) {
    Object.keys(d || {}).forEach(function (k) { dict[k] = d[k]; });
    patterns = patterns.concat(pats || []);
    Object.keys(prods || {}).forEach(function (k) { products[k] = prods[k]; });
  }

  return {
    lang: lang, t: t, set: set, apply: apply, product: product, productName: productName, add: add,
    locale: function () { return lang === 'en' ? 'en-US' : 'zh-TW'; },
    has: function (s) { return Object.prototype.hasOwnProperty.call(dict, s); }
  };
})();
var T = I18n.t;
