#!/usr/bin/env node
/**
 * 吃什麼抽抽樂 後端核心測試（不需安裝套件，Node 18+）
 *
 *   node tools/test-meal.mjs
 *
 * 以 node:vm 載入與瀏覽器完全相同的 projects/meal-draw/backend/core/*.js，
 * 注入記憶體 Repository、固定時鐘與固定種子的亂數，直接呼叫 service.handle()。
 * 測試檔在 tools/tests-meal/*.mjs，各自 export default (test, helpers) => {}。
 * 也用 vm 載入前端的 js/demo-backend.js 與 js/api.js，換上假的 localStorage，
 * 測 Demo 後端與 Api.call 遇到儲存空間被封鎖、空間滿了或內容被改壞時的處理（tests-meal/05-demo-backend.test.mjs）。
 *
 * Java 對照：@SpringBootTest + MockMvc，Clock 用 Clock.fixed、Random 用固定種子。
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const root = join(fileURLToPath(import.meta.url), '..', '..');
const core = join(root, 'projects', 'meal-draw', 'backend', 'core');

// ---------- 載入核心程式（順序與 index.html 相同；modules 依字母順序） ----------
function loadCore(globals = {}) {
  const context = vm.createContext({ console, ...globals });
  const run = (dir, f) => vm.runInContext(readFileSync(join(dir, f), 'utf8'), context, { filename: f });
  for (const f of ['enums.js', 'seed.js', 'place.js', 'schema.js', 'engine.js']) run(core, f);
  const modules = readdirSync(join(core, 'modules')).filter(f => f.endsWith('.js')).sort();
  for (const f of modules) run(join(core, 'modules'), f);
  run(core, 'service.js');
  return context;
}

/**
 * 載入核心，再在同一個 context 載入前端檔（例如 demo-backend.js、api.js），回傳 context。
 * globals 放瀏覽器才有的東西，例如假的 localStorage、setTimeout，用來測 Demo 後端與 Api.call 怎麼處理儲存空間出錯。
 * demo-backend.js 載入時只定義函式，不碰 localStorage，所以只用 createCounter 時不必給 localStorage。
 *
 * 傳了 setTimeout 時會包一層：回呼丟出的例外記進 context.timerErrors，不會讓整個測試程式崩潰，
 * 測試可以斷言它是空的（瀏覽器裡這種例外只會出現在 console，Promise 也不會失敗）。
 */
function loadFrontend(files, globals = {}) {
  const timerErrors = [];
  if (globals.setTimeout) {
    const realSetTimeout = globals.setTimeout;
    globals = {
      ...globals,
      setTimeout: (fn, ms) => realSetTimeout(() => { try { fn(); } catch (e) { timerErrors.push(e); } }, ms)
    };
  }
  const context = loadCore(globals);
  context.timerErrors = timerErrors;
  const dir = join(root, 'projects', 'meal-draw', 'js');
  for (const f of files) vm.runInContext(readFileSync(join(dir, f), 'utf8'), context, { filename: f });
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
  // 核心與 js/demo-backend.js 載入同一個 context：計數器直接用 Demo 的實作（createCounter），只把時鐘換成固定時鐘
  const ctx = loadFrontend(['demo-backend.js']);
  const clock = { now: opt.now || at('2026-12-22 12:00') };
  const counter = ctx.DemoBackend.createCounter(() => clock.now.getTime());
  const errors = [];
  const deps = {
    repo: memoryRepo(),
    random: seeded(opt.seed ?? 42),
    now: () => new Date(clock.now.getTime()),
    counter,
    logError: (e, req) => { errors.push({ error: e, req }); if (!opt.quietErrors) console.error(e); },
    ...opt.deps
  };
  const service = ctx.createMealService(deps);
  service.seed();
  const call = (action, data = {}, meta) => JSON.parse(JSON.stringify(service.handle({ action, ...data }, meta)));
  const setNow = s => { clock.now = typeof s === 'string' ? at(s) : s; };
  return { service, call, deps, ctx, setNow, clock, errors };
}

// ---------- 測試 ----------
const tests = [];
const test = (name, fn) => tests.push({ name, fn });

const testDir = join(root, 'tools', 'tests-meal');
const files = readdirSync(testDir).filter(f => f.endsWith('.mjs')).sort();
for (const f of files) {
  const mod = await import('file://' + join(testDir, f).replace(/\\/g, '/'));
  mod.default(test, { createTestService, assert, at, seeded, loadFrontend });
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
