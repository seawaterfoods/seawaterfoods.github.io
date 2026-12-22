/**
 * 帳號：示範帳號一鍵登入、手動輸入登入、頂部帳號按鈕、token 內容檢視、登出。
 *
 * 前端只「解碼」token 來顯示帳號與到期時間，不驗簽；能不能呼叫某個 action 一律由後端判斷。
 */
var Auth = (function () {
  'use strict';
  var $ = UI.$, esc = UI.esc;

  function token() { return Api.token(); }

  /** 解不開、或 payload 沒有數字 exp 的 token（例如被手動改壞）一律當作沒有 */
  function decoded() {
    var d;
    try { d = ShopJwt.decode(token()); } catch (e) { return null; }
    return d && d.payload && typeof d.payload.exp === 'number' ? d : null;
  }

  /** 後端的時間含示範時鐘偏移，到期判斷也要用同一個時間 */
  function nowMs() { return DemoBackend.now().getTime(); }

  function userFrom(d) {
    return d ? { id: d.payload.uid, username: d.payload.sub, role: d.payload.role } : null;
  }

  function setSession(res) {
    localStorage.setItem(Api.tokenKey, res.token);
    UI.state.user = userFrom(decoded());
    renderTop();
    UI.emit('auth:changed', UI.state.user);
  }

  function logout(msg) {
    localStorage.removeItem(Api.tokenKey);
    UI.state.user = null;
    renderTop();
    UI.emit('auth:changed', null);
    if (msg) UI.toast(msg);
  }

  function renderTop() {
    var u = UI.state.user;
    $('userSlot').innerHTML = u
      ? '<button type="button" class="top-btn" id="accountBtn" title="帳號與 token">👤 ' + esc(u.username) +
        (u.role === 'ADMIN' ? '（管理員）' : '') + '</button>'
      : '<button type="button" class="top-btn" id="loginBtn">登入</button>';
  }

  // ---------- 登入 ----------
  function openLogin(after) {
    openLogin.after = typeof after === 'function' ? after : null;
    var info = UI.state.info;
    var accounts = info ? info.accounts : [];
    UI.drawer({
      owner: 'login', title: '登入', help: 'jwt',
      body:
        '<p class="muted" style="margin-top:0">示範帳號都是虛構的，密碼直接寫在這裡。資料只存在你的瀏覽器。</p>' +
        '<div class="accounts">' + accounts.map(function (a) {
          return '<button type="button" class="account" data-account="' + esc(a.username) + '">' +
            '<b>' + esc(a.username) + '</b><code>' + esc(a.password) + '</code>' +
            '<span class="role">' + UI.roleLabel(a.role) + '</span></button>';
        }).join('') + '</div>' +
        '<h3 style="margin:22px 0 8px;font-size:16px">或自己輸入</h3>' +
        '<form class="form" id="loginForm" novalidate>' +
        '<label class="field">帳號<input name="username" autocomplete="username" maxlength="40"></label>' +
        '<label class="field">密碼<input name="password" type="password" autocomplete="current-password" maxlength="100"></label>' +
        '<div><button class="btn primary" type="submit">登入</button></div>' +
        '<div id="authMsg"></div></form>'
    });
  }

  function login(data, btn) {
    UI.busy(btn, Api.call('login', data), '登入中…').then(function (res) {
      setSession(res);
      UI.toast('已登入：' + res.username);
      var after = openLogin.after;
      openLogin.after = null;
      if (after) { UI.closeAll(); after(); } else openAccount();
    }).catch(function (e) {
      var msg = $('authMsg');
      if (msg) msg.innerHTML = UI.errorHtml(e); else UI.toast(e.message);
    });
  }

  // ---------- 帳號與 token ----------
  function openAccount() {
    var u = UI.state.user;
    if (!u) return openLogin();
    var d = decoded();
    var parts = (token() || '').split('.');
    var expText = '';
    if (d && d.payload.exp) {
      var mins = Math.max(0, Math.round((d.payload.exp * 1000 - nowMs()) / 60000));
      expText = new Date(d.payload.exp * 1000).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false }) +
        '（約 ' + mins + ' 分鐘後）';
    }
    UI.drawer({
      owner: 'account', title: '帳號', help: 'jwt',
      body:
        '<p style="margin-top:0"><b style="font-size:18px">' + esc(u.username) + '</b> ' +
        '<span class="status">' + UI.roleLabel(u.role) + '</span></p>' +
        '<h3 style="margin:18px 0 6px;font-size:15px" class="row">🔑 目前的 JWT ' + UI.help('jwt', '登入與 JWT') + '</h3>' +
        '<div class="log">' +
        '<pre class="jwt"><span class="jwt-h">' + esc(parts[0]) + '</span>.<span class="jwt-p">' + esc(parts[1]) +
        '</span>.<span class="jwt-s">' + esc(parts[2]) + '</span></pre>' +
        '<div>Header</div><pre>' + esc(JSON.stringify(d && d.header, null, 2)) + '</pre>' +
        '<div>Payload（任何人都能解碼，不放機密）</div><pre>' + esc(JSON.stringify(d && d.payload, null, 2)) + '</pre>' +
        '<div>到期時間（台北）：' + esc(expText) + '</div></div>',
      foot: '<button type="button" class="btn" data-logout>登出</button>'
    });
  }

  function init() {
    // 啟動時以 token 還原登入狀態，再向後端確認仍然有效
    var d = decoded();
    if (d && d.payload && typeof d.payload.exp === 'number' && d.payload.exp * 1000 > nowMs()) {
      UI.state.user = userFrom(d);
      Api.call('me').then(function (r) {
        UI.state.user = { id: r.user.id, username: r.user.username, role: r.user.role };
        renderTop();
      }).catch(function () { /* 失效時 unauthorized 事件會登出 */ });
    } else if (token()) {
      localStorage.removeItem(Api.tokenKey);
    }
    renderTop();

    Api.on('unauthorized', function () { logout('登入已失效，請重新登入'); });
    // demoInfo 還沒回來就打開登入抽屜時，示範帳號清單是空的；資料到了再畫一次
    UI.on('info', function () { if (UI.drawerIs('login')) openLogin(openLogin.after); });

    $('userSlot').addEventListener('click', function (e) {
      if (e.target.closest('#loginBtn')) openLogin();
      if (e.target.closest('#accountBtn')) openAccount();
    });
    $('drawer').addEventListener('click', function (e) {
      var a = e.target.closest('[data-account]');
      if (a) {
        var name = a.getAttribute('data-account');
        var acc = (UI.state.info ? UI.state.info.accounts : []).filter(function (x) { return x.username === name; })[0];
        if (acc) login({ username: acc.username, password: acc.password }, a);
      }
      if (e.target.closest('[data-logout]')) { logout('已登出'); UI.closeAll(); }
    });
    $('drawer').addEventListener('submit', function (e) {
      if (e.target.id !== 'loginForm') return;
      e.preventDefault();
      var f = e.target;
      login({ username: f.username.value, password: f.password.value }, f.querySelector('button[type=submit]'));
    });
  }

  return { init: init, openLogin: openLogin, openAccount: openAccount, logout: logout };
})();
