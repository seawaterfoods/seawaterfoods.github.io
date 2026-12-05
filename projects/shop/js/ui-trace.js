/**
 * 後台「AI 追蹤」：每一次 AI 回覆的推理過程（模型輪次、工具呼叫與結果），以及目前的 system prompt 與工具定義
 */
var Trace = (function () {
  'use strict';
  var $ = UI.$, esc = UI.esc;
  var pending = null, current = null;

  function json(v) { return '<pre class="trace-pre">' + esc(typeof v === 'string' ? v : JSON.stringify(v, null, 2)) + '</pre>'; }
  function pretty(s) { try { return json(JSON.parse(s)); } catch (e) { return json(s); } }

  var STATUS = { ok: '✅ ok', degraded: '⚠️ 降級', fallback: '❌ 固定回覆' };

  function render(body) {
    body.innerHTML =
      '<div class="msg info" style="margin:0 0 12px">每一次 AI 回覆都會留下一筆追蹤：模型看到什麼、每一輪用了哪個模型與花多久、叫了哪些工具、工具回傳什麼。' +
      '在「💬 客服」的 AI 訊息點「🔍」也能跳到這裡。 ' + UI.help('ai-trace', 'AI 追蹤實作') +
      ' <button class="small-btn" id="aiConfigBtn">看 system prompt 與工具定義</button></div>' +
      '<div id="aiConfig"></div>' +
      '<div class="chat-admin trace-admin"><aside id="trList"><div class="empty">載入中…</div></aside>' +
      '<section id="trDetail" class="trace-detail"><div class="empty">← 選擇一筆追蹤</div></section></div>';
    loadList().then(function () {
      if (pending) { var id = pending; pending = null; loadDetail(id); }
    });
  }

  function loadList() {
    return Api.call('adminTraces').then(function (r) {
      $('trList').innerHTML = r.traces.length ? r.traces.map(function (t) {
        return '<button class="ca-item' + (t.trace_id === current ? ' on' : '') + '" data-trace-item="' + esc(t.trace_id) + '">' +
          '<b>' + esc(t.user_text.slice(0, 24)) + '</b><span class="ca-mode">' + (STATUS[t.status] || esc(t.status)) + '</span><span></span>' +
          '<small>' + esc(t.created_at.slice(5, 16)) + '・' + t.total_ms + 'ms・' + (t.tools_used.length ? '🔧 ' + esc(t.tools_used.join(', ')) : '無工具') + '</small></button>';
      }).join('') : '<div class="empty">還沒有 AI 回覆。到前台右下角問客服一個問題。</div>';
    }).catch(function (e) { $('trList').innerHTML = UI.errorHtml(e); });
  }

  function step(s) {
    switch (s.type) {
      case 'input':
        return '<li><b>📥 輸入</b>　system prompt ' + s.system_prompt_chars + ' 字、帶入歷史 ' + s.history.length + ' 則、提供工具 ' + s.tools.length + ' 個' +
          (s.history.length ? '<details><summary>歷史訊息</summary>' + json(s.history) + '</details>' : '') +
          '<div class="stock">工具：' + esc(s.tools.join(', ')) + '</div></li>';
      case 'llm':
        return '<li><b>🤖 第 ' + s.turn + ' 輪模型</b>　' + esc(s.model || '（失敗）') + '・' + s.ms + 'ms' + (s.with_tools ? '' : '・<b>不帶工具（最後一輪）</b>') +
          (s.usage ? '・token ' + (s.usage.prompt_tokens || 0) + ' / ' + (s.usage.completion_tokens || 0) : '') +
          (s.attempts && s.attempts.length ? '<div class="stock">HTTP 嘗試：' + s.attempts.map(function (a) {
            return esc((a.model || '') + ' ' + (a.ok ? '✅' : '❌ ' + (a.reason || a.status)) + (a.ms !== undefined ? ' ' + a.ms + 'ms' : ''));
          }).join('；') + '</div>' : '') +
          (s.failed ? '<div class="msg err">這一輪沒有取得回應</div>' : '') +
          (s.tool_calls && s.tool_calls.length ? '<div>決定呼叫：' + s.tool_calls.map(function (c) {
            return '<code>' + esc(c.name) + '(' + esc(c.args) + ')</code>';
          }).join(' ') + '</div>' : '') +
          (s.content ? '<div>回覆：' + esc(s.content) + '</div>' : '') + '</li>';
      case 'tool':
        return '<li><b>🔧 工具 ' + esc(s.name) + '</b>　' + (s.ok ? '✅' : '❌') + '・' + s.ms + 'ms' +
          '<div>參數：<code>' + esc(JSON.stringify(s.args)) + '</code></div>' +
          '<details' + (s.ok ? '' : ' open') + '><summary>結果</summary>' + pretty(s.result) + '</details></li>';
      case 'note':
        return '<li><b>📝 備註</b>　' + esc(s.text) + '</li>';
      case 'output':
        return '<li><b>📤 輸出</b>　' + (STATUS[s.status] || esc(s.status)) + '<div class="bubble left" style="max-width:100%;margin-top:6px">' + esc(s.reply).replace(/\n/g, '<br>') + '</div></li>';
      default:
        return '<li>' + json(s) + '</li>';
    }
  }

  function loadDetail(id) {
    current = id;
    Array.prototype.forEach.call(document.querySelectorAll('[data-trace-item]'), function (b) {
      b.classList.toggle('on', b.getAttribute('data-trace-item') === id);
    });
    $('trDetail').innerHTML = '<div class="empty">載入中…</div>';
    return Api.call('adminTrace', { trace_id: id }).then(function (r) {
      var t = r.trace;
      $('trDetail').innerHTML =
        '<header><b>' + esc(t.trace_id) + '</b><span class="stock">' + esc(t.channel) + '・' + esc(t.visitor_id) + '</span></header>' +
        '<div class="trace-body"><div class="stats" style="margin-bottom:12px">' +
        '<div class="stat"><b>' + t.total_ms + 'ms</b><span>總耗時</span></div>' +
        '<div class="stat"><b>' + t.llm_calls + '</b><span>模型輪次</span></div>' +
        '<div class="stat"><b>' + t.tools_used.length + '</b><span>工具呼叫</span></div>' +
        '<div class="stat"><b>' + t.tokens_in + ' / ' + t.tokens_out + '</b><span>token 入 / 出</span></div></div>' +
        '<p><b>客人：</b>' + esc(t.user_text) + '</p>' +
        '<ol class="trace-steps">' + (t.steps || []).map(step).join('') + '</ol></div>';
    }).catch(function (e) { $('trDetail').innerHTML = UI.errorHtml(e); });
  }

  function showConfig(btn) {
    if ($('aiConfig').innerHTML) { $('aiConfig').innerHTML = ''; return; }
    UI.busy(btn, Api.call('adminAiConfig')).then(function (r) {
      $('aiConfig').innerHTML = '<div class="card" style="padding:12px 16px;margin-bottom:12px">' +
        '<p><b>模型：</b>' + esc(r.model) + '　<b>限制：</b>最多 ' + r.limits.maxTurns + ' 輪、歷史 ' + r.limits.historyTurns +
        ' 則、每人 10 分鐘 ' + r.limits.ratePer10Min + ' 則、每日 LLM ' + r.limits.llmPerDay + ' 次</p>' +
        '<details open><summary><b>System prompt</b></summary>' + json(r.systemPrompt) + '</details>' +
        '<details><summary><b>工具定義（' + r.tools.length + ' 個）</b></summary>' + json(r.tools) + '</details></div>';
    }).catch(function (e) { UI.toast(e.message); });
  }

  /** 從其他地方（客服對話）跳到某一筆追蹤 */
  function show(id) {
    if (window.Admin && Admin.isOpen('trace')) return loadDetail(id);
    pending = id;
    Admin.open('trace');
  }

  function init() {
    if (!window.Admin) return;
    Admin.addTab({ id: 'trace', label: '🔍 AI 追蹤', render: render });
    document.addEventListener('click', function (e) {
      var item = e.target.closest('[data-trace-item]');
      if (item) loadDetail(item.getAttribute('data-trace-item'));
      var link = e.target.closest('[data-trace]');
      if (link) { e.preventDefault(); show(link.getAttribute('data-trace')); }
      if (e.target.closest('#aiConfigBtn')) showConfig(e.target.closest('#aiConfigBtn'));
    });
  }

  return { init: init, show: show };
})();
