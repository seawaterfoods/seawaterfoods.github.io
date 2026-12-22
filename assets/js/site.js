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
    { href: '/projects/meal-draw/', label: '抽抽樂', key: 'meal' },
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

  // ---------- Mermaid 配色 ----------
  // 用 base 主題，顏色取自當前頁面的 CSS 變數：作品集（--accent…）與海味鮮市（--sea、--soft…）各自配色。
  // 深淺色依「頁面實際底色」判斷，而不是 data-theme：海味鮮市沒有深色版，不能套深色圖。
  function cssVar(names, fallback) {
    var cs = getComputedStyle(document.documentElement);
    for (var i = 0; i < names.length; i++) {
      var v = cs.getPropertyValue(names[i]).trim();
      if (/^#[0-9a-f]{6}$/i.test(v)) return v;          // base 主題只吃 hex，會自行推算衍生色
    }
    return fallback;
  }
  function isDark(hex) {
    var n = parseInt(hex.slice(1), 16);
    return (0.299 * (n >> 16) + 0.587 * (n >> 8 & 255) + 0.114 * (n & 255)) < 128;
  }
  function mermaidThemeVars() {
    var paper = cssVar(['--paper'], '#ffffff');
    var ink = cssVar(['--ink'], '#12333d');
    var muted = cssVar(['--muted'], '#557078');
    var line = cssVar(['--line'], '#d3e3e1');
    var accent = cssVar(['--accent', '--sea'], '#0b6e7a');
    var soft = cssVar(['--accent-soft', '--soft'], '#dcefed');
    var alt = cssVar(['--shallow', '--bg'], '#f4f8f7');
    var dark = isDark(paper);
    var note = dark ? '#3b3520' : '#fff4cc';
    return {
      darkMode: dark, background: paper, fontFamily: getComputedStyle(document.body).fontFamily, fontSize: '15px',
      textColor: ink, titleColor: ink, lineColor: muted,
      primaryColor: soft, primaryTextColor: ink, primaryBorderColor: accent,
      secondaryColor: alt, secondaryTextColor: ink, secondaryBorderColor: line,
      tertiaryColor: paper, tertiaryTextColor: ink, tertiaryBorderColor: line,
      mainBkg: soft, nodeBorder: accent, clusterBkg: alt, clusterBorder: line, edgeLabelBackground: paper,
      // 循序圖
      actorBkg: soft, actorBorder: accent, actorTextColor: ink, actorLineColor: line,
      signalColor: ink, signalTextColor: ink, labelBoxBkgColor: soft, labelBoxBorderColor: accent, labelTextColor: ink,
      loopTextColor: ink, activationBkgColor: alt, activationBorderColor: accent, sequenceNumberColor: paper,
      noteBkgColor: note, noteTextColor: ink, noteBorderColor: line,
      // 狀態圖
      labelColor: ink, altBackground: alt
    };
  }

  var mermaidLoading = null;
  function renderMermaid(el) {
    var nodes = el.querySelectorAll('.mermaid');
    if (!nodes.length) return Promise.resolve();
    if (!mermaidLoading) {
      mermaidLoading = loadScript('https://cdn.jsdelivr.net/npm/mermaid@10.9.1/dist/mermaid.min.js').then(function () {
        window.mermaid.initialize({ startOnLoad: false, theme: 'base', themeVariables: mermaidThemeVars(), securityLevel: 'strict' });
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
