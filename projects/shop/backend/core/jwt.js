/**
 * JWT（JSON Web Token，RFC 7519）HS256 簽發與驗證。
 *
 *   token = base64url(header) + "." + base64url(payload) + "." + base64url(HMAC-SHA256(secret, 前兩段))
 *
 * Java 對照：io.jsonwebtoken（jjwt）
 *   Jwts.builder().subject(id).claim("role", role).expiration(exp).signWith(key).compact()
 *   Jwts.parser().verifyWith(key).build().parseSignedClaims(token)
 */
var ShopJwt = (function () {
  'use strict';
  var C = ShopCrypto;

  function encodeJson(obj) { return C.base64Url(C.utf8(JSON.stringify(obj))); }
  function decodeJson(part) { return JSON.parse(C.fromUtf8(C.fromBase64Url(part))); }

  function sign(payload, secret) {
    var head = encodeJson({ alg: 'HS256', typ: 'JWT' });
    var body = encodeJson(payload);
    var sig = C.base64Url(C.hmacSha256(secret, head + '.' + body));
    return head + '.' + body + '.' + sig;
  }

  /**
   * 驗證成功回傳 payload，失敗丟出 Error（message 說明原因）。
   * @param nowSec 目前時間（秒），方便測試時注入
   */
  function verify(token, secret, nowSec) {
    var parts = String(token || '').split('.');
    if (parts.length !== 3) throw new Error('格式錯誤');

    var header;
    try { header = decodeJson(parts[0]); } catch (e) { throw new Error('格式錯誤'); }
    // 只接受 HS256：防止 alg=none 或換演算法的攻擊
    if (header.alg !== 'HS256') throw new Error('不支援的演算法');

    var expected = C.base64Url(C.hmacSha256(secret, parts[0] + '.' + parts[1]));
    if (!C.safeEqual(expected, parts[2])) throw new Error('簽章不符');

    var payload;
    try { payload = decodeJson(parts[1]); } catch (e) { throw new Error('格式錯誤'); }
    if (typeof payload.exp !== 'number' || payload.exp <= nowSec) throw new Error('已過期');
    if (typeof payload.nbf === 'number' && payload.nbf > nowSec) throw new Error('尚未生效');
    return payload;
  }

  /** 不驗簽，只解出 payload（前端顯示用，不可用於授權判斷） */
  function decode(token) {
    var parts = String(token || '').split('.');
    return { header: decodeJson(parts[0]), payload: decodeJson(parts[1]) };
  }

  return { sign: sign, verify: verify, decode: decode };
})();
