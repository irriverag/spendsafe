# Spendsafe Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the first version of Spendsafe: a local Windows budgeting app with manual entry, budgets, a safe-to-spend number, and Claude-powered auto-categorize and Ask your money that stay inside Private mode.

**Architecture:** One Express server bound to 127.0.0.1:4380 serves plain HTML pages from `public/` and a JSON API. Money logic lives in pure modules over a `node:sqlite` database. All AI traffic goes through `src/ai/`, which builds every request from an allowlist and calls Claude through the Agent SDK with no tools.

**Tech Stack:** Node.js ≥ 22.13 (ES modules, `node:sqlite`, `node:test`), Express, Zod, `@anthropic-ai/claude-agent-sdk`; optional `@openai/codex-sdk` (Task 12).

**Spec:** `spec.md` (read it first). Shared lists: `config/categories.json`, `config/ask-functions.json`. Demo data: `data-demo/demo-semester.json`.

## Global Constraints

- Windows 10/11 only; Node.js 22.13 or newer; `"type": "module"`; files are `.mjs`.
- Server binds to `127.0.0.1`, port `4380`. Host header must be `127.0.0.1:4380` or `localhost:4380` (tests use the actual port).
- Money is integer cents (`amountCents`). Spend is negative, income positive, transfer positive and moves from `accountId` to `transferAccountId`.
- Dates are local `YYYY-MM-DD` strings; months are `YYYY-MM`.
- Real data lives in `data/spendsafe.db` (git-ignored). Nothing in `public/` loads from the internet.
- Only `src/ai/` calls an AI service, only with requests from `buildRequest()`.
- Claude: `tools: []`, `disallowedTools` = all built-in tools, `maxTurns: 1`, `settingSources: []`, `cwd` = new empty temp folder (deleted after), `outputFormat` JSON schema, 30 s timeout. Answers are validated with Zod.
- Private mode is on by default. Never sent in any mode: account names or numbers, transaction notes, full history.
- `npm test` = `node --test test/` and must end with `fail 0`.
- Copy: plain language, no shaming words ("bad", "careless", "warning" in red).

## Review Focus

1. **Typed money input** ("12.5", "$1,200", "12.345", "-3") must become exact cents or a clear error, never a float. → Task 4.
2. **Late-night entries:** a purchase logged at 11:30 pm local time must get today's local date, not tomorrow's UTC date. → Task 1.
3. **Claude slow, signed out or hanging:** a 30 s timeout greys out AI; quick-add still saves without a suggestion; the page never hangs. → Tasks 8 and 9.
4. **Empty or negative states:** no accounts sends the user to setup; no expected income gives the 30-day note; bills larger than the balance give the negative template, not $0. → Tasks 3, 5 and 6.
5. **Bad AI answers:** a function not in the list, wrong argument types, a category id that doesn't exist, or (Private mode off) a dollar amount in Claude's text that the code didn't compute all fall back safely and never execute or display. → Tasks 9 and 10.

**Stretch, not tasked:** the monthly check-in and Explain this (glossary) from `spec.md`. Start them only after Task 11 passes.

---

### Task 1: Dates and database (Day 2)

**Files:**
- Create: `src/dates.mjs`, `src/db.mjs`, `test/dates.test.mjs`, `test/db.test.mjs`
- Modify: `package.json` (add `"test": "node --test test/"`, add `express`)

**Interfaces:**
- Produces: `todayLocal(now?: Date): string`, `addDays(date: string, n: number): string`, `monthOf(date: string): string`, `nextScheduledDate(schedule: 'weekly'|'biweekly'|'semimonthly'|'monthly', lastPaid: string, after: string): string` (first payday strictly after `after`), `openDb(file?: string): DatabaseSync` (default `':memory:'`; runs migrations; `PRAGMA foreign_keys = ON`).
- Tables: `settings(key PK, value)`, `accounts(id PK, name, type CHECK IN ('checking','savings','credit_card','cash','meal_plan'), unit CHECK IN ('usd','swipes') DEFAULT 'usd', opening_cents, opening_date)` (a `swipes` meal plan stores whole swipes in `amount_cents` and is left out of every money total), `transactions(id PK, account_id, transfer_account_id NULL, date, amount_cents INTEGER, store, category_id NULL, note, kind CHECK IN ('spend','income','transfer'))`, `budgets(category_id PK, limit_cents)`, `income_sources(id PK, name, category_id, account_id, schedule CHECK IN ('weekly','biweekly','semimonthly','monthly'), last_paid, typical_cents)`, `expected_income(id PK, date, amount_cents, account_id, category_id, note)`, `bills(id PK, name, amount_cents, due_date, account_id, paid INTEGER DEFAULT 0)`, `card_statements(id INTEGER PK, account_id, close_date, balance_cents, due_date)`, `category_rules(store_key PK, category_id)`, `ai_log(id INTEGER PK, at, provider, feature, private_mode, sent, received)`.

