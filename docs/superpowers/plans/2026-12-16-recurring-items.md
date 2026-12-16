# Recurring Items Implementation Plan (Phase 0)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rent, phone and subscriptions repeat on their own. Each due date is added as a spend transaction exactly once, and until then it counts as an upcoming bill in safe to spend.

**Architecture:**
- Migration v2 adds `recurring` (the items) and `recurring_posts`, a ledger keyed on (item, due date) that makes posting idempotent at the database level.
- `src/dates.mjs` gains one helper that lists the due dates in a range.
- `src/recurring.mjs` owns create, list, edit, delete, posting and projection.
- `billsDue()` in `src/money.mjs` adds the due dates that haven't been posted yet, for items paid from checking or cash.
- Posting runs when the server starts and every hour while it runs. `GET` routes never write.

**Tech Stack:** Node.js ≥ 22.13 (`node:sqlite`, `node:test`), Express 5, Zod 4, plain HTML/JS.

**Spec:** `spec.md` (Safe-to-spend rules). The decisions below come from the Phase 0 brainstorm on 2026-12-16 and are added to `spec.md` in Task 7.

**Built fresh from `main`.** `recurring-items-old` holds the first attempt and is not a source. Don't copy it. It made these mistakes:
- no migration
- a dead duplicate module that imported `nanoid`
- monthly-only projection that ignored the day and matched transactions on store, category and account
- positive amounts
- the table missing from backup, restore and delete-all

## Decisions (from brainstorming)

- **Spend only.** Income stays in `income_sources` and `expected_income`.
- **On a due date, a spend transaction is posted** on the item's account (store = item name, note empty). Each (item, due date) is posted once. If the student deletes a posted transaction it stays deleted, because the `recurring_posts` row stays.
- **Before its due date, a due date that hasn't been posted counts as a bill** in `billsDue()`, but only for items on a **checking or cash** account. A card item becomes card spending once it posts, which follows the spec's card rule ("card spending counts when the bill is paid").
- **Schedules:** the existing four (`weekly`, `biweekly`, `semimonthly`, `monthly`).
  - The first due date is the item's **start date**. Weekly and biweekly count from it in steps of 7 or 14 days.
  - Monthly uses the start date's day of the month, clamped to the month's last day. It is measured from the start date, so it never drifts: a 31st start gives Feb 28, then Mar 31.
  - Semimonthly means the 1st and the 15th, on or after the start date.
- **No backfill.** A new item's start date must be today or later.
- **Overlap with a hand-entered bill:** the add form asks whether to replace an unpaid bill with the same name. If yes, the bill is deleted in the same database transaction that creates the item. The math never guesses that two items match.
- **Edit:** name, amount, category and account. To change the schedule or start date, delete the item and add it again. Deleting an item keeps the transactions it already posted.
- **Demo:** two items dated so that every pinned demo value stays the same.

## Global Constraints

- Money is integer cents. Spend is stored **negative**, the same as `transactions` (`recurring.amount_cents < 0`). Bills keep their existing positive amounts; don't change them.
- Dates are local `YYYY-MM-DD` strings handled only through `src/dates.mjs`. Never use `new Date()` arithmetic.
- Migrations are append-only: add `MIGRATIONS[1]` and never edit `MIGRATIONS[0]`. All tables are STRICT.
- The server binds to 127.0.0.1 with the Host check. Nothing in `public/` loads from the internet. There are no inline scripts or styles.
- No AI changes in this phase. `src/ai/` stays untouched.
- Demo values must stay the same (today = 2026-12-14):
  - `safeToSpend.amountCents` = **144522**
  - `unbilledCardCents` = **10631**
  - checking = 153938
  - cash = 84
  - on 2026-12-19: 123113 (127613 less the overdue $45.00 bus ticket, as test/money.test.mjs pins it)
- Copy is plain and never shaming, and recommends no products.
- Never read, print or commit `data/`. Tests use `openDb()` (`:memory:`) and the demo semester.
- `npm test` must end with `fail 0`.

## Review Focus

