/**
 * Google Sheets 資料存取（Repository 實作）
 *
 * 每張表一個工作表，第一列是欄位名稱。
 * - 寫入時每個值都加上前置單引號 '，強制存成文字：
 *   否則手機 0911222333 會變成數字 911222333、訂單編號可能被當成日期
 * - 讀出來一律是字串，核心程式用 Number() / ctx.bool() 轉型
 * - 同一次執行內快取整張表；取得鎖之後呼叫 clearCache() 重新讀取，確保拿到最新資料
 * - 新增用 appendRow（Sheets 端是原子操作，兩個請求同時新增也不會互相覆蓋）
 * - 修改前重新讀取主鍵欄位定位列號，避免快取過期寫錯列
 *
 * Java 對照：Spring Data JPA Repository；JPA 一級快取（persistence context）
 */
function SheetRepo(ss) {
  var cache = {};

  function columns(table) {
    var cols = ShopSchema[table];
    if (!cols) throw new Error('未知的資料表：' + table);
    return cols;
  }

  function sheetOf(table) {
    var sh = ss.getSheetByName(table);
    if (!sh) {
      sh = ss.insertSheet(table);
      sh.getRange(1, 1, 1, columns(table).length).setValues([columns(table)]);
      sh.setFrozenRows(1);
    }
    return sh;
  }

  function cell(v) {
    if (v === null || v === undefined || v === '') return '';
    if (typeof v === 'object') v = JSON.stringify(v);
    return "'" + String(v);
  }

  function toRow(table, obj) {
    return columns(table).map(function (c) { return cell(obj[c]); });
  }

  function load(table) {
    if (cache[table]) return cache[table];
    var sh = sheetOf(table);
    var values = sh.getDataRange().getValues();
    var header = (values[0] || []).map(String);
    var rows = values.slice(1).filter(function (r) { return r.join('') !== ''; }).map(function (r) {
      var o = {};
      header.forEach(function (h, i) { if (h) o[h] = r[i] === undefined || r[i] === null ? '' : String(r[i]); });
      return o;
    });
    cache[table] = { sheet: sh, header: header, rows: rows };
    return cache[table];
  }

  function copy(o) { return JSON.parse(JSON.stringify(o)); }

  /** 重新讀主鍵欄位，回傳工作表上的列號（從 1 起算；找不到回 -1） */
  function findRowNumber(t, key, id) {
    var col = t.header.indexOf(key) + 1;
    var last = t.sheet.getLastRow();
    if (col < 1 || last < 2) return -1;
    var keys = t.sheet.getRange(2, col, last - 1, 1).getValues();
    for (var i = 0; i < keys.length; i++) if (String(keys[i][0]) === String(id)) return i + 2;
    return -1;
  }

  return {
    list: function (table) { return copy(load(table).rows); },

    insert: function (table, row) {
      var t = load(table);
      t.sheet.appendRow(toRow(table, row));
      var stored = {};
      columns(table).forEach(function (c) { stored[c] = cell(row[c]).replace(/^'/, ''); });
      t.rows.push(stored);
      return copy(stored);
    },

    update: function (table, key, id, patch) {
      var t = load(table);
      var rowNo = findRowNumber(t, key, id);
      if (rowNo < 0) return null;
      var current = t.sheet.getRange(rowNo, 1, 1, t.header.length).getValues()[0];
      var obj = {};
      t.header.forEach(function (h, i) { obj[h] = String(current[i]); });
      Object.keys(patch).forEach(function (k) { obj[k] = cell(patch[k]).replace(/^'/, ''); });
      t.sheet.getRange(rowNo, 1, 1, t.header.length).setValues([t.header.map(function (h) { return cell(obj[h]); })]);
      var idx = -1;
      t.rows.forEach(function (r, i) { if (String(r[key]) === String(id)) idx = i; });
      if (idx >= 0) t.rows[idx] = obj; else t.rows.push(obj);
      return copy(obj);
    },

    remove: function (table, key, id) {
      var t = load(table);
      var rowNo;
      while ((rowNo = findRowNumber(t, key, id)) > 0) t.sheet.deleteRow(rowNo);
      t.rows = t.rows.filter(function (r) { return String(r[key]) !== String(id); });
    },

    /** 清空所有表並寫入初始資料（一次 setValues，比逐列 appendRow 快很多） */
    reset: function (data) {
      Object.keys(ShopSchema).forEach(function (table) {
        var cols = columns(table);
        var sh = sheetOf(table);
        sh.clearContents();
        var rows = [cols].concat((data[table] || []).map(function (r) { return toRow(table, r); }));
        sh.getRange(1, 1, rows.length, cols.length).setValues(rows);
      });
      cache = {};
    },

    clearCache: function () { cache = {}; }
  };
}
