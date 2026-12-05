/* ==========================================================
   SeaWaterFoods 共用腳本
   - 產生共用 header / footer
   - 深色模式切換
   - Front-matter 解析、Markdown 渲染（marked + highlight.js + mermaid）
   不需任何建置流程，直接以 <script> 載入即可。
   ========================================================== */
(function () {
  'use strict';

  var NAV = [
    { href: '/', label: '關於我', key: 'home' },
    { href: '/#projects', label: '作品', key: 'projects' },
    { href: '/projects/shop/', label: '海味鮮市', key: 'shop' },
    { href: '/blog/', label: '學習日誌', key: 'blog' }
  ];

  // ---------- 深色模式 ----------
  function initTheme() {
    var saved = null;
    try { saved = localStorage.getItem('theme'); } catch (e) { /* 無痕模式 */ }
    var dark = saved ? saved === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  }
  function toggleTheme() {
    var next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    try { localStorage.setItem('theme', next); } catch (e) { /* ignore */ }
    syncHljsTheme();
    if (window.mermaid) location.reload(); // mermaid 主題需要重新渲染
  }
  function syncHljsTheme() {
    var link = document.getElementById('hljs-theme');
    if (!link) return;
    var dark = document.documentElement.getAttribute('data-theme') === 'dark';
    link.href = 'https://cdn.jsdelivr.net/gh/highlightjs/cdn-release@11.9.0/build/styles/' +
      (dark ? 'github-dark' : 'github') + '.min.css';
  }
  initTheme();

  // ---------- Header / Footer ----------
  function renderChrome(active) {
    var header = document.createElement('header');
    header.className = 'site-header';
    header.innerHTML =
      '<div class="wrap">' +
      '<a class="logo" href="/">SeaWater<span>Foods</span></a>' +
      '<nav class="nav">' + NAV.map(function (n) {
        return '<a href="' + n.href + '"' + (n.key === active ? ' class="on"' : '') + '>' + n.label + '</a>';
      }).join('') + '</nav>' +
      '<button class="theme-btn" title="切換深色模式" aria-label="切換深色模式">◐</button>' +
      '</div>';
    document.body.insertBefore(header, document.body.firstChild);
    header.querySelector('.theme-btn').addEventListener('click', toggleTheme);

    var footer = document.createElement('footer');
    footer.className = 'site-footer';
    footer.innerHTML =
      '<div class="wrap">' +
      '<span>© ' + new Date().getFullYear() + ' Joe Wu・SeaWaterFoods</span>' +
      '<span><a href="https://github.com/seawaterfoods" target="_blank" rel="noopener">GitHub</a>' +
      '・純 HTML + JS，push 即上線</span>' +
      '</div>';
    document.body.appendChild(footer);
  }

  // ---------- Front-matter ----------
  // 支援 Hexo 常見格式：key: value、tags: [a, b]、以及 "- item" 清單
  function parseFrontMatter(text) {
    text = text.replace(/\r\n/g, '\n');
    var m = /^---\n([\s\S]*?)\n---\n?/.exec(text);
    if (!m) return { meta: {}, body: text };
    var meta = {}, lastKey = null;
    m[1].split('\n').forEach(function (line) {
      var item = /^\s*-\s+(.*)$/.exec(line);
      if (item && lastKey) {
        if (!Array.isArray(meta[lastKey])) meta[lastKey] = meta[lastKey] ? [meta[lastKey]] : [];
        meta[lastKey].push(unquote(item[1]));
        return;
      }
      var kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
      if (!kv) return;
      lastKey = kv[1];
      var v = kv[2].trim();
      if (/^\[.*\]$/.test(v)) {
        meta[lastKey] = v.slice(1, -1).split(',').map(function (s) { return unquote(s.trim()); }).filter(Boolean);
      } else {
        meta[lastKey] = unquote(v);
      }
    });
    return { meta: meta, body: text.slice(m[0].length) };
  }
  function unquote(s) { return s.replace(/^['"]|['"]$/g, ''); }

  // ---------- Markdown ----------
  function renderMarkdown(md, el) {
    if (!window.marked) { el.textContent = md; return Promise.resolve(); }
    el.classList.add('markdown');
    el.innerHTML = window.marked.parse(md.replace(/<!--\s*more\s*-->/g, ''));
    el.querySelectorAll('pre code').forEach(function (code) {
      if (code.classList.contains('language-mermaid')) {
        var div = document.createElement('div');
        div.className = 'mermaid';
        div.textContent = code.textContent;
        code.parentNode.replaceWith(div);
      } else if (window.hljs) {
        window.hljs.highlightElement(code);
      }
    });
    return renderMermaid(el);
  }

  var mermaidLoading = null;
  function renderMermaid(el) {
    var nodes = el.querySelectorAll('.mermaid');
    if (!nodes.length) return Promise.resolve();
    if (!mermaidLoading) {
      mermaidLoading = loadScript('https://cdn.jsdelivr.net/npm/mermaid@10.9.1/dist/mermaid.min.js').then(function () {
        var dark = document.documentElement.getAttribute('data-theme') === 'dark';
        window.mermaid.initialize({ startOnLoad: false, theme: dark ? 'dark' : 'default', securityLevel: 'strict' });
      });
    }
    return mermaidLoading.then(function () { return window.mermaid.run({ nodes: nodes }); })
      .catch(function (e) { console.warn('mermaid 渲染失敗', e); });
  }

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = src; s.onload = resolve; s.onerror = reject;
      document.head.appendChild(s);
    });
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function fetchText(url) {
    return fetch(url, { cache: 'no-cache' }).then(function (r) {
      if (!r.ok) throw new Error(url + ' 讀取失敗（HTTP ' + r.status + '）');
      return r.text();
    });
  }

  window.Site = {
    renderChrome: renderChrome,
    parseFrontMatter: parseFrontMatter,
    renderMarkdown: renderMarkdown,
    syncHljsTheme: syncHljsTheme,
    loadScript: loadScript,
    fetchText: fetchText,
    esc: esc
  };
})();
