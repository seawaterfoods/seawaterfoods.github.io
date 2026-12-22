#!/usr/bin/env node
/**
 * 吃什麼抽抽樂 後端核心測試（不需安裝套件，Node 18+）
 *
 *   node tools/test-meal.mjs
 *
 * 以 node:vm 載入與瀏覽器完全相同的 projects/meal-draw/backend/core/*.js，
 * 注入記憶體 Repository、固定時鐘與固定種子的亂數，直接呼叫 service.handle()。
 * 測試檔在 tools/tests-meal/*.mjs，各自 export default (test, helpers) => {}。
 *
 * Java 對照：@SpringBootTest + MockMvc，Clock 用 Clock.fixed、Random 用固定種子。
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

const root = join(fileURLToPath(import.meta.url), '..', '..');
const core = join(root, 'projects', 'meal-draw', 'backend', 'core');
const shopCore = join(root, 'projects', 'shop', 'backend', 'core');

// ---------- 載入核心程式（順序與 index.html 相同；modules 依字母順序） ----------
function loadCore() {
  const context = vm.createContext({ console });
  const run = (dir, f) => vm.runInContext(readFileSync(join(dir, f), 'utf8'), context, { filename: f });
  run(shopCore, 'crypto.js');
  run(shopCore, 'jwt.js');
  for (const f of ['enums.js', 'seed.js', 'place.js', 'schema.js', 'engine.js']) {
    try { run(core, f); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  const modules = readdirSync(join(core, 'modules')).filter(f => f.endsWith('.js')).sort();
  for (const f of modules) run(join(core, 'modules'), f);
  run(core, 'service.js');
  return context;
}

export function memoryRepo() {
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
    reset: data => { tables = copy(data); },
    dump: () => copy(tables)
  };
}

/** 固定種子的亂數（mulberry32），同一個種子每次抽出的順序都一樣 */
export function seeded(seed = 42) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 台北時間字串 → Date，例如 at('2026-12-22 12:00')（2026-12-22 是星期二） */
export const at = s => new Date(s.replace(' ', 'T') + ':00+08:00');

export function createTestService(opt = {}) {
  const ctx = loadCore();
  const clock = { now: opt.now || at('2026-12-22 12:00') };
  const counters = {};
  const counter = {
    get: k => (counters[k] && counters[k].until > clock.now.getTime() ? counters[k].count : 0),
    incr: (k, ttl) => {
      const now = clock.now.getTime();
      if (!counters[k] || counters[k].until <= now) counters[k] = { count: 0, until: now + ttl * 1000 };
      return ++counters[k].count;
    }
  };
  const errors = [];
  const deps = {
    repo: memoryRepo(),
    randomHex: n => randomBytes(Math.ceil(n / 2)).toString('hex').slice(0, n),
    random: seeded(opt.seed ?? 42),
    secret: 'test-secret',
    now: () => new Date(clock.now.getTime()),
    counter,
    logError: e => { errors.push(e); if (!opt.quietErrors) console.error(e); },
    config: { pbkdf2Iterations: 10 },
    ...opt.deps
  };
  const service = ctx.createMealService(deps);
  service.seed();
  const call = (action, data = {}, meta) => JSON.parse(JSON.stringify(service.handle({ action, ...data }, meta)));
  const tokens = {};
  /** 以示範帳號登入後呼叫 */
  const as = (username, action, data = {}) => {
    if (!tokens[username]) {
      const r = call('login', { username, password: 'demo-' + username });
      assert.equal(r.ok, true, '登入失敗：' + username);
      tokens[username] = r.token;
    }
    return call(action, { ...data, token: tokens[username] });
  };
  const setNow = s => { clock.now = typeof s === 'string' ? at(s) : s; };
  return { service, call, as, deps, ctx, setNow, clock, errors };
}

// ---------- 測試 ----------
const tests = [];
const test = (name, fn) => tests.push({ name, fn });

const testDir = join(root, 'tools', 'tests-meal');
const files = readdirSync(testDir).filter(f => f.endsWith('.mjs')).sort();
for (const f of files) {
  const mod = await import('file://' + join(testDir, f).replace(/\\/g, '/'));
  mod.default(test, { createTestService, assert, at, seeded });
}

let failed = 0;
for (const t of tests) {
  try {
    await t.fn();
    console.log('  ✔ ' + t.name);
  } catch (e) {
    failed++;
    console.log('  ✘ ' + t.name + '\n    ' + (e.stack || e).toString().split('\n').slice(0, 5).join('\n    '));
  }
}
console.log(`\n${tests.length - failed}/${tests.length} 通過`);
process.exit(failed ? 1 : 0);
