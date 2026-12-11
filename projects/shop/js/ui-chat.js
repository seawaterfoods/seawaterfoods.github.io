/**
 * 客服：前台浮動視窗 + 後台「客服」分頁
 */
var Chat = (function () {
  'use strict';
  var $ = UI.$, esc = UI.esc;
  var visitorId, lastId = '', mode = 'ai', pollTimer = null, adminTimer = null, current = null;

  var QUICK = ['有什麼推薦？', '干貝還有貨嗎？', '運費怎麼算？', '我的訂單', '查訂單', '/human'].map(function (q) { return T(q); });
  var SOURCE = { llm: '🤖 LLM', rules: '📋 ' + T('規則'), order: '🗄️ ' + T('訂單資料'), system: T('系統') };

  function getVisitorId() {
    var id = localStorage.getItem('swf_visitor');
    if (!id) {
      var a = new Uint8Array(12);
      crypto.getRandomValues(a);
      id = 'v-' + Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
      localStorage.setItem('swf_visitor', id);
    }
    return id;
  }

  function bubble(m, forAdmin) {
    var side = m.role === 'user' ? (forAdmin ? 'left' : 'right') : m.role === 'system' ? 'center' : (forAdmin ? 'right' : 'left');
    var who = m.role === 'agent' ? '👩‍💼 ' + (forAdmin ? esc(m.source) : T('客服人員')) : m.role === 'ai' ? (SOURCE[m.source] || 'AI') : '';
    return '<div class="bubble ' + side + ' r-' + m.role + '">' +
      (who ? '<small>' + who + '</small>' : '') +
      '<div>' + esc(m.content).replace(/\n/g, '<br>') + '</div><time>' + esc((m.at || '').slice(11, 16)) +
      (forAdmin && m.trace_id ? ' <a href="#" class="trace-link" data-trace="' + esc(m.trace_id) + '" title="' + T('看這則回覆的推理過程') + '">🔍 ' + T('追蹤') + '</a>' : '') +
      '</time></div>';
  }

  // ---------- 前台 ----------
  function build() {
    var el = document.createElement('div');
    el.innerHTML =
      '<button class="chat-fab" id="chatFab" aria-label="' + T('線上客服') + '">💬<span>' + T('客服') + '</span></button>' +
      '<section class="chat-box" id="chatBox" aria-label="' + T('線上客服') + '">' +
      '<header><b>' + T('海味客服') + '</b> <span class="chat-mode" id="chatMode"></span>' + UI.help('ai-chat', 'AI 客服實作') +
      UI.help('human-handoff', '真人接手實作') + '<span class="spacer"></span><button class="x" id="chatClose" aria-label="' + T('關閉') + '">×</button></header>' +
      '<div class="chat-log" id="chatLog"></div>' +
      '<div class="chat-quick" id="chatQuick">' + QUICK.map(function (q) { return '<button data-q="' + esc(q) + '">' + esc(q) + '</button>'; }).join('') + '</div>' +
      '<form id="chatForm"><input id="chatInput" maxlength="500" placeholder="' + T('輸入問題，/human 轉真人') + '" autocomplete="off"><button class="primary">' + T('送出') + '</button></form>' +
      '</section>';
    while (el.firstChild) document.body.appendChild(el.firstChild);
  }

  function setMode(m) {
    mode = m;
    $('chatMode').textContent = m === 'human' ? '👩‍💼 ' + T('真人客服') : (Api.getMode() === 'demo' ? '🤖 ' + T('AI（Demo：規則式）') : '🤖 AI');
    $('chatMode').className = 'chat-mode ' + m;
  }

  function append(messages) {
    if (!messages.length) return;
    var log = $('chatLog');
    var empty = log.querySelector('.empty');
    if (empty) empty.remove();
    messages.forEach(function (m) { log.insertAdjacentHTML('beforeend', bubble(m)); lastId = m.id; });
    log.scrollTop = log.scrollHeight;
  }

  function open() {
    $('chatBox').classList.add('on');
    $('chatFab').classList.add('hide');
    if (!lastId) load();
    startPoll();
    setTimeout(function () { $('chatInput').focus(); }, 50);
  }

  function close() {
    $('chatBox').classList.remove('on');
    $('chatFab').classList.remove('hide');
    stopPoll();
  }

  function load() {
    return Api.call('chatHistory', { visitorId: visitorId, after: lastId }, { quiet: !!lastId }).then(function (r) {
      setMode(r.mode);
      if (!lastId && !r.messages.length) {
        $('chatLog').innerHTML = '<div class="empty" style="padding:16px">' + T('您好！我可以回答運費、付款、配送、保存方式、商品價格與庫存，也能用訂單編號＋手機幫您查訂單。<br>需要真人請輸入 <b>/human</b>。') + '</div>';
      }
      append(r.messages);
    }).catch(function () { /* 輪詢失敗不打擾使用者 */ });
  }

  // 真人模式時每 4 秒輪詢一次；GAS 不支援 WebSocket
  function startPoll() {
    stopPoll();
    pollTimer = setInterval(function () { if (mode === 'human') load(); }, 4000);
  }
  function stopPoll() { if (pollTimer) clearInterval(pollTimer); pollTimer = null; }

  function send(text) {
    text = String(text || '').trim();
    if (!text) return;
    if (text === T('查訂單')) { $('chatInput').value = T('SW 訂單編號 + 手機，例如 SW20260101ABCD 0912345678'); $('chatInput').select(); return; }
    $('chatInput').value = '';
    var btn = $('chatForm').querySelector('button');
    var typing = document.createElement('div');
    typing.className = 'bubble left typing';
    typing.textContent = '…';
    UI.busy(btn, Api.call('chat', { visitorId: visitorId, message: text, name: UI.state.user ? UI.state.user.name : '訪客', lang: I18n.lang }), '…')
      .then(function (r) {
        typing.remove();
        setMode(r.mode);
        append(r.messages);
      }).catch(function (e) {
        typing.remove();
        $('chatLog').insertAdjacentHTML('beforeend', '<div class="bubble center r-system">' + esc(T(e.message)) + '</div>');
      });
    setTimeout(function () { if (btn.disabled) { $('chatLog').appendChild(typing); $('chatLog').scrollTop = 1e9; } }, 150);
  }

  // ---------- 後台 ----------
  function renderAdmin(body) {
    body.innerHTML = '<div class="chat-admin"><aside id="caList"><div class="empty">' + T('載入中…') + '</div></aside>' +
      '<section id="caConv"><div class="empty">← ' + T('選擇一段對話') + '</div></section></div>';
    loadSessions();
    clearInterval(adminTimer);
    adminTimer = setInterval(function () {
      if (!Admin.isOpen('chat')) { clearInterval(adminTimer); return; }
      loadSessions(true);
      if (current) loadConv(current, true);
    }, 5000);
  }

  function loadSessions(quiet) {
    return Api.call('adminChatSessions', {}, { quiet: quiet }).then(function (r) {
      if (!$('caList')) return;
      $('caList').innerHTML = r.sessions.length ? r.sessions.map(function (s) {
        return '<button class="ca-item' + (s.visitorId === current ? ' on' : '') + '" data-ca="' + esc(s.visitorId) + '">' +
          '<b>' + (s.channel === 'telegram' ? '✈️ ' : '🌐 ') + esc(T(s.name)) + '</b>' +
          (s.unread ? '<span class="badge">' + s.unread + '</span>' : '') +
          '<span class="ca-mode ' + s.mode + '">' + (s.mode === 'human' ? T('真人') : 'AI') + '</span>' +
          '<small>' + esc(s.last) + '</small></button>';
      }).join('') : '<div class="empty">' + T('還沒有對話') + '</div>';
    });
  }

  function loadConv(visitor, quiet) {
    current = visitor;
    return Api.call('adminChatMessages', { visitorId: visitor }, { quiet: quiet }).then(function (r) {
      var conv = $('caConv');
      if (!conv) return;
      var keep = conv.querySelector('#caInput');
      var draft = keep ? keep.value : '';
      var s = r.session;
      conv.innerHTML =
        '<header><b>' + esc(T(s.name)) + '</b> <span class="stock">' + esc(s.channel) + '・' + esc(s.visitorId) + '</span><span class="spacer"></span>' +
        (UI.readOnly() ? '<span class="stock">🔒 ' + T('唯讀') + '</span>'
          : s.mode === 'human' ? '<button class="small-btn" data-ca-release>' + T('交回 AI') + '</button>' : '<span class="stock">' + T('AI 處理中，回覆即接手') + '</span>') + '</header>' +
        '<div class="chat-log" id="caLog">' + r.messages.map(function (m) { return bubble(m, true); }).join('') + '</div>' +
        (UI.readOnly() ? '<p class="stock" style="margin:0;padding:10px 12px;border-top:1px solid var(--line)">' + T('Live 示範管理員不能回覆客人；手機與 Email 已遮罩。') + '</p>'
          : '<form id="caForm"><input id="caInput" maxlength="1000" placeholder="' + T('以客服人員身分回覆') + '" autocomplete="off"><button class="primary">' + T('回覆') + '</button></form>');
      if ($('caInput')) $('caInput').value = draft;
      $('caLog').scrollTop = 1e9;
      if (!quiet) { if ($('caInput')) $('caInput').focus(); loadSessions(true); }
    });
  }

  function reply() {
    var text = $('caInput').value.trim();
    if (!text || !current) return;
    var btn = $('caForm').querySelector('button');
    UI.busy(btn, Api.call('adminChatReply', { visitorId: current, message: text })).then(function () {
      $('caInput').value = '';
      loadConv(current);
    }).catch(function (e) { UI.toast(e.message); });
  }

  function init() {
    visitorId = getVisitorId();
    build();
    setMode('ai');
    $('chatFab').addEventListener('click', open);
    $('chatClose').addEventListener('click', close);
    $('chatForm').addEventListener('submit', function (e) { e.preventDefault(); send($('chatInput').value); });
    $('chatQuick').addEventListener('click', function (e) {
      var b = e.target.closest('[data-q]');
      if (b) send(b.getAttribute('data-q'));
    });
    document.addEventListener('click', function (e) {
      var item = e.target.closest('[data-ca]');
      if (item) loadConv(item.getAttribute('data-ca'));
      if (e.target.closest('[data-ca-release]')) {
        Api.call('adminChatRelease', { visitorId: current }).then(function () { loadConv(current); });
      }
      if (e.target.closest('[data-open-chat]')) open();
    });
    document.addEventListener('submit', function (e) {
      if (e.target.id === 'caForm') { e.preventDefault(); reply(); }
    });
    if (window.Admin) Admin.addTab({ id: 'chat', label: '💬 ' + T('客服'), render: renderAdmin });
  }

  return { init: init, open: open, ask: function (q) { open(); send(q); } };
})();