- [ ] **Step 1: Write the failing tests**

```js
// test/dates.test.mjs
test('todayLocal uses the local calendar date', () => {
  assert.equal(todayLocal(new Date(2026, 11, 14, 23, 30)), '2026-12-14');
});
test('biweekly', () => assert.equal(nextScheduledDate('biweekly', '2026-12-04', '2026-12-14'), '2026-12-18'));
test('biweekly skips past paydays', () => assert.equal(nextScheduledDate('biweekly', '2026-12-04', '2026-12-19'), '2027-01-01'));
test('semimonthly is the 1st and 15th', () => {
  assert.equal(nextScheduledDate('semimonthly', '2026-12-01', '2026-12-03'), '2026-12-15');
  assert.equal(nextScheduledDate('semimonthly', '2026-12-15', '2026-12-15'), '2027-01-01');
});
test('monthly clamps to the last day', () => assert.equal(nextScheduledDate('monthly', '2026-01-31', '2026-02-01'), '2026-02-28'));
test('weekly', () => assert.equal(nextScheduledDate('weekly', '2026-12-11', '2026-12-14'), '2026-12-18'));
// test/db.test.mjs
test('openDb creates every table', () => { /* names from sqlite_master include all ten tables above */ });
test('amount_cents rejects a float', () => { /* inserting 12.5 into a STRICT table throws */ });
```

- [ ] **Step 2: Run `npm test` and verify these fail** (modules not found).
- [ ] **Step 3: Implement `src/dates.mjs` and `src/db.mjs`.** Use `STRICT` tables. Date math on `Date.UTC` values built from the string parts, never local `Date` arithmetic.
- [ ] **Step 4: Run `npm test`; expected `fail 0`.**
- [ ] **Step 5: Commit** `feat: dates helpers and database schema`.

### Task 2: Demo loader (Day 2)

**Files:** Create `src/demo.mjs`, `test/demo.test.mjs`; add script `"demo": "node src/demo.mjs data/spendsafe.db"`.

**Interfaces:**
- Consumes: `openDb`.
- Produces: `loadDemo(db: DatabaseSync, demo: object): void` (clears all tables, then loads every section of the demo file, including `settings` as key/value), `clearAll(db): void`, `readDemoFile(): object`.

- [ ] **Step 1: Failing test:** after `loadDemo(openDb(), readDemoFile())`, `SELECT COUNT(*) FROM transactions` is 184, accounts is 5, `card_statements` is 4, settings `keepAsideCents` is `'5000'`; calling `loadDemo` twice leaves 184.
- [ ] **Step 2: Run, verify fail.**
- [ ] **Step 3: Implement** in one transaction (`BEGIN`/`COMMIT`).
- [ ] **Step 4: Run, verify pass.**
- [ ] **Step 5: Commit** `feat: demo semester loader`.

### Task 3: Balances and safe to spend (Day 2)

**Files:** Create `src/money.mjs`, `test/money.test.mjs`.

**Interfaces:**
- Consumes: `openDb`, `loadDemo`, `nextScheduledDate`, `addDays`.
- Produces: `balances(db): Record<string, number>` (opening + spend/income + transfers), `nextIncome(db, today): { date: string, name: string } | null`, `safeToSpend(db, today): { amountCents, spendableCents, billsCents, bills: Array<{ name, amountCents, dueDate }>, keepAsideCents, horizonDate, noIncomeExpected: boolean, unbilledCardCents }`.
- Rules: exactly as `spec.md` → Safe-to-spend rules. Card statements count as bills named `"<account name> statement"`. Unpaid bills only. `amountCents` is not clamped at 0.

