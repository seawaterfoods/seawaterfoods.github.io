/**
 * 店家來源、營業時間、距離、台北時間。
 *
 * - MealPlaces.source(defs)：假的店家來源，nearby(lat, lng, 半徑) 與 byRef(ref)。
 *   店名、座標、營業時間只從這裡來，不進資料表；之後接真實地圖服務時只換掉這個實作。
 * - 營業時間：每天一段 [open, close)，可跨過午夜（11:00-02:00）。距離關門不到 30 分鐘視為不營業。
 * - 時間一律換算成台北時間（UTC+8，台灣沒有日光節約時間，所以固定加 8 小時即可）。
 *
 * Java 對照：PlaceSource 介面 + FakePlaceSource、OpeningHours、Distance（haversine）、
 *           Clock 設成 Asia/Taipei。
 */
var MealPlaces = (function () {
  'use strict';

  var DAY_MIN = 24 * 60;
  var CLOSING_MARGIN_MIN = 30;
  var TZ_OFFSET_MS = 8 * 3600 * 1000;
  var DAYS = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];

  function pad(n) { return (n < 10 ? '0' : '') + n; }

  /**
   * 台北時間的各部分。
   * @return {ymd:'2026-12-22', dow:0～6（0 是星期日）, sec:當天第幾秒, dayStart:當天 00:00 的毫秒}
   */
  function taipei(date) {
    var ms = (date instanceof Date ? date.getTime() : Number(date));
    var d = new Date(ms + TZ_OFFSET_MS);
    var sec = d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds();
    return {
      ymd: d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()),
      dow: d.getUTCDay(),
      sec: sec,
      dayStart: ms - sec * 1000 - d.getUTCMilliseconds()
    };
  }

  function toMinutes(hhmm) {
    var m = /^(\d{2}):(\d{2})$/.exec(String(hhmm).trim());
    if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new Error('營業時間格式應為 HH:mm-HH:mm 或 ALWAYS：' + hhmm);
    return Number(m[1]) * 60 + Number(m[2]);
  }

  /** 全部天數同一段時間，closedDays（MONDAY…SUNDAY）公休；格式不對或公休日不在 DAYS 裡就丟錯。 */
  function parseHours(hours, closedDays) {
    if (String(hours).trim().toUpperCase() === 'ALWAYS') return { always: true, periods: {} };
    var parts = String(hours).split('-');
    if (parts.length !== 2) throw new Error('營業時間格式應為 HH:mm-HH:mm 或 ALWAYS：' + hours);
    var open = toMinutes(parts[0]), close = toMinutes(parts[1]);
    if (close <= open) close += DAY_MIN;            // 隔天關門
    (closedDays || []).forEach(function (day) {
      if (DAYS.indexOf(day) < 0) throw new Error('公休日應為 MONDAY～SUNDAY：' + day);
    });
    var periods = {};
    DAYS.forEach(function (day, i) {
      if ((closedDays || []).indexOf(day) < 0) periods[i] = { open: open, close: close };
    });
    return { always: false, periods: periods, text: String(hours).trim(), closedDays: closedDays || [] };
  }

  function openPeriod(h, date) {
    if (h.always) return null;
    var t = taipei(date);
    var today = h.periods[t.dow];
    if (today && t.sec >= today.open * 60 && t.sec <= (today.close - CLOSING_MARGIN_MIN) * 60) return today;
    // 前一天開始、跨過午夜的時段
    var yesterday = h.periods[(t.dow + 6) % 7];
    if (yesterday && yesterday.close > DAY_MIN && t.sec + DAY_MIN * 60 <= (yesterday.close - CLOSING_MARGIN_MIN) * 60) {
      return yesterday;
    }
    return null;
  }

  function isOpenAt(h, date) { return h.always || !!openPeriod(h, date); }

  /** 目前營業中的時段的關門時間 HH:mm；24 小時營業或目前不營業時回傳 null。 */
  function closesAt(h, date) {
    var p = openPeriod(h, date);
    if (!p) return null;
    var c = p.close % DAY_MIN;
    return pad(Math.floor(c / 60)) + ':' + pad(c % 60);
  }

  /** 兩點間的 haversine 距離，四捨五入成整數公尺。 */
  function meters(lat1, lng1, lat2, lng2) {
    var R = 6371000, rad = Math.PI / 180;
    var dLat = (lat2 - lat1) * rad, dLng = (lng2 - lng1) * rad;
    var a = Math.pow(Math.sin(dLat / 2), 2) +
      Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.pow(Math.sin(dLng / 2), 2);
    return Math.round(2 * R * Math.asin(Math.min(1, Math.sqrt(a))));
  }

  /** 假的店家來源：defs 是 MealSeed.places 的格式。 */
  function source(defs) {
    var byRef = {};
    var list = defs.map(function (d) {
      var p = { ref: d[0], name: d[1], kind: d[2], lat: d[3], lng: d[4], hours: parseHours(d[5], d[6]) };
      byRef[p.ref] = p;
      return p;
    });
    list.sort(function (a, b) { return a.ref < b.ref ? -1 : 1; });
    return {
      nearby: function (lat, lng, radius) {
        return list.filter(function (p) { return meters(lat, lng, p.lat, p.lng) <= radius; });
      },
      byRef: function (ref) { return byRef[ref] || null; },
      all: function () { return list.slice(); }
    };
  }

  return {
    taipei: taipei, parseHours: parseHours, isOpenAt: isOpenAt, closesAt: closesAt,
    meters: meters, source: source, DAYS: DAYS
  };
})();
