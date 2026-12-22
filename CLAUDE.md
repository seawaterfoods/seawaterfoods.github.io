# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

The personal portfolio site served at https://seawaterfoods.github.io/ from `master`, root folder, via GitHub Pages. The site is **pure HTML + JS with no build step and no npm dependencies**; `.nojekyll` makes Pages publish the files as-is. All user-facing text and docs are in Traditional Chinese.

The site has these parts:
- **Home page:** `index.html`.
- **Blog:** `blog/`. Posts live in `blog/posts/*.md`, and `blog/posts.json` is generated from them.
- **Java practice browser:** `projects/java-practice/`. `files.json` is generated.
- **Seafood shop demo 海味鮮市:** `projects/shop/`. This is where most of the code is.
- **Meal draw demo 吃什麼抽抽樂:** `projects/meal-draw/`. A guest-only port of a separate Spring Boot project (meal-draw).
- **AI 應用開發 post:** `blog/posts/ai-development.md` (moved from `ai/`; `ai/index.html` now only redirects to it). Keep its facts in sync with the chat module (tools, limits, models), and don't add numbers or claims without a source. It links into the shop with `/projects/shop/?help=<topic>`, which opens that explainer.

## Documentation map

- `README.md` (Chinese): human-facing developer guide; structure, preview, blog, shop and meal-draw overviews, demo order, tests. Keep it in sync when adding features, topics, tools or top-level folders.
- `projects/shop/DEPLOY.md`: GAS deployment and updates (`clasp push --force` then `clasp deploy -i <id>`), Script Properties.
- This file: rules for AI tools. Don't duplicate README content here; link to it.

## Commands

Node 18+ is required. Nothing needs to be installed.

```bash
npx serve .                         # preview; must be served from repo root (absolute "/" paths, fetch() fails on file://)
node tools/build-index.mjs          # regenerate blog/posts.json + projects/java-practice/files.json
node tools/new-post.mjs <slug> "<title>" "Tag1,Tag2" Category

node tools/test-shop.mjs            # shop backend core tests, in-memory repo
node tools/test-shop.mjs --sheet    # same tests against gas/sheet-repo.js + fake spreadsheet (all values become strings)
node tools/test-gas.mjs             # GAS layer smoke test (mocks SpreadsheetApp, UrlFetchApp, CacheService, etc.)

node tools/test-meal.mjs            # meal-draw backend core tests (in-memory repo, fixed clock, seeded random)
```

**Generated indexes.** The CI workflow `.github/workflows/build-index.yml` regenerates and commits the index files on push. Run `build-index` locally only when you need to preview the result.

**Tests.** There is no test-filter flag.
- `test-shop.mjs` loads every `tools/tests/*.mjs` file; `test-meal.mjs` loads every `tools/tests-meal/*.mjs` file.
- When changing meal-draw, run both `test-meal.mjs` and `test-shop.mjs`.
- Each test file has the shape `export default (test, { createTestService, assert }) => {...}`.
- To run one area on its own, temporarily narrow the `readdirSync(testDir)` filter.

## Shop architecture (`projects/shop/`)

### One backend core, two runtimes

`backend/core/` contains crypto, jwt, schema, seed, `modules/*.js` and service. It is plain ES5-style JS with globals, and runs unchanged in three places:
- **Demo mode (default):** `index.html` loads it via `<script>` tags. `js/demo-backend.js` runs it in the browser against localStorage.
- **Live mode:** `clasp push` deploys `backend/` (core + `gas/`) to Google Apps Script, backed by Google Sheets. `config.js` `apiUrl` switches the frontend to Live mode.
- **Tests:** they load it with `node:vm`.

Rules that follow from this:
- **No platform APIs in core.** Never call browser APIs, GAS APIs (`SpreadsheetApp`, `UrlFetchApp`, …) or Node APIs from core. All side effects come through injected `deps`:
  - `repo`, `lock`, `now`, `randomHex`, `secret`, `counter`, `cooldown`
  - `mail`, `llm`, `telegramSend`, `logError`
  - `timeLeftMs`, `llmModels`, `config`
