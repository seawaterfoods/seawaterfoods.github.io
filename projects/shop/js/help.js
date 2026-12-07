/**
 * 實作說明系統
 *
 * 頁面上所有 <button class="help" data-help="主題"> 點下去，會讀取 explain/<主題>.md 並以分頁顯示。
 * Markdown 格式約定：
 *   # 標題
 *   一段簡介（顯示在分頁上方）
 *   ## 流程          ← 每個 ## 是一個分頁
 *   ## 本站實作
 *   ## Java 對照
 *   ## 概念對照
 *   ## 面試重點
 *
 * 要修改說明內容，直接編輯 explain/*.md 即可，不用動程式。
 */
var Help = (function () {
  'use strict';

  /** 主題清單：同時是「面試導覽」的建議順序 */
  var TOPICS = [
    { id: 'architecture', group: '基礎架構', title: '整體架構：單一入口 API 與分層', hint: '先看這篇，掌握全貌' },
    { id: 'transport', group: '基礎架構', title: '前端如何跨網域呼叫 GAS', hint: '點右上角 🛠 看每一次 API 請求' },
    { id: 'demo-mode', group: '基礎架構', title: 'Demo 模式：同一份 Service 換掉 Repository', hint: '點右上角模式標籤' },
    { id: 'i18n', group: '基礎架構', title: '多國語系（繁中 / English）', hint: '右上角 EN／中文 切換' },
    { id: 'products', group: '購物流程', title: '商品瀏覽、搜尋與分類', hint: '搜尋「蝦」或點分類' },
    { id: 'cart', group: '購物流程', title: '購物車與運費計算', hint: '加入商品後打開購物車' },
    { id: 'checkout', group: '購物流程', title: '下單：防超賣與冪等', hint: '結帳後展開「再送一次」' },
    { id: 'order-state', group: '購物流程', title: '訂單狀態機', hint: '訂單卡片上的狀態旁有 ?' },
    { id: 'payment', group: '購物流程', title: '模擬金流：信用卡付款', hint: '選信用卡結帳，用測試卡號付款' },
    { id: 'order-lookup', group: '購物流程', title: '查詢訂單與資料存取控制', hint: '右上角「🔎 查訂單」' },
    { id: 'jwt', group: '會員與權限', title: 'JWT 登入流程', hint: '右上角「登入」→ 一鍵登入，再點名字看 token' },
    { id: 'password', group: '會員與權限', title: '密碼雜湊與登入防護', hint: '故意輸錯密碼 5 次試試' },
    { id: 'rbac', group: '會員與權限', title: '角色權限（RBAC）', hint: '用示範會員呼叫後台 API 會被拒絕' },
    { id: 'ai-chat', group: '客服', title: 'AI 客服（LLM）', hint: '右下角 💬 客服，問「運費怎麼算？」' },
    { id: 'ai-trace', group: '客服', title: 'AI 追蹤：可查驗的推理過程', hint: '後台 → 🔍 AI 追蹤' },
    { id: 'human-handoff', group: '客服', title: '真人接手', hint: '客服輸入 /human，再到後台 💬 客服回覆' },
    { id: 'telegram', group: '客服', title: 'Telegram Bot', hint: '頁尾 Telegram 區塊（Live 模式）' },
    { id: 'dashboard', group: '管理後台', title: '總覽儀表板：即時彙總', hint: '一鍵登入管理員 → 🧰 後台 → 📊 總覽' },
    { id: 'admin', group: '管理後台', title: '後台：訂單流轉與商品管理', hint: '一鍵登入管理員 → 🧰 後台' },
    { id: 'email', group: '管理後台', title: 'Email 通知與 Outbox', hint: '下單填 Email，後台看寄信紀錄' },
    { id: 'reset', group: '管理後台', title: '重置示範資料與排程', hint: '後台 → ⚙️ 系統' }
  ];

  var cache = {};
  var currentDoc = null;

  function topic(id) {
    for (var i = 0; i < TOPICS.length; i++) if (TOPICS[i].id === id) return TOPICS[i];
    return { id: id, title: id };
  }

  function parse(md) {
    md = md.replace(/\r\n/g, '\n');
    var title = '', intro = '', sections = [], current = null;
    md.split('\n').forEach(function (line) {
      var h1 = /^# (.+)$/.exec(line), h2 = /^## (.+)$/.exec(line);
      if (h1 && !title) { title = h1[1].trim(); return; }
      if (h2) { current = { name: h2[1].trim(), body: '' }; sections.push(current); return; }
      if (current) current.body += line + '\n';
      else intro += line + '\n';
    });
    return { title: title, intro: intro.trim(), sections: sections };
  }

  function load(id) {
    if (cache[id]) return Promise.resolve(cache[id]);
    // 英文模式先讀 explain/en/，還沒翻譯的主題退回中文版
    var zh = function () { return Site.fetchText('explain/' + id + '.md'); };
    var src = I18n.lang === 'en' ? Site.fetchText('explain/en/' + id + '.md').catch(zh) : zh();
    return src.then(function (md) {
      cache[id] = parse(md);
      return cache[id];
    });
  }

  function open(id, tabName) {
    var el = UI.$('helpModal');
    UI.modal('helpModal', '<div class="modal-h"><div class="row"><h2>' + T('載入中…') + '</h2>' +
      '<button class="x" data-close>×</button></div></div>');
    load(id).then(function (doc) {
      currentDoc = doc;
      var t = topic(id);
      var idx = TOPICS.indexOf(t);
      var prev = TOPICS[idx - 1], next = TOPICS[idx + 1];
      el.innerHTML =
        '<div class="modal-h">' +
        '<div class="row"><h2>' + UI.esc(doc.title || T(t.title)) + '</h2><button class="x" data-close aria-label="' + T('關閉') + '">×</button></div>' +
        (doc.intro ? '<div class="intro markdown" id="helpIntro"></div>' : '') +
        '<div class="tabs" id="helpTabs">' + doc.sections.map(function (s, i) {
          return '<button data-tab="' + i + '">' + UI.esc(s.name) + '</button>';
        }).join('') + '</div></div>' +
        '<div id="helpBody"></div>' +
        '<div class="row" style="padding:0 20px 20px;gap:8px;flex-wrap:wrap">' +
        (prev ? '<button class="small-btn" data-topic="' + prev.id + '">← ' + UI.esc(T(prev.title)) + '</button>' : '<span></span>') +
        '<button class="small-btn" data-guide>📘 ' + T('全部說明') + '</button>' +
        (next ? '<button class="small-btn" data-topic="' + next.id + '">' + UI.esc(T(next.title)) + ' →</button>' : '<span></span>') +
        '</div>';
      if (doc.intro) Site.renderMarkdown(doc.intro, UI.$('helpIntro'));
      var start = 0;
      if (tabName) doc.sections.forEach(function (s, i) { if (s.name.indexOf(tabName) >= 0) start = i; });
      showTab(doc, start);
      el.scrollTop = 0;
    }).catch(function (e) {
      el.innerHTML = '<div class="modal-h"><div class="row"><h2>' + UI.esc(T(topic(id).title)) + '</h2>' +
        '<button class="x" data-close>×</button></div></div><div class="modal-body">' + UI.errorHtml(e) + '</div>';
    });
  }

  function showTab(doc, i) {
    UI.$('helpTabs').querySelectorAll('button').forEach(function (b) {
      b.classList.toggle('on', Number(b.getAttribute('data-tab')) === i);
    });
    var body = UI.$('helpBody');
    body.innerHTML = '';
    var div = document.createElement('div');
    body.appendChild(div);
    if (doc.sections[i]) Site.renderMarkdown(doc.sections[i].body, div);
  }

  /** 面試導覽：依建議順序列出全部主題 */
  function guide() {
    var groups = [];
    TOPICS.forEach(function (t) {
      var g = groups.filter(function (x) { return x.name === t.group; })[0];
      if (!g) { g = { name: t.group, items: [] }; groups.push(g); }
      g.items.push(t);
    });
    var n = 0;
    UI.modal('helpModal',
      '<div class="modal-h"><div class="row"><h2>📘 ' + T('實作說明總覽（面試導覽）') + '</h2><button class="x" data-close>×</button></div>' +
      '<p class="intro">' + T('每個功能旁的 <span class="help" style="display:inline-flex">?</span> 都能打開對應說明。每篇都有流程圖、本站實作、Java 21 + Spring Boot 3 對照與面試重點。建議依序閱讀：') + '</p></div>' +
      '<div class="guide-list">' + groups.map(function (g) {
        return '<h3>' + UI.esc(T(g.name)) + '</h3><ol start="' + (n + 1) + '">' + g.items.map(function (t) {
          n++;
          return '<li><button data-topic="' + t.id + '">' + UI.esc(T(t.title)) + '</button>' +
            (t.hint ? ' <span>— ' + UI.esc(T(t.hint)) + '</span>' : '') + '</li>';
        }).join('') + '</ol>';
      }).join('') + '</div>');
  }

  // 全域事件委派：任何地方的「？」都能開說明
  document.addEventListener('click', function (e) {
    var h = e.target.closest('[data-help]');
    if (h) { e.preventDefault(); e.stopPropagation(); open(h.getAttribute('data-help'), h.getAttribute('data-tab')); return; }
    var m = UI.$('helpModal');
    if (!m.contains(e.target)) return;
    var tab = e.target.closest('[data-tab]');
    if (tab && currentDoc) { showTab(currentDoc, Number(tab.getAttribute('data-tab'))); return; }
    var tp = e.target.closest('[data-topic]');
    if (tp) { open(tp.getAttribute('data-topic')); return; }
    if (e.target.closest('[data-guide]')) { guide(); return; }
    if (e.target.closest('[data-close]')) {
      m.classList.remove('on');
      if (!UI.$('drawer').classList.contains('on') && !UI.$('detail').classList.contains('on')) UI.$('overlay').classList.remove('on');
    }
  }, true);

  return { open: open, guide: guide, topics: TOPICS };
})();
