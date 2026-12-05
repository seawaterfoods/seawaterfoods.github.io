#!/usr/bin/env node
/**
 * GAS 部署層冒煙測試：模擬 Apps Script 的全域服務，載入 backend/ 下所有 .js（與 clasp push 的內容相同），
 * 執行 setup() → doGet / doPost → Telegram Webhook，確認整合程式沒有寫錯。
 *
 *   node tools/test-gas.mjs
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fakeSpreadsheet } from './lib/fake-sheets.mjs';

const root = join(fileURLToPath(import.meta.url), '..', '..');
const backend = join(root, 'projects', 'shop', 'backend');

function walk(dir) {
  return readdirSync(dir).flatMap(f => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.js') ? [p] : [];
  });
}

// ---------- 模擬 GAS 服務 ----------
const props = {};
const cacheStore = {};
const fetched = [];
const mails = [];
const triggers = [];
let lockHeld = false;
const ss = Object.assign(fakeSpreadsheet(), {
  getId: () => 'SHEET-1', getUrl: () => 'https://docs.google.com/spreadsheets/d/SHEET-1',
  getSheets: () => Object.values(ss._sheets), deleteSheet: () => {}
});

const gas = {
  console,
  PropertiesService: {
    getScriptProperties: () => ({
      getProperty: k => (k in props ? props[k] : null),
      setProperty: (k, v) => { props[k] = String(v); },
      getProperties: () => ({ ...props })
    })
  },
  SpreadsheetApp: { create: () => ss, openById: id => { assert.equal(id, 'SHEET-1'); return ss; }, flush: () => {} },
  LockService: {
    getScriptLock: () => ({
      tryLock: () => { if (lockHeld) return false; lockHeld = true; return true; },
      releaseLock: () => { lockHeld = false; }
    })
  },
  CacheService: {
    getScriptCache: () => ({
      get: k => cacheStore[k] ?? null, put: (k, v) => { cacheStore[k] = v; }, remove: k => { delete cacheStore[k]; }
    })
  },
  Utilities: { getUuid: () => randomUUID() },
  UrlFetchApp: {
    fetch: (url, opt) => {
      fetched.push({ url, body: JSON.parse(opt.payload) });
      const llm = url.includes('nvidia');
      return {
        getResponseCode: () => 200,
        getContentText: () => JSON.stringify(llm ? { choices: [{ message: { content: '（LLM）運費 160 元，滿 1500 免運' } }] } : { ok: true })
      };
    }
  },
  MailApp: { sendEmail: m => mails.push(m) },
  ScriptApp: {
    getProjectTriggers: () => triggers,
    deleteTrigger: t => triggers.splice(triggers.indexOf(t), 1),
    newTrigger: fn => {
      const b = { timeBased: () => b, atHour: () => b, everyDays: () => b, inTimezone: () => b, create: () => triggers.push({ getHandlerFunction: () => fn }) };
      return b;
    }
  },
  Logger: { log: () => {} },
  ContentService: {
    MimeType: { JSON: 'json' },
    createTextOutput: s => ({ setMimeType: () => ({ text: s }) })
  }
};

const context = vm.createContext(gas);
for (const f of walk(backend)) {
  vm.runInContext(readFileSync(f, 'utf8'), context, { filename: relative(backend, f) });
}

const post = body => JSON.parse(context.doPost({ postData: { contents: JSON.stringify(body) }, parameter: {} }).text);
const postTg = (update, tg) => context.doPost({ postData: { contents: JSON.stringify(update) }, parameter: { tg } });

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('setup：建立試算表、金鑰、示範資料與每日重置觸發器', () => {
  context.setup();
  assert.equal(props.SHEET_ID, 'SHEET-1');
  assert.equal(props.JWT_SECRET.length, 64);
  assert.ok(ss.getSheetByName('products'));
  assert.equal(triggers.length, 1);
  context.setup();                              // 重複執行不會重複安裝
  assert.equal(triggers.length, 1);
});

test('doGet 健康檢查；doPost 錯誤 JSON', () => {
  const r = JSON.parse(context.doGet().text);
  assert.equal(r.ok, true);
  assert.ok(r.actions > 20);
  const bad = JSON.parse(context.doPost({ postData: { contents: '{oops' } }).text);
  assert.equal(bad.code, 'BAD_REQUEST');
});

test('doPost：商品、登入、下單（經過可重入鎖）、管理員改狀態', () => {
  assert.ok(post({ action: 'shopInfo' }).products.length >= 10);
  const login = post({ action: 'login', email: 'admin@seawater.example', password: 'admin1234' });
  assert.equal(login.ok, true);
  const o = post({ action: 'createOrder', customer_name: '王', phone: '0911222333', address: '台北', payment: '轉帳', email: 'w@test.tw', requestId: 'g1', items: [{ product_id: 'P001', qty: 2 }] });
  assert.equal(o.ok, true, o.error);
  assert.equal(lockHeld, false);
  const again = post({ action: 'createOrder', customer_name: '王', phone: '0911222333', address: '台北', payment: '轉帳', requestId: 'g1', items: [{ product_id: 'P001', qty: 2 }] });
  assert.equal(again.order.order_id, o.order.order_id);
  const paid = post({ action: 'adminSetStatus', token: login.token, order_id: o.order.order_id, status: '已付款' });
  assert.equal(paid.order.status, '已付款', paid.error);
  assert.equal(lockHeld, false);
  assert.equal(post({ action: 'lookupOrder', order_id: o.order.order_id, phone: '0911222333' }).order.phone, '0911***333');
  const full = post({ action: 'adminOrders', token: login.token }).orders.find(x => x.order_id === o.order.order_id);
  assert.equal(full.phone, '0911222333');      // 前導 0 沒有被 Sheets 吃掉
});

test('Email：MAIL_ENABLED 未開啟時記錄失敗原因，開啟後實際寄出', () => {
  const token = post({ action: 'demoLogin', role: 'admin' }).token;
  let box = post({ action: 'adminOutbox', token }).mails;
  assert.ok(box.some(m => /^failed: MAIL_ENABLED/.test(m.status)));
  props.MAIL_ENABLED = 'true';
  post({ action: 'createOrder', customer_name: '李', phone: '0922333444', address: '台中', payment: '轉帳', email: 'lee@test.tw', requestId: 'g2', items: [{ product_id: 'P002', qty: 1 }] });
  assert.ok(mails.some(m => m.to === 'lee@test.tw'));
});

test('LLM：設定 NVIDIA_API_KEY 後客服改用 LLM，金鑰只出現在 Authorization header', () => {
  assert.equal(post({ action: 'chat', visitorId: 'visitor-gas-01', message: '運費？' }).messages[1].source, 'rules');
  props.NVIDIA_API_KEY = 'nvapi-test';
  context._gasService = null;
  const r = post({ action: 'chat', visitorId: 'visitor-gas-02', message: '運費？' });
  assert.equal(r.messages[1].source, 'llm');
  const call = fetched.find(f => f.url.includes('nvidia'));
  assert.equal(call.body.model, 'meta/llama-3.1-8b-instruct');
  assert.ok(!JSON.stringify(r).includes('nvapi-test'));
});

test('前端不能偽造 Telegram 身分', () => {
  const r = post({ action: 'chat', visitorId: 'tg_123456789', message: 'hi' });
  assert.equal(r.code, 'FORBIDDEN');
});

test('Telegram：驗證 secret、update_id 去重、回覆送回 Telegram', () => {
  props.TELEGRAM_BOT_TOKEN = '123:abc';
  context._gasService = null;
  const update = { update_id: 1001, message: { chat: { id: 555666777 }, from: { first_name: 'Amy' }, text: '運費多少' } };
  const before = fetched.length;
  postTg(update, 'wrong');
  assert.equal(fetched.length, before);                       // secret 錯誤 → 忽略
  postTg(update, props.TELEGRAM_WEBHOOK_SECRET);
  postTg(update, props.TELEGRAM_WEBHOOK_SECRET);              // 重送 → 去重
  const sent = fetched.slice(before).filter(f => f.url.includes('sendMessage'));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.chat_id, '555666777');
});

test('dailyReset：重置資料', () => {
  context.dailyReset();
  const token = post({ action: 'demoLogin', role: 'admin' }).token;
  assert.equal(post({ action: 'adminOrders', token }).orders.length, 0);
  assert.equal(lockHeld, false);
});

let failed = 0;
for (const t of tests) {
  try { t.fn(); console.log('  ✔ ' + t.name); }
  catch (e) { failed++; console.log('  ✘ ' + t.name + '\n    ' + String(e.stack || e).split('\n').slice(0, 5).join('\n    ')); }
}
console.log(`\n${tests.length - failed}/${tests.length} 通過（GAS 冒煙測試）`);
process.exit(failed ? 1 : 0);