- **Where `deps` are built:**
  - GAS: `backend/gas/integrations.js` (`gasDeps`, `getService`).
  - Demo: `js/demo-backend.js`.
  - Tests: `tools/test-shop.mjs`.
- **Adding a module file:** add the `<script>` tag to `index.html` in dependency order. The tests load `modules/*.js` alphabetically and GAS loads files in its own order. So a module must not read another module's `ctx` values at registration time; read them lazily inside handlers (see `ctx.ORDER_STATUS` in admin.js).
- **Changing schema or seed shape:** bump `DB_VERSION` in `js/demo-backend.js` so existing browsers rebuild their data.

### Modules and routes

- **Registration:** each module does `ShopModules.push(function (ctx) { ... })`.
- **Routes:** declare them with `ctx.route(action, access, handler(req, user, meta))`.
- **Dispatch:** `service.handle(req, meta)` dispatches by `req.action` and enforces access (public, user, admin) using the JWT.
- **`meta`:** set only by server-side callers. For example, the Telegram webhook passes `{trusted: true, channel: 'telegram'}`. Never derive `meta` from request data.
- **`ctx.call(action, req, user, meta)`:** an internal call that skips the access check. The chat tools use it to reuse `createOrder` and similar routes.
- **Events:** `ctx.publish` / subscribe for cross-module side effects. For example, `notify.js` reacts to `order:created` and `order:status`.

### Persistence

- **Tables:** defined in `schema.js` (column list + key per table).
- **Live mode:** `gas/sheet-repo.js` maps each table to a sheet.
  - Every value is stored and read back as a string, so core code must tolerate that (`Number(...)`, `String(...)` comparisons). This is exactly what `--sheet` tests.
  - Sheets cells max out at 50k chars; AI traces are clipped to 45k.
- **Concurrency:** the oversell check and idempotency (`requestId`) rely on `deps.lock`. In GAS the lock is re-entrant (depth counter).

### AI customer service (`modules/chat*.js`)

The design is adapted from github.com/linyork/customer-service.

**ReAct loop**
- `chat.js` runs a ReAct loop of at most 5 turns. The last turn is sent without tools, which forces a text reply.
- The tools are defined in `chat-tools.js` and always return `{ok, ...}`.

**Identity and safety**
- Customer identity (`tctx`: visitorId, user, channel) is injected by the system and is never a model-supplied argument.
- `create_order` must match product ID to product name and is idempotent.
- Product and stock data come only from tools, never from the prompt. The FAQ table is in the system prompt.

**Rule model and degradation**
- `chat-rule-model.js` is a rule-based "model" with the same interface as the LLM, including returning `tool_calls`.
- Demo mode uses it, and Live mode degrades to it when the LLM fails.
- Trace status values:
  - `ok`: the LLM answered.
  - `degraded`: the rule model answered.
  - `fallback`: a fixed apology was returned.

**Traces**
- Every reply writes an `ai_traces` row.
- Traces are admin-only; visitor-facing responses never include `trace_id`.

**Live LLM**
- Calls go to NVIDIA build.nvidia.com (OpenAI-compatible) from `gas/integrations.js`.
- Retries happen only on 429, 5xx or connection errors, and only if enough GAS execution time is left.
- Then it tries a fallback model, and strips `<think>` blocks from replies.

**Human handoff**
- `/human` or the `request_human` tool sets `chat_sessions.mode = 'human'`.
- The frontend then polls `chatHistory`; GAS has no WebSocket.

### Frontend

- `js/ui-*.js` are IIFE globals with an `init()` that `js/main.js` calls.
- `js/api.js` `call(action, data, opt)` goes to either the demo backend or the GAS URL. The GAS request is a `text/plain` POST, which avoids a CORS preflight.

