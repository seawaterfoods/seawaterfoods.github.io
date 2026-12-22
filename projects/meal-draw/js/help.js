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

  /** 主題清單：同時是「實作說明總覽」的建議閱讀順序 */
  var TOPICS = [
    { id: 'architecture', group: '基礎架構', title: '整體架構：從 Spring Boot 搬進瀏覽器', hint: '標題下面那段說明文字旁的 ?；先看這篇，再打開右上角 🛠 API 看 demoInfo 與 guestDraw 兩種請求' },
    { id: 'demo-mode', group: '基礎架構', title: 'Demo 模式：同一份核心換掉外部依賴', hint: '點右上角 DEMO 標籤或 🛠 API 旁的 ?；搖一支籤後打開 🛠 API，看請求與回應的 JSON' },
    { id: 'help', group: '基礎架構', title: '「？」說明系統', hint: '右上角 📘 實作說明旁的 ?；在網址加 ?help=demo-mode 或 ?guide=1 試試' },
    { id: 'guest', group: '遊客抽選', title: '遊客抽選 API 與頻率限制', hint: '「免登入」那行的 ?；選 📍 示範廣場連續搖籤，一分鐘內第 21 次會看到 429' },
    { id: 'draw-engine', group: '遊客抽選', title: '抽選引擎：平均抽店、抽菜、配超商組合', hint: '「搖一支籤」旁的 ?；選 📍 示範廣場多抽幾次，餐廳與超商都會出現，籤紙上有距離與營業到幾點' },
    { id: 'fallback', group: '遊客抽選', title: '保底結果：沒位置或附近沒店', hint: '位置選項旁的 ?；選 🚫 不給位置再搖一支籤，或選 🧭 用我的位置（附近沒有虛構店家）' },
    { id: 'demo-clock', group: '示範工具', title: '示範時鐘：把後端的時間撥到別的時候', hint: '右上角 🕒 示範時鐘旁的 ?；打開時鐘選「凌晨 3:00」再抽，只會抽到 24 小時超商' },
    { id: 'security', group: '和 Java 版對照', title: '資安取捨：不存什麼、擋什麼', hint: '頁尾「資料只存在這個瀏覽器」旁的 ?；打開 🛠 API 搖一支籤，請求裡只有 action 和 lat、lng（選 🚫 不給位置時連座標都沒有），沒有任何身分資訊' },
    { id: 'java-only', group: '和 Java 版對照', title: 'Java 版才有的功能', hint: '頁尾「登入、問卷、每日上限等會員功能只在 Java 版」旁的 ?；搖一支籤後對照籤紙，只有「再抽一次」，沒有「就吃這個」' }
  ];

  var cache = {};
  var currentDoc = null;

  function topic(id) {
    for (var i = 0; i < TOPICS.length; i++) if (TOPICS[i].id === id) return TOPICS[i];
    return { id: id, title: id };
  }

  function parse(md) {
    md = md.replace(/\r\n/g, '\n');
    var title = '', intro = '', sections = [], current = null, fence = false;
    md.split('\n').forEach(function (line) {
      if (/^```/.test(line)) fence = !fence;           // 程式碼區塊裡的 # 不是標題
      var h1 = !fence && /^# (.+)$/.exec(line), h2 = !fence && /^## (.+)$/.exec(line);
      if (h1 && !title) { title = h1[1].trim(); return; }
      if (h2) { current = { name: h2[1].trim(), body: '' }; sections.push(current); return; }
      if (current) current.body += line + '\n';
      else intro += line + '\n';
    });
    return { title: title, intro: intro.trim(), sections: sections };
  }

  function load(id) {
    if (cache[id]) return Promise.resolve(cache[id]);
    return Site.fetchText('explain/' + id + '.md').then(function (md) {
      cache[id] = parse(md);
      return cache[id];
    });
  }

  function header(title) {
    return '<div class="modal-h"><div class="row"><h2>' + UI.esc(title) + '</h2>' +
      '<button class="x" data-close aria-label="關閉">×</button></div>';
  }

  /** 每次開說明或總覽就加一；較早的請求晚回來時序號對不上，就丟掉，不蓋掉後點的那篇 */
  var seq = 0;

  function open(id, tabName) {
    var my = ++seq;
    var el = UI.$('helpModal');
    UI.modal('helpModal', header('載入中…') + '</div>');
    load(id).then(function (doc) {
      if (my !== seq) return;
      currentDoc = doc;
      var t = topic(id);
      var idx = TOPICS.indexOf(t);
      var prev = idx > 0 ? TOPICS[idx - 1] : null, next = idx >= 0 ? TOPICS[idx + 1] : null;
      el.innerHTML =
        // 標題列與分頁固定在上面；簡介放在可捲動的內容裡，手機上才不會被固定區塊佔掉大半個畫面
        header(doc.title || t.title) +
        '<div class="tabs" id="helpTabs" role="tablist">' + doc.sections.map(function (s, i) {
          return '<button type="button" role="tab" data-tab="' + i + '">' + UI.esc(s.name) + '</button>';
        }).join('') + '</div></div>' +
        (doc.intro ? '<div class="modal-intro markdown" id="helpIntro"></div>' : '') +
        '<div id="helpBody"></div>' +
        '<div class="row" style="padding:0 20px 20px;gap:8px;flex-wrap:wrap">' +
        (prev ? '<button type="button" class="small-btn" data-topic="' + prev.id + '">← ' + UI.esc(prev.title) + '</button>' : '') +
        '<button type="button" class="small-btn" data-guide>📘 全部說明</button>' +
        (next ? '<button type="button" class="small-btn" data-topic="' + next.id + '">' + UI.esc(next.title) + ' →</button>' : '') +
        '</div>';
      if (doc.intro) Site.renderMarkdown(doc.intro, UI.$('helpIntro'));
      var start = 0;
      if (tabName) doc.sections.forEach(function (s, i) { if (s.name.indexOf(tabName) >= 0) start = i; });
      showTab(doc, start);
      el.scrollTop = 0;
      if (el.classList.contains('on') && !el.contains(document.activeElement)) el.focus({ preventScroll: true });
    }).catch(function (e) {
      if (my !== seq) return;
      el.innerHTML = header(topic(id).title) + '</div><div class="modal-body">' + UI.errorHtml(e) + '</div>';
      // 重畫後焦點會掉到 body，拉回視窗，Esc 與 Tab 才繼續有效
      if (el.classList.contains('on') && !el.contains(document.activeElement)) el.focus({ preventScroll: true });
    });
  }

  function showTab(doc, i) {
    UI.$('helpTabs').querySelectorAll('button').forEach(function (b) {
      var on = Number(b.getAttribute('data-tab')) === i;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    var body = UI.$('helpBody');
    body.innerHTML = '';
    var div = document.createElement('div');
    body.appendChild(div);
    if (doc.sections[i]) Site.renderMarkdown(doc.sections[i].body, div).then(function () { keepReadable(div); });
  }

  /**
   * mermaid 的圖預設等比縮到容器寬度，手機上橫向的流程圖會縮到字看不清楚。
   * 只有橫向的圖（寬高比 > 1.5），或縮放比例低於 0.5 的圖才加寬：最多到 800px，再窄就讓 .mermaid 左右捲動。
   * 直式的流程圖照原本等比縮放，不用左右捲；原本就比容器窄的圖不受影響。
   */
  function keepReadable(el) {
    el.querySelectorAll('.mermaid svg').forEach(function (svg) {
      var natural = parseFloat(svg.style.maxWidth);
      var box = svg.viewBox && svg.viewBox.baseVal;
      var ratio = box && box.height > 0 ? box.width / box.height : 0;
      var avail = svg.parentNode.clientWidth;
      if (!(natural > 0) || !avail) return;
      if (ratio > 1.5 || avail / natural < 0.5) {
        // 用 width 而不是 min-width：高度才會跟著寬度算，不會留一大塊空白
        svg.style.width = 'max(100%, ' + Math.min(natural, 800) + 'px)';
        svg.style.height = 'auto';
      }
    });
  }

  /** 換分頁時，若已經捲過簡介，就捲到內容開頭（標題列與分頁是固定的） */
  function scrollToBody() {
    var m = UI.$('helpModal'), head = m.querySelector('.modal-h'), body = UI.$('helpBody');
    var top = body.offsetTop - (head ? head.offsetHeight : 0);
    if (m.scrollTop > top) m.scrollTop = top;
  }

  /** 總覽：依建議順序列出全部主題 */
  function guide() {
    seq++;   // 還在載入的說明回來後不要蓋掉總覽
    var groups = [];
    TOPICS.forEach(function (t) {
      var g = groups.filter(function (x) { return x.name === t.group; })[0];
      if (!g) { g = { name: t.group, items: [] }; groups.push(g); }
      g.items.push(t);
    });
    var n = 0;
    UI.modal('helpModal',
      header('📘 實作說明總覽') +
      '<p class="intro">每個功能旁的 <span class="help" style="display:inline-flex">?</span> 都能打開對應說明。' +
      '每篇都有流程圖、本站實作、meal-draw（Spring Boot）的原始碼對照與面試重點。建議依序閱讀：' +
      UI.help('help', '說明系統怎麼做') + '</p></div>' +
      '<div class="modal-body guide-list">' + groups.map(function (g) {
        return '<h3>' + UI.esc(g.name) + '</h3><ol start="' + (n + 1) + '">' + g.items.map(function (t) {
          n++;
          return '<li><button type="button" data-topic="' + t.id + '">' + UI.esc(t.title) + '</button>' +
            (t.hint ? '<br><span>' + UI.esc(t.hint) + '</span>' : '') + '</li>';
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
    if (tab && currentDoc) { showTab(currentDoc, Number(tab.getAttribute('data-tab'))); scrollToBody(); return; }
    var tp = e.target.closest('[data-topic]');
    if (tp) { open(tp.getAttribute('data-topic')); return; }
    if (e.target.closest('[data-guide]')) { guide(); return; }
    if (e.target.closest('[data-close]')) UI.closeLayer('helpModal');
  }, true);

  return { open: open, guide: guide, topics: TOPICS };
})();
