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
// NVIDIA API 的模擬：可由測試替換
let nvidia = body => {
  const last = body.messages[body.messages.length - 1];
  if (body.tools && last.role === 'user') {
    return { code: 200, body: { choices: [{ message: { content: null, tool_calls: [{ id: 'c1', type: 'function',
      function: { name: 'search_products', arguments: '{"keyword":"干貝"}' } }] } }], usage: { prompt_tokens: 50, completion_tokens: 5 } } };
  }
  return { code: 200, body: { choices: [{ message: { content: '<think>內部推理</think>（LLM）干貝還有貨' } }] } };
};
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
  Utilities: { getUuid: () => randomUUID(), sleep: () => {} },
  UrlFetchApp: {
    fetch: (url, opt) => {
      const body = JSON.parse(opt.payload);
      fetched.push({ url, body });
      if (!url.includes('nvidia')) return { getResponseCode: () => 200, getContentText: () => '{"ok":true}' };
      const r = nvidia(body);
      return { getResponseCode: () => r.code, getContentText: () => JSON.stringify(r.body) };
    }
  },
  MailApp: { sendEmail: m => mails.push(m) },
  ScriptApp: {
    getProjectTriggers: () => triggers,
    deleteTrigger: t => triggers.splice(triggers.indexOf(t), 1),
    newTrigger: fn => {
      const b = { timeBased: () => b, atHour: () => b, everyDays: () => b, everyHours: () => b, inTimezone: () => b, create: () => triggers.push({ getHandlerFunction: () => fn }) };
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
  assert.deepEqual(triggers.map(t => t.getHandlerFunction()).sort(), ['dailyReset', 'expirePendingOrders']);
  context.setup();                              // 重複執行不會重複安裝
  assert.equal(triggers.length, 2);
});

test('doGet 健康檢查；doPost 錯誤 JSON', () => {
  const r = JSON.parse(context.doGet().text);
  assert.equal(r.ok, true);
  assert.ok(r.actions > 20);
  const bad = JSON.parse(context.doPost({ postData: { contents: '{oops' } }).text);
  assert.equal(bad.code, 'BAD_REQUEST');
});

test('doPost：商品、登入、下單、付款（付款在鎖內再改狀態＝可重入鎖）；Live 管理員唯讀', () => {
  assert.ok(post({ action: 'shopInfo' }).products.length >= 10);
  const login = post({ action: 'login', email: 'admin@seawater.example', password: 'admin1234' });
  assert.equal(login.ok, true);
  const o = post({ action: 'createOrder', customer_name: '王', phone: '0911222333', address: '台北', payment: '信用卡', email: 'w@test.tw', requestId: 'g1', items: [{ product_id: 'P001', qty: 2 }] });
  assert.equal(o.ok, true, o.error);
  assert.equal(lockHeld, false);
  const again = post({ action: 'createOrder', customer_name: '王', phone: '0911222333', address: '台北', payment: '信用卡', requestId: 'g1', items: [{ product_id: 'P001', qty: 2 }] });
  assert.equal(again.order.order_id, o.order.order_id);
  const paid = post({ action: 'payOrder', order_id: o.order.order_id, phone: '0911222333', card: { number: '4242424242424242', exp: '12/39', cvc: '123' } });
  assert.equal(paid.order.status, '已付款', paid.error);
  assert.equal(lockHeld, false);
  assert.equal(post({ action: 'lookupOrder', order_id: o.order.order_id, phone: '0911222333' }).order.phone, '0911***333');   // 前導 0 沒有被 Sheets 吃掉
  // Live 的管理員帳密公開，所以是唯讀：看得到訂單但個資遮罩，不能改狀態
  assert.equal(login.user.role, 'demo-admin');
  assert.equal(post({ action: 'adminSetStatus', token: login.token, order_id: o.order.order_id, status: '已出貨' }).code, 'FORBIDDEN');
  const masked = post({ action: 'adminOrders', token: login.token }).orders.find(x => x.order_id === o.order.order_id);
  assert.equal(masked.phone, '0911***333');
  assert.equal(masked.address, '');
});

test('Email：MAIL_ENABLED 未開啟時記錄失敗原因，開啟後實際寄出', () => {
  const token = post({ action: 'demoLogin', role: 'admin' }).token;
  let box = post({ action: 'adminOutbox', token }).mails;
  assert.ok(box.some(m => /^failed: MAIL_ENABLED/.test(m.status)));
  props.MAIL_ENABLED = 'true';
  post({ action: 'createOrder', customer_name: '李', phone: '0922333444', address: '台中', payment: '轉帳', email: 'lee@test.tw', requestId: 'g2', items: [{ product_id: 'P002', qty: 1 }] });
  assert.ok(mails.some(m => m.to === 'lee@test.tw'));
});

test('LLM：設定 NVIDIA_API_KEY 後走 ReAct 工具迴圈；金鑰不外洩；<think> 被清掉', () => {
  assert.equal(post({ action: 'chat', visitorId: 'visitor-gas-01', message: '運費？' }).messages[1].source, 'rules');
  props.NVIDIA_API_KEY = 'nvapi-test';
  context._gasService = null;
  const r = post({ action: 'chat', visitorId: 'visitor-gas-02', message: '干貝還有貨嗎' });
  assert.equal(r.messages[1].source, 'llm');
  assert.equal(r.messages[1].content, '（LLM）干貝還有貨');
  const calls = fetched.filter(f => f.url.includes('nvidia'));
  assert.equal(calls[0].body.model, 'nvidia/nemotron-3.5-lightning-30b-a3b');
  assert.ok(calls[0].body.tools.length >= 7);
  assert.ok(calls[1].body.messages.some(m => m.role === 'tool' && m.content.includes('北海道生食級干貝')));
  assert.ok(!JSON.stringify(r).includes('nvapi-test'));
});

test('LLM：5xx 重試、主模型失敗改用備援模型，嘗試紀錄寫進 AI 追蹤', () => {
  const tried = [];
  nvidia = body => {
    tried.push(body.model);
    if (body.model.startsWith('nvidia/')) return { code: 503, body: {} };
    return { code: 200, body: { choices: [{ message: { content: '備援回覆' } }] } };
  };
  const r = post({ action: 'chat', visitorId: 'visitor-gas-03', message: '你好' });
  assert.equal(r.messages[1].content, '備援回覆');
  assert.deepEqual(tried, ['nvidia/nemotron-3.5-lightning-30b-a3b', 'nvidia/nemotron-3.5-lightning-30b-a3b',
    'nvidia/nemotron-3.5-lightning-30b-a3b', 'mistralai/mistral-large-4-1t-a52b']);
  const token = post({ action: 'demoLogin', role: 'admin' }).token;
  const id = post({ action: 'adminTraces', token }).traces[0].trace_id;
  const llmStep = post({ action: 'adminTrace', token, trace_id: id }).trace.steps.find(s => s.type === 'llm');
  assert.equal(llmStep.attempts.length, 4);
  assert.equal(llmStep.model, 'mistralai/mistral-large-4-1t-a52b');

  tried.length = 0;
  nvidia = body => { tried.push(body.model); return { code: 400, body: {} }; };     // 4xx 不重試
  const d = post({ action: 'chat', visitorId: 'visitor-gas-04', message: '運費？' });
  assert.equal(d.messages[1].source, 'rules');
  assert.equal(tried.length, 2);                                                   // 主模型 1 次 + 備援 1 次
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