### Feature explainers

Every feature has a "?" button (`data-help="<topic>"`) that opens `explain/<topic>.md`. Topics are registered in the `TOPICS` list in `js/help.js`.

Each explainer contains, as `##` sections that become tabs:
- flow (mermaid);
- 本站實作 (this site's implementation);
- Java 21 + Spring Boot 3 code;
- 概念對照 (concept comparison);
- 面試重點 (interview points).

When a feature changes, update its explainer so the code snippets stay in sync. New features need a new topic plus an `.md` file.

### Internationalization (繁中 / English)

- `js/i18n.js` + `js/i18n-en.js`: the Chinese source string is the key. Wrap UI text in `T('中文', {vars})`; static HTML uses `data-i18n`, `data-i18n-html`, `data-i18n-attr`. Missing keys fall back to Chinese.
- Backend messages stay Chinese; `i18n-en.js` patterns rewrite messages with variables. Data values (order status, payment) stay Chinese and are translated only for display.
- English for sample products and FAQ lives in `ShopSeed.en` (seed.js), shared by the frontend and the rule-based chat model.
- Chat: the frontend sends `lang`; `chat.js` picks the reply language per message (Chinese characters → zh, else UI language, Telegram → by letters). Canned messages are in `MSG`.
- Explainers have English versions in `explain/en/<topic>.md`. When adding UI text or an explainer, run `node tools/check-i18n.mjs`.

### Secrets and deployment

- Secrets (`JWT_SECRET`, `NVIDIA_API_KEY`, `TELEGRAM_BOT_TOKEN`, …) live only in GAS Script Properties.
- `config.js` holds only public values (`apiUrl`, `telegramBot`).
- Deployment steps: `projects/shop/DEPLOY.md`.
- GAS entry points:
  - `gas/main.js`: `doGet`, `doPost`, Telegram webhook.
  - `gas/setup.js`: `setup`, `dailyReset`, `setTelegramWebhook`, `testLlm`, `showStatus`.

## Meal draw architecture (`projects/meal-draw/`)

Overview, file layout and demo order are in README (吃什麼抽抽樂 section). The original Java project is the source of truth for product rules; only the guest draw was ported.

It follows the shop pattern (one ES5 core in `backend/core/`, side effects through `deps`, loaded by `<script>` tags and by `node:vm` in tests), with these differences:
- **Demo only, guest only.** No login, JWT or Live mode. `index.html` does not load the shop's `crypto.js` / `jwt.js`.
- **Routes:** `ctx.route(action, 'public', handler(req, meta))`. `'public'` is the only access value; anything else throws at registration. There is no `user` argument. `meta` is server-side only (e.g. `meta.clientKey` for the guest rate limit); never derive it from request data.
- **`deps`:** `repo`, `now`, `random`, `counter`, `logError`. Get the current time from `ctx.now()` and randomness from `ctx.random()` (not `new Date()` / `Math.random()`), so tests can inject a fixed clock and seeded random.
- **Demo clock:** `js/demo-backend.js` builds `deps.now` as real time plus the `meal_clock_offset` localStorage value; the rate-limit counter uses the same clock.
- The same rules as the shop apply for adding modules (`<script>` tag order, no registration-time reads of other modules' `ctx` values) and bumping `DB_VERSION`.

**Explainers.** Same format as the shop, Chinese only (no i18n). The Java tab quotes real meal-draw source with file paths. When behaviour changes, update the matching `explain/<topic>.md` and the `TOPICS` list in `js/help.js` in the same commit.

## Other notes

- **Public pages:** don't put personal email addresses or phone numbers on them.
- **Blog posts:** use Hexo-style front-matter. `<!-- more -->` separates the list excerpt. Images go in `blog/img/`.
- **2048:** `projects/2048/` is a prebuilt Vite output whose source isn't in this repo. Rebuild it elsewhere with `base: '/projects/2048/'`.
