#!/usr/bin/env node
/**
 * 檢查海味鮮市介面的英文字典有沒有漏翻：node tools/check-i18n.mjs
 *
 * 掃描 projects/shop 的 index.html 與 js/*.js，找出「會被 T() 翻譯的中文原文」：
 * - T('…') 的第一個參數
 * - 會在內部呼叫 T() 的參數：UI.help(x, '…')、stat(x, '…')、box('…')、title/label/hint/group: '…'、toast('…')、busy(…, '…')
 * - index.html 的 data-i18n / data-i18n-html / data-i18n-attr
 * 另外檢查 explain/ 的每篇說明都有 explain/en/ 英文版。
 * 有缺漏就列出來，結束碼 1。
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const shop = join(fileURLToPath(import.meta.url), '..', '..', 'projects', 'shop');
const ctx = vm.createContext({
  location: { search: '?lang=en', href: '' }, navigator: { language: 'en' },
  localStorage: { getItem: () => null, setItem() {} }, document: { documentElement: {} }
});
for (const f of ['backend/core/seed.js', 'js/i18n.js', 'js/i18n-en.js']) vm.runInContext(readFileSync(join(shop, f), 'utf8'), ctx, { filename: f });
const I18n = vm.runInContext('I18n', ctx);

const CJK = /[一-鿿]/;
const found = new Map();
const add = (s, where) => { if (CJK.test(s) && !found.has(s)) found.set(s, where); };

const LIT = String.raw`'((?:[^'\\\n]|\\.)*)'`;
const rules = [
  String.raw`\bT\(\s*` + LIT,
  String.raw`UI\.help\([^,)]+,\s*` + LIT,
  String.raw`\bstat\([^,]+,\s*` + LIT,
  String.raw`\bbox\(\s*` + LIT,
  String.raw`\b(?:title|label|hint|group):\s*` + LIT,
  String.raw`toast\(\s*` + LIT,
  String.raw`busy\([^;]*?,\s*` + LIT + String.raw`\)`
].map(s => new RegExp(s, 'g'));

const js = readdirSync(join(shop, 'js')).filter(f => f.endsWith('.js') && !f.startsWith('i18n') && f !== 'demo-backend.js');
for (const f of js) {
  const src = readFileSync(join(shop, 'js', f), 'utf8').split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  for (const re of rules) for (const m of src.matchAll(re)) add(m[1].replace(/\\'/g, "'"), 'js/' + f);
}
const html = readFileSync(join(shop, 'index.html'), 'utf8');
for (const m of html.matchAll(/<(\w+)[^>]*\bdata-i18n(-html)?(?=[\s>])[^>]*>([^\n]*)<\/\1>/g)) add(m[3].trim(), 'index.html');
for (const m of html.matchAll(/<[^>]*data-i18n-attr="([^"]+)"[^>]*>/g)) {
  for (const a of m[1].split(',')) { const v = new RegExp(a + '="([^"]*)"').exec(m[0]); if (v) add(v[1], 'index.html'); }
}

const missing = [...found].filter(([s]) => !I18n.has(s));
console.log(`介面：掃到 ${found.size} 段文字，字典缺 ${missing.length} 段`);
for (const [s, where] of missing) console.log(`  ${where}: ${s}`);

const docs = readdirSync(join(shop, 'explain')).filter(f => f.endsWith('.md'));
const noEn = docs.filter(f => !existsSync(join(shop, 'explain', 'en', f)));
console.log(`說明文件：${docs.length} 篇，缺英文版 ${noEn.length} 篇` + (noEn.length ? '：' + noEn.join(', ') : ''));

process.exit(missing.length || noEn.length ? 1 : 0);
