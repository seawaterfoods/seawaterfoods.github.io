// 在 Node 裡模擬 Google Sheets 的最小子集，用來測試 backend/gas/sheet-repo.js
// 模擬 Sheets 的自動轉型：看起來像數字的字串會變成數字、TRUE/FALSE 變布林；前置 ' 則保留文字
function coerce(v) {
  if (typeof v !== 'string') return v;
  if (v.startsWith("'")) return v.slice(1);
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  if (/^(true|false)$/i.test(v)) return v.toLowerCase() === 'true';
  return v;
}

function fakeSheet() {
  let cells = [];
  const width = () => Math.max(0, ...cells.map(r => r.length));
  const range = (r, c, nr, nc) => ({
    getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => {
      const v = (cells[r - 1 + i] || [])[c - 1 + j];
      return v === undefined ? '' : v;
    })),
    setValues: vals => {
      if (vals.length !== nr || vals.some(row => row.length !== nc)) throw new Error('setValues 尺寸不符');
      vals.forEach((row, i) => row.forEach((v, j) => {
        (cells[r - 1 + i] ||= [])[c - 1 + j] = coerce(v);
      }));
    }
  });
  return {
    getDataRange: () => range(1, 1, cells.length, width()),
    getRange: range,
    getLastRow: () => cells.length,
    appendRow: row => { cells.push(row.map(coerce)); },
    deleteRow: n => { cells.splice(n - 1, 1); },
    clearContents: () => { cells = []; },
    setFrozenRows: () => {},
    _cells: () => cells
  };
}

export function fakeSpreadsheet() {
  const sheets = {};
  return {
    getSheetByName: n => sheets[n] || null,
    insertSheet: n => (sheets[n] = fakeSheet()),
    _sheets: sheets
  };
}