1. **The app is closed for weeks, or left open past midnight.** Every missed due date posts once on the next run. A due date of today that hasn't posted yet still counts as a bill until it posts, so it's never counted zero times or twice. Tested in Task 3.
2. **Monthly items that start on the 29th, 30th or 31st.** They clamp to the month's last day and return to the 31st afterwards, with no drift. Leap years are handled. Tested in Task 1.
3. **Restoring a backup made before the upgrade** (version 1, with no recurring tables). It restores, with the new tables empty. Tested in Task 2.
4. **The student deletes an auto-added transaction** (for example, they cancelled that month). It doesn't come back on the next posting run. Tested in Task 3.
5. **A start date in the past, a meal-plan or savings account, a zero amount, or a float amount.** Each is a plain 400 and nothing is saved. Tested in Task 4.

---

### Task 1: Due-date projection (spendsafe-money)

**Files:** Modify `src/dates.mjs`, `test/dates.test.mjs`.

**Interfaces:**
- Produces: `dueDatesBetween(schedule: 'weekly'|'biweekly'|'semimonthly'|'monthly', startDate: string, from: string, through: string): string[]`. It returns every due date `d` with `d >= startDate` and `from <= d <= through` (both ends included), oldest first. It returns `[]` when `through < from`. It throws `RangeError` for an unknown schedule or a date that isn't real.

- [ ] **Step 1: Failing tests** in `test/dates.test.mjs`:

```js
test('dueDatesBetween weekly and biweekly step from the start date', () => {
  assert.deepEqual(dueDatesBetween('weekly', '2026-12-03', '2026-12-01', '2026-12-24'), ['2026-12-03', '2026-12-10', '2026-12-17', '2026-12-24']);
  assert.deepEqual(dueDatesBetween('biweekly', '2026-12-04', '2026-12-05', '2027-01-15'), ['2026-12-18', '2027-01-01', '2027-01-15']);
});
test('dueDatesBetween semimonthly is the 1st and 15th on or after the start', () => {
  assert.deepEqual(dueDatesBetween('semimonthly', '2026-12-10', '2026-12-01', '2027-01-31'), ['2026-12-15', '2027-01-01', '2027-01-15']);
});
test('dueDatesBetween monthly clamps without drifting', () => {
  assert.deepEqual(dueDatesBetween('monthly', '2026-01-31', '2026-01-01', '2026-04-30'), ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
  assert.deepEqual(dueDatesBetween('monthly', '2027-12-30', '2028-02-01', '2028-03-31'), ['2028-02-29', '2028-03-30']);
});
test('dueDatesBetween never returns a date before the start, and is empty for an empty range', () => {
  assert.deepEqual(dueDatesBetween('monthly', '2027-01-10', '2026-12-01', '2027-01-09'), []);
  assert.deepEqual(dueDatesBetween('weekly', '2026-12-03', '2026-12-20', '2026-12-19'), []);
  assert.deepEqual(dueDatesBetween('monthly', '2026-12-10', '2026-12-10', '2026-12-10'), ['2026-12-10']);
});
test('dueDatesBetween rejects unknown schedules and impossible dates', () => {
  assert.throws(() => dueDatesBetween('yearly', '2026-12-01', '2026-12-01', '2026-12-31'), RangeError);
  assert.throws(() => dueDatesBetween('monthly', '2026-02-30', '2026-03-01', '2026-03-31'), RangeError);
});
```

- [ ] **Step 2:** Run `node --test test/dates.test.mjs`. Expect FAIL, because `dueDatesBetween` isn't exported.
- [ ] **Step 3: Implement `dueDatesBetween` in `src/dates.mjs`**, reusing the internal `parse`, `format`, `formatMs` and `daysInMonth`. Weekly and biweekly jump straight to the first step at or after `max(startDate, from)`. Don't loop day by day from the start. Monthly computes month k from the start's year, month and day.
- [ ] **Step 4:** Run `node --test test/dates.test.mjs`. Expect PASS.

### Task 2: Migration v2, backup, restore, delete-all and demo load (spendsafe-money)

**Files:**
- Modify: `src/db.mjs`, `src/demo.mjs`, `src/api.mjs` (only `TABLES` and the `/backup` and `/restore` routes)
- Test: `test/db.test.mjs`, `test/demo.test.mjs`, `test/api.test.mjs`

**Interfaces:**
- Produces the tables:

```sql
CREATE TABLE recurring (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents < 0),
  category_id TEXT,
  account_id TEXT NOT NULL REFERENCES accounts (id),
  schedule TEXT NOT NULL CHECK (schedule IN ('weekly', 'biweekly', 'semimonthly', 'monthly')),
  start_date TEXT NOT NULL
) STRICT;
CREATE TABLE recurring_posts (
  recurring_id TEXT NOT NULL REFERENCES recurring (id) ON DELETE CASCADE,
  due_date TEXT NOT NULL,
  transaction_id TEXT REFERENCES transactions (id) ON DELETE SET NULL,
  PRIMARY KEY (recurring_id, due_date)
) STRICT;
```

- `TABLES` (parents first) adds `'recurring'` after `'accounts'` and `'recurring_posts'` after `'transactions'`.
- `CLEAR_ORDER` (children first) adds `'recurring_posts'` first and `'recurring'` before `'accounts'`.
- Backups are written as `version: 2`.
- Restore accepts `version` 1 or 2. In a version-1 backup, `recurring` and `recurring_posts` may be missing and count as `[]`. Version 2 must contain every table.
- `loadDemo` reads an optional `demo.recurring` array of `{ id, name, amountCents, categoryId, accountId, schedule, startDate }`, with `amountCents` negative as in the file.

- [ ] **Step 1: Failing tests:**
  - `db.test`: `TABLES` includes `recurring` and `recurring_posts`.
  - `db.test`: a positive or zero `recurring.amount_cents` is rejected by the CHECK.
  - `db.test`: deleting a posted transaction sets `recurring_posts.transaction_id` to NULL and keeps the row. Deleting the item removes its posts.
  - `db.test`: **upgrade from v1.** Build a temp-file database with only `MIGRATIONS[0]` applied and `user_version = 1`, add an account and a transaction, close it, then `openDb(file)`. Expect `user_version` 2, both new tables present, and the account and transaction unchanged. To create the v1 file, export `MIGRATIONS` from `src/db.mjs` and run `MIGRATIONS[0]` on a raw `DatabaseSync`. Delete the file in `after`.
  - `api.test`: the existing "backup then restore brings every table back" also covers a recurring item and a post.
  - `api.test`: **a version-1 backup from before the upgrade restores.** Take a version-2 backup, delete the two new keys, set `version: 1`, and restore. Expect 200, 184 transactions, and 0 recurring.
  - `api.test`: a version-2 backup missing `recurring` gets 400.
  - `api.test`: delete-all leaves `recurring` and `recurring_posts` empty.
  - `demo.test`: `loadDemo` with a `recurring` section inserts it. `clearAll` empties both tables.
- [ ] **Step 2:** Run `node --test test/db.test.mjs test/demo.test.mjs test/api.test.mjs`. Expect the new tests to FAIL.
- [ ] **Step 3: Implement.** Append `MIGRATIONS[1]` and update `TABLES`, `CLEAR_ORDER`, backup, restore and `loadDemo` as above.
- [ ] **Step 4:** Run `npm test`. Expect `fail 0`.

### Task 3: Recurring module, posting and projection (spendsafe-money)

**Files:**
- Create: `src/recurring.mjs`, `test/recurring.test.mjs`
- Modify: `src/money.mjs` (`billsDue`), `test/money.test.mjs`

