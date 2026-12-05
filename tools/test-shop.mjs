#!/usr/bin/env node
/**
 * 海味鮮市後端核心測試（不需安裝套件，Node 18+）
 *
 *   node tools/test-shop.mjs           記憶體 Repository
 *   node tools/test-shop.mjs --sheet   GAS 的 SheetRepo + 模擬試算表（值一律轉成字串）
 *
 * 以 node:vm 載入與 GAS／瀏覽器完全相同的 backend/core/*.js，
 * 注入記憶體版 Repository 後直接呼叫 service.handle()。
 * Java 對照：@SpringBootTest + InMemory Repository，或 Service 層單元測試搭配 Mockito。
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { fakeSpreadsheet } from './lib/fake-sheets.mjs';

const USE_SHEET = process.argv.includes('--sheet');

const root = join(fileURLToPath(import.meta.url), '..', '..');
const core = join(root, 'projects', 'shop', 'backend', 'core');

// ---------- 載入核心程式（順序與 index.html 相同） ----------
function loadCore() {
  const context = vm.createContext({ console });
  const files = ['crypto.js', 'jwt.js', 'schema.js', 'seed.js'];
  const modules = readdirSync(join(core, 'modules')).filter(f => f.endsWith('.js')).sort().map(f => 'modules/' + f);
  for (const f of [...files, ...modules, 'service.js']) {
    vm.runInContext(readFileSync(join(core, f), 'utf8'), context, { filename: f });
  }
  // GAS 的 Sheets Repository（只定義函式，不會呼叫任何 GAS API）
  vm.runInContext(readFileSync(join(core, '..', 'gas', 'sheet-repo.js'), 'utf8'), context, { filename: 'gas/sheet-repo.js' });
  return context;
}

function memoryRepo() {
  let tables = {};
  const copy = o => JSON.parse(JSON.stringify(o));
  const rows = t => (tables[t] ||= []);
  return {
    list: t => copy(rows(t)),
    insert: (t, r) => { rows(t).push(copy(r)); return copy(r); },
    update: (t, k, id, patch) => {
      const r = rows(t).find(x => String(x[k]) === String(id));
      if (!r) return null;
      Object.assign(r, patch);
      return copy(r);
    },
    remove: (t, k, id) => { tables[t] = rows(t).filter(x => String(x[k]) !== String(id)); },
    reset: data => { tables = copy(data); }
  };
}

export function createTestService(extraDeps = {}) {
  const ctx = loadCore();
  const sent = { mail: [], telegram: [] };
  const cool = {};
  const counters = {};
  const counter = {
    get: k => (counters[k] && counters[k].until > Date.now() ? counters[k].count : 0),
    incr: (k, ttl) => {
      if (!counters[k] || counters[k].until <= Date.now()) counters[k] = { count: 0, until: Date.now() + ttl * 1000 };
      return ++counters[k].count;
    },
    clear: k => { delete counters[k]; }
  };
  const deps = {
    // --sheet：改用 GAS 的 SheetRepo + 模擬試算表，驗證「所有值都是字串」時核心程式仍正確
    repo: USE_SHEET ? ctx.SheetRepo(fakeSpreadsheet()) : memoryRepo(),
    randomHex: n => randomBytes(Math.ceil(n / 2)).toString('hex').slice(0, n),
    secret: 'test-secret',
    now: () => new Date(),
    cooldown: (key, sec) => { const now = Date.now(); if (cool[key] > now) return false; cool[key] = now + sec * 1000; return true; },
    counter,
    mail: m => sent.mail.push(m),
    telegramSend: (chatId, text) => sent.telegram.push({ chatId, text }),
    logError: e => console.error(e),
    ...extraDeps
  };
  const service = ctx.createShopService(deps);
  service.seed();
  const call = (action, data = {}) => JSON.parse(JSON.stringify(service.handle({ action, ...data })));
  return { service, call, deps, sent, ctx };
}

// ---------- 測試 ----------
const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('shopInfo 回傳上架商品與運費規則', () => {
  const { call } = createTestService();
  const r = call('shopInfo');
  assert.equal(r.ok, true);
  assert.ok(r.products.length >= 10);
  assert.deepEqual(r.shipping, { fee: 160, freeThreshold: 1500 });
  assert.ok(r.categories.includes('蝦蟹貝'));
});

test('未知 action 回傳 NOT_FOUND', () => {
  const { call } = createTestService();
  const r = call('noSuchAction');
  assert.equal(r.ok, false);
  assert.equal(r.code, 'NOT_FOUND');
  assert.equal(r.status, 404);
});

// 其他模組的測試放在 tools/tests/*.mjs，各自 export default (test, helpers) => {}
const testDir = join(root, 'tools', 'tests');
let extra = [];
try { extra = readdirSync(testDir).filter(f => f.endsWith('.mjs')).sort(); } catch { /* 沒有額外測試 */ }
for (const f of extra) {
  const mod = await import('file://' + join(testDir, f).replace(/\\/g, '/'));
  mod.default(test, { createTestService, assert });
}

let failed = 0;
for (const t of tests) {
  try {
    await t.fn();
    console.log('  ✔ ' + t.name);
  } catch (e) {
    failed++;
    console.log('  ✘ ' + t.name + '\n    ' + (e.stack || e).toString().split('\n').slice(0, 4).join('\n    '));
  }
}
console.log(`\n${tests.length - failed}/${tests.length} 通過${USE_SHEET ? "（SheetRepo）" : ""}`);
process.exit(failed ? 1 : 0);