- [ ] **Step 1: Failing tests (demo loaded)**

```js
test('demo on 2026-12-14', () => {
  const s = safeToSpend(db, '2026-12-14');
  assert.deepEqual([s.amountCents, s.spendableCents, s.billsCents, s.keepAsideCents, s.horizonDate, s.unbilledCardCents, s.noIncomeExpected],
                   [144522, 154022, 4500, 5000, '2026-12-18', 10631, false]);
  assert.deepEqual(s.bills.map(b => b.name), ['Bus ticket home for break']);
});
test('card statement counts once it falls before next income', () => {
  assert.equal(safeToSpend(db, '2026-12-19').amountCents, 127613); // horizon 2027-01-01, statement $214.09 due 12-25
});
test('no income expected uses 30 days', () => { /* fresh db: checking opening 10000, bill 3000 due today+20, no sources → amountCents 7000, noIncomeExpected true, horizonDate today+30 */ });
test('negative stays negative', () => { /* checking 2000, bill 5000 before payday → amountCents -3000 */ });
test('balances match demo', () => { const b = balances(db); assert.equal(b.checking, 153938); assert.equal(b.cash, 84); assert.equal(b.card, -32040); });
```

- [ ] **Step 2: Run, verify fail.**
- [ ] **Step 3: Implement** with SQL sums per account; `nextIncome` takes the minimum over projected source dates and `expected_income` dates strictly after `today`.
- [ ] **Step 4: Run, verify pass.**
- [ ] **Step 5: Commit** `feat: balances and safe-to-spend`.

### Task 4: Server, security and API (Day 2–3)

**Files:** Create `src/server.mjs` (app + `start()`), `src/api.mjs` (routes), `src/format.mjs`, `test/server.test.mjs`, `test/format.test.mjs`; add scripts `"start": "node --no-warnings src/server.mjs"`.

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces: `createApp({ db, port, ai? }): express.Application`; `start(): Promise<http.Server>` listening on `127.0.0.1:4380`; `parseMoneyInput(text: string): number` (cents; throws `RangeError`), `formatMoney(cents): string` (`$1,445.22`, `-$30.00`), `formatMonth('2026-11'): 'November 2026'`.
- API (JSON only; every non-GET must have `Content-Type: application/json`, else 415):
  `GET /api/state` → `{ accounts, balances, safeToSpend, budgets: [{ categoryId, limitCents, spentCents }], bills, settings, setupDone }`;
  `GET|POST /api/transactions` (`?month=YYYY-MM`), `PATCH|DELETE /api/transactions/:id`;
  `POST /api/accounts | /api/budgets | /api/bills | /api/income-sources | /api/expected-income | /api/card-statements`; `PATCH /api/bills/:id`;
  `GET|PATCH /api/settings`; `POST /api/setup`; `POST /api/demo/load`; `POST /api/data/delete-all`; `GET /api/backup` (JSON download of every table); `POST /api/restore`.
- Every body is validated with a Zod schema; transfers require `transferAccountId` and a positive amount; spend amounts are stored negative.

- [ ] **Step 1: Failing tests**

```js
test('listens on 127.0.0.1 only', async () => { /* server.address().address === '127.0.0.1' */ });
test('rejects a foreign Host header', async () => { /* GET /api/state with Host: evil.example → 403 */ });
test('rejects form posts', async () => { /* POST /api/transactions with text/plain → 415 */ });
test('sends a strict CSP', async () => { /* header includes "default-src 'self'" and no http: or https: hosts */ });
test('card payment is a transfer, not spending', async () => { /* POST transfer checking→card 5000; budgets spentCents unchanged; balances move */ });
test('parseMoneyInput', () => {
  assert.equal(parseMoneyInput('12.5'), 1250); assert.equal(parseMoneyInput('$1,200'), 120000);
  assert.throws(() => parseMoneyInput('12.345')); assert.throws(() => parseMoneyInput('abc'));
});
test('formatMoney', () => { assert.equal(formatMoney(144522), '$1,445.22'); assert.equal(formatMoney(-3000), '-$30.00'); });
test('no outside hosts in code', () => { /* scan src/ and public/ for http:// or https:// outside src/ai/ and comments; expect none */ });
```