**Interfaces:**
- Consumes: `dueDatesBetween` (Task 1) and the tables from Task 2.
- Produces, in `src/recurring.mjs`. IDs come from `randomUUID` in `node:crypto`. There are no new dependencies.
  - `RecurringItem = { id, name, amountCents /* negative, as stored */, categoryId: string|null, accountId, schedule, startDate, nextDueDate: string|null }`
  - `createRecurring(db, { name, amountCents /* positive magnitude */, categoryId = null, accountId, schedule, startDate }, { replacesBillId = null } = {}): RecurringItem`
    - Stores `-amountCents`.
    - Throws `RangeError` unless `amountCents` is a positive safe integer.
    - With `replacesBillId`, deletes that bill in the same `inTransaction`. It throws `RangeError` if that bill doesn't exist or is already paid.
  - `updateRecurring(db, id, { name?, amountCents? /* positive */, categoryId?, accountId? }): RecurringItem | null`. Returns `null` when the item doesn't exist.
  - `deleteRecurring(db, id): boolean`. Posted transactions stay.
  - `listRecurring(db, today): RecurringItem[]`, ordered by name. `nextDueDate` is the first due date `>= today` that hasn't been posted.
  - `postDueRecurring(db, today): number`, the count of transactions created. For each item and each due date in `[startDate, today]` with no `recurring_posts` row, in one `inTransaction` per run:
    - insert the post with `INSERT OR IGNORE`
    - only if that changed a row, insert a `spend` transaction: date = due date, `amount_cents` = item amount, store = name, the item's category and account, note `''`
    - set `transaction_id`
  - `unpostedRecurringDue(db, from: string|null, before: string): Array<{ name, amountCents /* positive */, dueDate }>`. It returns due dates with `from <= d < before` (with `from` null, starting at the item's start date) that have no post, for items whose account is `usd` and of type `checking` or `cash`.
- `billsDue(db, from, before)` appends `unpostedRecurringDue(db, from, before)` before its sort. `safeToSpend` itself doesn't change.

- [ ] **Step 1: Failing tests** in `test/recurring.test.mjs`. Use a fresh `openDb()` with checking (opening 100000), cash, a credit card and a meal plan.
  - `amounts are stored negative, like spending`: `createRecurring(... amountCents: 85000 ...)`. The raw row has `amount_cents === -85000`, and `listRecurring` gives `amountCents: -85000`.
  - `createRecurring rejects zero, negative and fractional amounts` (`RangeError`).
  - `posting adds each due date once, even when run twice`: a monthly item starting 2026-12-01, `postDueRecurring(db, '2027-02-15')`. Returns 3, with transaction dates `['2026-12-01','2027-01-01','2027-02-01']`, each `-85000`, kind `spend`, store = name. Running it again returns 0, with 3 transactions in total.
  - `every schedule posts on its own dates`: weekly, biweekly, semimonthly and monthly items, then `postDueRecurring` through 2027-01-31. The posted dates equal `dueDatesBetween` for each item.
  - `a deleted posted transaction does not come back`: delete the 2027-01-01 transaction, run `postDueRecurring(db, '2027-02-15')`. Returns 0, the transaction is still gone, and `unpostedRecurringDue` doesn't list 2027-01-01.
  - `a null category posts and projects fine`.
  - `deleting an item keeps its posted transactions and stops future ones`.
  - `replacing a bill deletes it in the same step`: an unpaid "Phone bill" is gone after `createRecurring(..., { replacesBillId })`. A paid bill or an unknown id throws, and nothing is saved.
  - `listRecurring gives the next unposted due date`.
- [ ] **Step 2: Failing tests** in `test/money.test.mjs`, using the `fresh()` helper:
  - `a recurring item on checking counts before next income, once`: checking 100000, a biweekly source last paid 2026-12-04 (next 2026-12-18), and a monthly item of 30000 starting 2026-12-16. `safeToSpend(db,'2026-12-14')` → `amountCents` 70000, with the bill `{ name, amountCents: 30000, dueDate: '2026-12-16' }`. After `postDueRecurring(db,'2026-12-16')`, `safeToSpend(db,'2026-12-16')` → `spendableCents` 70000, the bill is no longer listed, and `amountCents` is 70000. That proves it's counted once.
  - `a due date of today that has not posted yet still counts`: same setup, without posting, `safeToSpend(db,'2026-12-16').billsCents` is 30000.
  - `a due date on the next payday is not counted` (the boundary): the item starts 2026-12-18, so 0.
  - `a card or meal-plan recurring item is never a bill`: `billsCents` is 0. After posting the card item, `unbilledCardCents` grows by exactly its amount.
  - `a recurring item listed by upcomingBills` (`runQuery(db,'upcomingBills',{days:7}, ...)`) includes it.
- [ ] **Step 3:** Run `node --test test/recurring.test.mjs test/money.test.mjs`. Expect FAIL.
- [ ] **Step 4: Implement** `src/recurring.mjs` and the `billsDue` change.
- [ ] **Step 5:** Run `npm test`. Expect `fail 0`. 144522 and 10631 are unchanged, since the demo has no items yet.

### Task 4: API routes and the posting schedule (spendsafe-builder)

**Files:** Modify `src/api.mjs`, `src/server.mjs`, `test/api.test.mjs`, `test/server.test.mjs`.

**Interfaces:**
- Consumes: every function in Task 3.
- Produces:
  - `GET /api/recurring` → `RecurringItem[]` from `listRecurring(db, today())`.
  - `POST /api/recurring`:
    - Body is a strict object: `{ name (1–120), amount | amountCents (positive, via moneyFields/resolveCents), categoryId? (spending id or null), accountId, schedule, startDate (dateField), replacesBillId? }`.
    - Responds `201` with the item, then calls `postDueRecurring(db, today())` so an item starting today posts at once.
  - `PATCH /api/recurring/:id`: strict `{ name?, amount?|amountCents?, categoryId?, accountId? }`. Responds `200` with the item, or `404`.
  - `DELETE /api/recurring/:id` → `{ ok: true }`, or `404`.
  - `GET /api/transactions` rows gain `recurringId: string|null`, from a `LEFT JOIN recurring_posts ON transaction_id = t.id`.
- Plain 400 messages, copied exactly:
  - account not usd or not checking/cash/card → `Repeating bills can come from checking, cash or a credit card.`
  - `startDate < today()` → `Pick today or a later date. Spendsafe adds it from then on.`
  - bad `replacesBillId` → `That bill was not found or is already paid.`
- `start()` in `src/server.mjs` runs `postDueRecurring(db, todayFn())` before listening, where `todayFn` is the `today` option or `todayLocal`. It then runs it again every hour with `setInterval(...).unref()` and clears that interval on the server's `close` event. `GET /api/state` stays read-only.

- [ ] **Step 1: Failing tests** in `test/api.test.mjs`, using `startTestApp({ demo: true })` with today 2026-12-14:
  - a POST from checking: 201, `amountCents` −2000, and GET lists it with `nextDueDate`
  - `/api/state` safe to spend drops by 2000 when the item starts 2026-12-16, and is unchanged when it starts 2026-12-18
  - an item starting today is posted at once, and the transaction has `recurringId`
  - savings account → 400 with the message
  - meal plan → 400
  - start 2026-12-13 → 400 with the message
  - amount `"0"` → 400
  - `"12.345"` → 400
  - an unknown key → 400
  - `replacesBillId: 'phone-jan'` deletes the demo Phone bill
  - a PATCH of the amount → 200
  - a PATCH of an unknown id → 404
  - DELETE → 200, then 404
  - For each 400, check that nothing was saved.
- [ ] **Step 2: Failing test** in `test/server.test.mjs`: `start()` posts due items before the first request. Create a db with an item that started 2026-12-01, call `start({ port: 0, db, today: () => '2026-12-14' })`, and expect 1 transaction. Close it.
- [ ] **Step 3:** Run them. Expect FAIL.
- [ ] **Step 4: Implement.** **Stop and hand back** if anything needs new money or date math.
- [ ] **Step 5:** Run `npm test`. Expect `fail 0`.

### Task 5: Demo semester items (spendsafe-money)

**Files:** Modify `scripts/make-demo-data.mjs`, `data-demo/demo-semester.json` (regenerated, not hand-edited), `test/demo.test.mjs`, `test/money.test.mjs`.

**Interfaces:**
- The demo gains `recurring`:
  - `{ id: 'tunebox', name: 'TuneBox Student', amountCents: -599, categoryId: 'subscriptions', accountId: 'card', schedule: 'monthly', startDate: '2027-01-05' }`
  - `{ id: 'gym', name: 'Campus gym', amountCents: -2000, categoryId: 'health', accountId: 'checking', schedule: 'monthly', startDate: '2027-01-02' }`
- The "Phone bill" stays a hand-entered bill, so the overlap question can be tried in the UI.

- [ ] **Step 1: Failing tests:**
  - `demo.test`: two recurring items load.
  - `money.test`, `demo recurring items leave the pinned values alone`: on 2026-12-14, 144522 / 10631; on 2026-12-19, 123113 (127613 − 4500).
  - `money.test`, `the demo gym counts once January starts`: `safeToSpend(db,'2027-01-01').bills` includes `{ name: 'Campus gym', amountCents: 2000, dueDate: '2027-01-02' }` and no TuneBox.
  - `money.test`: on a copy of the demo, `postDueRecurring(copy,'2027-01-05')` → 2, then again → 0.
- [ ] **Step 2:** Run. Expect FAIL.
- [ ] **Step 3:** Add the section to the generator and run `npm run demo:generate`. Then `git diff --stat data-demo/` must show only the added `recurring` section. If anything else changed, stop and report it.
- [ ] **Step 4:** Run `npm test`. Expect `fail 0`. If any pinned value moved, stop and report: don't update it.

### Task 6: Repeating bills on the Budgets page (spendsafe-builder)

**Files:** Modify `public/budgets.html`, `public/budgets.js`, `public/transactions.js`, `public/app.css` (only if needed).

**Interfaces:** Uses only the Task 4 API.

- [ ] **Step 1: Build it.**
  - **The section.** Add a section titled "Repeating bills" after "Bills" on `budgets.html`.
    - Hint text: "Rent, a phone plan or a subscription that comes back on a schedule. Spendsafe adds it to your transactions on the day it's due, and until then sets it aside in safe to spend (card ones show up on your card instead)."
  - **The list.** Each item shows its name, the amount via `formatMoney(Math.abs(...))`, how often (the same labels as `SCHEDULES`), its account name, and "Next: <formatDate(nextDueDate)>".
    - A "Change amount" inline form PATCHes the amount.
    - A "Stop" button DELETEs the item after `confirm()`. The confirm text: "Stop repeating "<name>"? Transactions already added stay."
  - **The form.** "What is it?", "Amount", "How often?", "Next due date" (`type=date`, `min` = today from state), "Paid from" (checking, cash and card accounts only), and "Category" (spending categories plus "No category").
  - **The bill question.** Before POSTing, if an unpaid bill in `state.bills` has the same trimmed, case-insensitive name, `confirm()`: "You already have a bill called "<name>" due <date>. Replace it with this repeating bill? (Cancel keeps both.)" OK sends `replacesBillId`.
  - **The list refresh.** Reload `GET /api/recurring` in `render()`.
  - **Transactions.** In `transactions.js`, a row with `recurringId` gets a small hint "Repeats" under the store.
  - No inline scripts or styles, no `innerHTML`. Use `h()` and `clear()` from `app.js`.
- [ ] **Step 2:** Run `npm test`. Expect `fail 0`. The existing `pages.test` checks cover inline scripts, http and innerHTML.
- [ ] **Step 3: Manual check** (main session, with the demo loaded at :4380):
  - Add "Phone bill" as a repeating bill and confirm the replace prompt.
  - Add an item starting today and see it in Transactions with "Repeats".
  - Stop an item.

### Task 7: Docs (spendsafe-builder)

**Files:** Modify `spec.md`, `README.md`.

- [ ] **`spec.md`:**
  - Add a "Repeating bills (recurring items)" row to the features, with the Decisions above in plain words.
  - Add a safe-to-spend bullet: "**Repeating bills:** each due date of a repeating bill paid from checking or cash counts as a bill until it is added as a transaction on its due date; card ones count as card spending once added."
  - Remove "recurring items" from "Not in scope".
  - Add a "Later features (backlog)" section listing roadmap items 3–8, the cut items (bank CSV import, semester view, app lock, encryption at rest, monthly check-in, Explain this) and the later AI features. Use the one-line descriptions and notes from the 2026-12-16 kickoff, and mark them **not built**.
  - Note credit card coach and savings goals as "next".
- [ ] **`README.md`:** one short student-facing paragraph on repeating bills, saying where they live and that they add themselves on the due date while Spendsafe is running or the next time it starts.
- [ ] Run `npm test`. Expect `fail 0`.

### Task 8: Review (spendsafe-reviewer)

- [ ] Run a fresh `spendsafe-reviewer` on `recurring-items` vs `main`, with this plan and `spec.md`.
- [ ] The main session fixes must-fix findings, re-runs `npm test`, shows the user the output, and stops for the user to try it at :4380.

## Execution notes

- Tasks 1 and 2 touch different files and run **in parallel**. Task 3 needs both.
- Tasks 4 and 5 touch different files and run in parallel after Task 3. Task 6 needs Task 4. Task 7 can run alongside Task 6.
- Subagents don't commit. The main session checks each task (`npm test`) and commits it on `recurring-items` with a `feat:` or `test:` message.
