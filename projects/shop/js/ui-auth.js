/**
 * 會員：登入 / 註冊 / 一鍵示範登入 / 會員資訊（含 JWT 解碼檢視）/ 登出
 */
var Auth = (function () {
  'use strict';
  var $ = UI.$, esc = UI.esc;
  var TOKEN_KEY = Api.tokenKey;

  function token() { return localStorage.getItem(TOKEN_KEY); }

  /** 只解碼不驗簽，前端用來顯示名字與到期時間；授權判斷一律在後端 */
  function decoded() {
    try { return ShopJwt.decode(token()); } catch (e) { return null; }
  }

  function setSession(res) {
    localStorage.setItem(TOKEN_KEY, res.token);
    UI.state.user = res.user;
    renderTop();
    UI.emit('auth:changed', res.user);
  }

  function logout(msg) {
    localStorage.removeItem(TOKEN_KEY);
    UI.state.user = null;
    renderTop();
    UI.emit('auth:changed', null);
    if (msg) UI.toast(msg);
  }

  function renderTop() {
    var u = UI.state.user;
    $('topSlot').innerHTML =
      (UI.isAdmin(u) && window.Admin ? '<button class="top-btn admin" id="adminBtn" title="' + T('後台') + '">🧰 <span>' + T('後台') + '</span></button>' : '') +
      // 名字包在 span：長名字用省略號；手機上登入後只留 👤（名字放 title）
      '<button class="top-btn' + (u ? ' signed-in' : '') + '" id="accountBtn"' + (u ? ' title="' + esc(u.name) + '"' : '') + '>👤 <span class="acct-name">' + (u ? esc(u.name) : T('登入')) + '</span></button>';
  }

  // ---------- 登入 / 註冊 ----------
  function openLogin(tab, after) {
    openLogin.after = after || null;
    tab = tab || 'login';
    var body =
      '<div class="tabs"><button class="' + (tab === 'login' ? 'on' : '') + '" data-auth-tab="login">' + T('登入') + '</button>' +
      '<button class="' + (tab === 'register' ? 'on' : '') + '" data-auth-tab="register">' + T('註冊') + '</button></div>';
    if (tab === 'login') {
      body +=
        '<form id="loginForm"><label class="f">Email</label><input class="field" name="email" type="text" inputmode="email" autocomplete="username" required>' +
        '<label class="f">' + T('密碼') + ' ' + UI.help('password', '密碼如何儲存') + '</label>' +
        '<input class="field" name="password" type="password" autocomplete="current-password" required>' +
        '<button class="primary" type="submit">' + T('登入') + '</button><div id="authMsg"></div></form>';
    } else {
      body +=
        '<form id="registerForm"><label class="f">Email</label><input class="field" name="email" type="email" autocomplete="username" required>' +
        '<label class="f">' + T('密碼（8 字以上，含英文與數字）') + ' ' + UI.help('password', '密碼如何儲存') + '</label>' +
        '<input class="field" name="password" type="password" autocomplete="new-password" required>' +
        '<label class="f">' + T('姓名') + '</label><input class="field" name="name" required maxlength="30">' +
        '<label class="f">' + T('手機') + '</label><input class="field" name="phone" inputmode="tel" placeholder="09xxxxxxxx" required>' +
        '<button class="primary" type="submit">' + T('註冊並登入') + '</button><div id="authMsg"></div></form>';
    }
    body +=
      '<div class="msg info" style="margin-top:18px"><b>' + T('面試展示用：一鍵登入示範帳號') + '</b>' +
      '<div class="row" style="margin-top:8px"><button class="small-btn go" data-demo-login="member">👤 ' + T('示範會員') + '</button>' +
      '<button class="small-btn go" data-demo-login="admin">🧰 ' + T('管理員') + '</button></div>' +
      '<div class="stock" style="margin-top:6px">' + T('會員') + ' member@seawater.example / member1234<br>' + T('管理員') + ' admin@seawater.example / admin1234</div></div>';
    UI.drawer({ owner: 'auth', title: '會員登入', help: 'jwt', body: body });
  }

  function submit(form) {
    var data = {};
    new FormData(form).forEach(function (v, k) { data[k] = v; });
    var action = form.id === 'loginForm' ? 'login' : 'register';
    var btn = form.querySelector('button[type=submit]');
    UI.busy(btn, Api.call(action, data)).then(function (res) {
      setSession(res);
      UI.toast(T('歡迎，{name}', { name: res.user.name }));
      done();
    }).catch(function (e) { $('authMsg').innerHTML = UI.errorHtml(e); });
  }

  function demoLogin(role, btn) {
    UI.busy(btn, Api.call('demoLogin', { role: role })).then(function (res) {
      setSession(res);
      UI.toast(T('已登入：{name}', { name: res.user.name }));
      done();
    }).catch(function (e) { UI.toast(e.message); });
  }

  function done() {
    var after = openLogin.after;
    openLogin.after = null;
    if (after) after(); else openAccount();
  }

  // ---------- 會員資訊 ----------
  function openAccount() {
    var u = UI.state.user;
    if (!u) return openLogin();
    var d = decoded();
    var expText = '';
    if (d && d.payload.exp) {
      var mins = Math.max(0, Math.round((d.payload.exp * 1000 - Date.now()) / 60000));
      expText = new Date(d.payload.exp * 1000).toLocaleString(I18n.locale()) + T('（約 {n} 分鐘後）', { n: mins });
    }
    var parts = (token() || '').split('.');
    UI.drawer({
      owner: 'account', title: '會員資訊', help: 'jwt',
      body:
        '<p><b>' + esc(u.name) + '</b>　<span class="status">' + (u.role === 'admin' ? T('管理員') : T('一般會員')) + '</span> ' + UI.help('rbac', '角色權限') +
        '<br><span class="stock">' + esc(u.email) + '・' + esc(u.phone) + '</span></p>' +
        (window.Orders ? '<button class="ghost" data-my-orders>📦 ' + T('我的訂單') + '</button>' : '') +
        (u.role === 'admin' && window.Admin ? '<button class="ghost" data-open-admin>🧰 ' + T('進入管理後台') + '</button>' : '') +
        '<h3 style="margin:20px 0 6px;font-size:15px">🔑 ' + T('目前的 JWT') + ' ' + UI.help('jwt', 'JWT 登入流程') + '</h3>' +
        '<div class="api-log"><pre style="word-break:break-all">' +
        '<span style="color:#d1495b">' + esc(parts[0]) + '</span>.<span style="color:#7b2cbf">' + esc(parts[1]) + '</span>.<span style="color:#1479a3">' + esc(parts[2]) + '</span></pre>' +
        '<div>Header</div><pre>' + esc(JSON.stringify(d && d.header, null, 2)) + '</pre>' +
        '<div>' + T('Payload（任何人都能解碼，不可放機密）') + '</div><pre>' + esc(JSON.stringify(d && d.payload, null, 2)) + '</pre>' +
        '<div>' + T('到期時間：') + esc(expText) + '</div></div>',
      foot: '<button class="ghost" data-logout>' + T('登出') + '</button>'
    });
  }

  function init() {
    // 啟動時以 token 還原登入狀態，並向後端確認仍有效
    var d = decoded();
    if (d && d.payload.exp * 1000 > Date.now()) {
      UI.state.user = { id: d.payload.sub, name: d.payload.name, email: d.payload.email, role: d.payload.role };
      Api.call('me').then(function (r) { UI.state.user = r.user; renderTop(); UI.emit('auth:changed', r.user); })
        .catch(function () { /* unauthorized 事件會處理登出 */ });
    } else if (token()) {
      localStorage.removeItem(TOKEN_KEY);
    }
    renderTop();

    Api.on('unauthorized', function () { logout('登入已失效，請重新登入'); });

    $('topSlot').addEventListener('click', function (e) {
      if (e.target.closest('#accountBtn')) openAccount();
      if (e.target.closest('#adminBtn') && window.Admin) Admin.open();
    });
    $('drawer').addEventListener('click', function (e) {
      var t = e.target.closest('[data-auth-tab]');
      if (t) openLogin(t.getAttribute('data-auth-tab'), openLogin.after);
      var dl = e.target.closest('[data-demo-login]');
      if (dl) demoLogin(dl.getAttribute('data-demo-login'), dl);
      if (e.target.closest('[data-logout]')) { logout('已登出'); UI.closeAll(); }
      if (e.target.closest('[data-my-orders]') && window.Orders) Orders.openMine();
      if (e.target.closest('[data-open-admin]') && window.Admin) { UI.closeAll(); Admin.open(); }
    });
    $('drawer').addEventListener('submit', function (e) {
      if (e.target.id === 'loginForm' || e.target.id === 'registerForm') { e.preventDefault(); submit(e.target); }
    });
  }

  return {
    init: init, openLogin: openLogin, openAccount: openAccount, logout: logout,
    user: function () { return UI.state.user; }, renderTop: renderTop
  };
})();