- [ ] **Step 2: Run, verify fail.**
- [ ] **Step 3: Implement.** Host check and content-type check are middleware before all routes; `express.static('public')`; CSP `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'`.
- [ ] **Step 4: Run, verify pass.**
- [ ] **Step 5: Commit** `feat: local-only server and API`.

### Task 5: Ask-your-money queries and templates (Day 3)

**Files:** Create `src/queries.mjs`, `src/templates.mjs`, `test/queries.test.mjs`.

**Interfaces:**
- Consumes: `safeToSpend`, `formatMoney`, `formatMonth`, `config/ask-functions.json`, `config/categories.json`.
- Produces: `runQuery(db, name: string, args: object, today: string): object` (throws `QueryError` for unknown names or invalid args, validated by Zod schemas generated from each function's `params`); `fillTemplate(name: string, result: object): string` (picks `template`, `emptyTemplate`, `overTemplate`, `noIncomeTemplate` or `negativeTemplate`).
- Result shapes: `spendingByCategory → { category, month, totalCents }`; `spendingByMonth → { month, totalCents, top: [{ category, totalCents }] }`; `compareMonths → { category, monthA, monthB, totalACents, totalBCents, differenceCents }`; `topStores → { month, stores: [{ store, totalCents }] }`; `budgetStatus → { month, items: [{ category, limitCents, spentCents }] }`; `safeToSpend →` Task 3 shape; `upcomingBills → { days, bills, totalCents }`; `incomeByMonth → { month, totalCents, sources: [{ name, totalCents }] }`. Spending sums cover `kind = 'spend'` in every account, including the meal plan.

- [ ] **Step 1: Failing tests (demo loaded, today 2026-12-14)**

```js
const T = '2026-12-14';
test('spendingByCategory', () => assert.equal(runQuery(db, 'spendingByCategory', { category: 'eating-out', month: '2026-11' }, T).totalCents, 22535));
test('spendingByMonth', () => { const r = runQuery(db, 'spendingByMonth', { month: '2026-11' }, T); assert.equal(r.totalCents, 84103); assert.deepEqual(r.top.map(t => t.category), ['eating-out', 'groceries', 'transport']); });
test('compareMonths', () => assert.equal(runQuery(db, 'compareMonths', { category: 'eating-out', monthA: '2026-10', monthB: '2026-11' }, T).differenceCents, 6137));
test('topStores', () => assert.deepEqual(runQuery(db, 'topStores', { month: '2026-11', limit: 2 }, T).stores.map(s => s.store), ['Greyline Bus', 'Corner Market']));
test('incomeByMonth', () => assert.equal(runQuery(db, 'incomeByMonth', { month: '2026-11' }, T).totalCents, 77165));
test('rejects unknown functions and bad args', () => {
  assert.throws(() => runQuery(db, 'dropTables', {}, T), QueryError);
  assert.throws(() => runQuery(db, 'spendingByCategory', { category: 'eating-out', month: 'November' }, T), QueryError);
  assert.throws(() => runQuery(db, 'spendingByCategory', { category: 'not-a-category', month: '2026-11' }, T), QueryError);
});
test('template', () => assert.equal(fillTemplate('spendingByCategory', runQuery(db, 'spendingByCategory', { category: 'eating-out', month: '2026-11' }, T)), 'You spent $225.35 on eating out in November 2026.'));
test('negative safe-to-spend uses negativeTemplate', () => { /* result with amountCents < 0 → text starts "Bills due before" */ });
```

- [ ] **Step 2: Run, verify fail.**
- [ ] **Step 3: Implement.** Future months are rejected. `{categoryName}` is lowercase unless it starts the sentence ("on eating out", "Eating out: …").
- [ ] **Step 4: Run, verify pass.**
- [ ] **Step 5: Commit** `feat: ask-your-money queries and templates`.

### Task 6: Pages (Day 4)

**Files:** Create `public/index.html` (home + quick-add dialog + ask box), `public/setup.html`, `public/transactions.html`, `public/budgets.html`, `public/settings.html` (Private mode switch, What was sent, backup/restore, delete all), `public/app.css`, `public/app.js` (shared fetch helpers), one small script per page; `test/pages.test.mjs`.

**Interfaces:**
- Consumes: Task 4 API only. No inline scripts or styles (CSP).
- Home shows: the safe-to-spend number with its breakdown, the "Card spending not on a bill yet: $X" line when X > 0, budget bars (CSS widths, no chart library), upcoming bills, the ask box, and an "AI off" note when AI is unavailable.

- [ ] **Step 1: Failing tests:** `GET /` redirects to `/setup.html` when `setupDone` is not set; with demo loaded `GET /` is 200; every page has no `<script>` without `src` and no `style=` attribute; no page references `http`.
- [ ] **Step 2: Run, verify fail.**
- [ ] **Step 3: Build the pages.** Quick-add: amount field focused on open, `Enter` saves, store field triggers the category suggestion (Task 9) after typing stops for 400 ms, kind toggle spend/income/transfer.
- [ ] **Step 4: Run tests; then check by hand in the browser with the demo loaded: home shows $1,445.22 and $106.31.**
- [ ] **Step 5: Commit** `feat: pages`.

### Task 7: AI allowlist and log (Day 5)

**Files:** Create `src/ai/allowlist.mjs`, `src/ai/log.mjs`, `test/allowlist.test.mjs`.

**Interfaces:**
- Produces: `buildRequest(feature: 'categorize'|'ask'|'ask-followup'|'explain', input: object, { privateMode: boolean }): { system: string, prompt: string, schema: object, sent: object }`; throws `AllowlistError` for any input key not allowed for that feature, and for `ask-followup` when Private mode is on. Allowed keys: `categorize` → `stores` (string[]); `ask` → `question`, `month`; `ask-followup` → `question`, `functionName`, `resultText` (template output), `monthTotals`; `explain` → `functionName`, `resultText`. Category and function lists are added by `buildRequest` itself from `config/`.
- `logRequest(db, { provider, feature, privateMode, sent, received }): void`; `listLog(db, limit = 100): Array`.

- [ ] **Step 1: Failing tests**

```js
test('categorize rejects a transaction object', () => assert.throws(() => buildRequest('categorize', { stores: ['A'], amountCents: 500 }, { privateMode: true }), AllowlistError));
test('ask-followup needs Private mode off', () => assert.throws(() => buildRequest('ask-followup', { question: 'q', functionName: 'safeToSpend', resultText: 'x' }, { privateMode: true }), AllowlistError));
test('private requests carry no demo secrets', () => {
  // for every demo transaction: build categorize({ stores: [t.store] }) and ask({ question: 'how much on food?', month: '2026-12' });
  // JSON.stringify(sent) must not contain: any note text, any account name, '$', or any amountCents value as digits
});
```

- [ ] **Step 2: Run, verify fail.** **Step 3: Implement.** **Step 4: Run, verify pass.** **Step 5: Commit** `feat: AI request allowlist`.

### Task 8: Claude provider (Day 5)

**Files:** Create `src/ai/claude.mjs`, `src/ai/index.mjs`, `test/claude.test.mjs`.

**Interfaces:**
- Consumes: `buildRequest` output.
- Produces: `createClaudeProvider({ queryFn = query, timeoutMs = 30000 }): Provider` where `Provider = { name: 'claude', status(): 'unknown'|'ready'|'off', complete({ system, prompt, schema }): Promise<object> }`; throws `AiUnavailableError` on timeout, auth failure or a non-success result, and sets `status()` to `'off'`. `getProvider(): Provider | null` (Claude only until Task 12). Options exactly as in Global Constraints; reads `structured_output`, falling back to `JSON.parse(result)`.

- [ ] **Step 1: Failing tests with a fake `queryFn`:** the options passed have `tools: []`, `maxTurns: 1`, `settingSources: []`, `outputFormat.type === 'json_schema'`, and `cwd` is an empty folder that no longer exists after the call; a `queryFn` that never yields rejects with `AiUnavailableError` after `timeoutMs` (use 50 in the test); `subtype: 'error_max_turns'` rejects; a success returns the structured object.
- [ ] **Step 2: Run, verify fail.** **Step 3: Implement.** **Step 4: Run, verify pass.** **Step 5: Commit** `feat: Claude provider with tools off`.

### Task 9: Auto-categorize (Day 5)

**Files:** Create `src/categorize.mjs`, `test/categorize.test.mjs`; add `POST /api/ai/categorize` (`{ store }` → `{ categoryId, source }`) and `POST /api/rules` (`{ store, categoryId }`).

**Interfaces:**
- Produces: `storeKey(store): string` (lowercase, trimmed, inner spaces collapsed); `suggestCategory(db, store, { provider, privateMode }): Promise<{ categoryId: string|null, source: 'rule'|'ai'|'none' }>`; `learnRule(db, store, categoryId): void`. Every AI call is logged with `logRequest`.

- [ ] **Step 1: Failing tests:** a saved rule answers without calling the provider; a provider answer with an unknown category id gives `{ categoryId: null, source: 'none' }`; a provider that throws `AiUnavailableError` gives `source: 'none'` and the API still returns 200; `storeKey('  Bean  There COFFEE ')` is `'bean there coffee'`.
- [ ] **Step 2–5:** run/fail, implement, run/pass, commit `feat: auto-categorize`.

### Task 10: Ask your money, Private mode and Explain (Day 5)

**Files:** Create `src/ask.mjs`, `test/ask.test.mjs`; add `POST /api/ai/ask` (`{ question }`) and `POST /api/ai/explain` (`{ functionName, resultText }`), `GET /api/ai/log`.

**Interfaces:**
- Consumes: `buildRequest`, `Provider`, `runQuery`, `fillTemplate`, `logRequest`.
- Produces: `ask(db, question, { provider, privateMode, today }): Promise<{ text: string, functionName: string|null, resultText: string|null, source: 'template'|'claude'|'fallback' }>`; `explain(db, { functionName, resultText }, { provider }): Promise<{ text, source }>`; `amountsIn(text): string[]` (every `$` amount in a string).
- Private mode on: one call, answer = `fillTemplate`. Off: a second `ask-followup` call; if `amountsIn(claudeText)` contains any amount not in `amountsIn(resultText)`, use the template instead.

- [ ] **Step 1: Failing tests (fake provider, demo loaded):** a call naming `spendingByCategory` for eating-out November returns `'You spent $225.35 on Eating out in November 2026.'` with Private mode on; `{ function: 'none' }` returns the config `fallback`; `{ function: 'dropTables' }` returns the fallback and runs nothing; with Private mode off, a follow-up text containing `$999.00` is replaced by the template; with Private mode on the provider is called exactly once.
- [ ] **Step 2–5:** run/fail, implement, run/pass, commit `feat: ask your money with Private mode`.

### Task 11: Check, start script and setup flow (Day 6)

**Files:** Create `src/check.mjs`, `start.cmd`, `README.md` (manual setup); add script `"check": "node --no-warnings src/check.mjs"`; `test/check.test.mjs`.

**Interfaces:**
- `check()` prints `OK: Spendsafe is ready` when `data/` is writable and port 4380 is free, then `AI: Claude Code signed in` or `AI: off (sign in to Claude Code to turn on AI features)` from one tiny categorize call with a 20 s timeout. Exit code 0 unless `data/` or the port fails.
- `start.cmd`: `cd /d "%~dp0"`, `start "" http://127.0.0.1:4380`, `node --no-warnings src\server.mjs`.

- [ ] **Step 1: Failing test:** `check()` with a fake provider that throws reports `AI: off` and exits 0.
- [ ] **Step 2–4:** run/fail, implement, run/pass.
- [ ] **Step 5: Manual verification:** in a fresh clone on the ThinkPad, open Claude Code, type "Build Spendsafe", follow `AGENTS.md` to the end; repeat with Codex; follow the README by hand once.
- [ ] **Step 6: Commit** `feat: setup check and start script`.

### Task 12 (extra, drop first): Codex provider (Day 6)

**Files:** Create `src/ai/codex.mjs`, `test/codex.test.mjs`; extend `getProvider()` to prefer Claude, then Codex, with a `aiProvider` setting to choose.

**Interfaces:** `createCodexProvider({ codexFactory, timeoutMs = 30000 }): Provider` (`name: 'codex'`), using `@openai/codex-sdk` `startThread({ workingDirectory: <empty temp folder> })` and `run(prompt, { outputSchema })`, read-only sandbox, deleting the folder after.

- [ ] **Step 1: Failing test with a fake factory:** the working directory is an empty temp folder that's gone after the call; timeouts raise `AiUnavailableError`.
- [ ] **Step 2–5:** run/fail, implement, run/pass, commit `feat: optional Codex provider`.
