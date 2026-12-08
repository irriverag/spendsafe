import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.mjs';
import { loadDemo, readDemoFile } from '../src/demo.mjs';
import { addDays } from '../src/dates.mjs';
import { balances, nextIncome, safeToSpend } from '../src/money.mjs';

let db;
before(() => {
  db = openDb();
  loadDemo(db, readDemoFile());
});

// A small database for the edge cases: only what each test adds.
function fresh({ checking = 0, cash = 0, keepAside = null } = {}) {
  const d = openDb();
  const account = d.prepare('INSERT INTO accounts (id, name, type, unit, opening_cents, opening_date) VALUES (?, ?, ?, ?, ?, ?)');
  account.run('checking', 'Checking', 'checking', 'usd', checking, '2026-08-17');
  account.run('cash', 'Cash', 'cash', 'usd', cash, '2026-08-17');
  if (keepAside !== null) d.prepare("INSERT INTO settings (key, value) VALUES ('keepAsideCents', ?)").run(String(keepAside));
  return d;
}
const addBill = (d, id, amount, due, paid = 0) =>
  d.prepare("INSERT INTO bills (id, name, amount_cents, due_date, account_id, paid) VALUES (?, ?, ?, ?, 'checking', ?)").run(id, `Bill ${id}`, amount, due, paid);
const addSource = (d, schedule, lastPaid, name = 'Job') =>
  d.prepare("INSERT INTO income_sources (id, name, category_id, account_id, schedule, last_paid, typical_cents) VALUES (?, ?, 'paycheck', 'checking', ?, ?, 0)").run(`s-${name}`, name, schedule, lastPaid);
const TODAY = '2026-12-14';

test('demo on 2026-12-14', () => {
  const s = safeToSpend(db, '2026-12-14');
  assert.deepEqual(
    [s.amountCents, s.spendableCents, s.billsCents, s.keepAsideCents, s.horizonDate, s.unbilledCardCents, s.noIncomeExpected],
    [144522, 154022, 4500, 5000, '2026-12-18', 10631, false],
  );
  assert.deepEqual(s.bills.map((b) => b.name), ['Bus ticket home for break']);
});

test('card statement counts once it falls before next income', () => {
  const s = safeToSpend(db, '2026-12-19'); // horizon 2027-01-01, statement $214.09 due 12-25
  assert.equal(s.amountCents, 127613);
  assert.deepEqual(s.bills.map((b) => [b.name, b.amountCents, b.dueDate]), [['Student credit card statement', 21409, '2026-12-25']]);
});

test('balances match demo', () => {
  const b = balances(db);
  assert.equal(b.checking, 153938);
  assert.equal(b.cash, 84);
  assert.equal(b.card, -32040);
});

test('a card payment moves money without counting as spending', () => {
  const d = fresh({ checking: 10000 });
  d.prepare("INSERT INTO accounts (id, name, type, opening_cents, opening_date) VALUES ('card', 'Card', 'credit_card', -5000, '2026-08-17')").run();
  d.prepare("INSERT INTO transactions (id, account_id, transfer_account_id, date, amount_cents, store, note, kind) VALUES ('t1', 'checking', 'card', '2026-12-01', 5000, 'Card payment', '', 'transfer')").run();
  assert.deepEqual({ ...balances(d) }, { checking: 5000, cash: 0, card: 0 });
});

test('no income expected uses 30 days', () => {
  const d = fresh({ checking: 10000 });
  addBill(d, 'a', 3000, addDays(TODAY, 20));
  addBill(d, 'late', 9999, addDays(TODAY, 31));
  const s = safeToSpend(d, TODAY);
  assert.equal(s.amountCents, 7000);
  assert.equal(s.noIncomeExpected, true);
  assert.equal(s.horizonDate, addDays(TODAY, 30));
});

test('negative stays negative', () => {
  const d = fresh({ checking: 2000 });
  addSource(d, 'biweekly', '2026-12-04'); // next payday 2026-12-18
  addBill(d, 'rent', 5000, '2026-12-16');
  const s = safeToSpend(d, TODAY);
  assert.equal(s.amountCents, -3000);
  assert.equal(s.noIncomeExpected, false);
});

test('savings, the meal plan and credit cards are not spendable', () => {
  const d = fresh({ checking: 1000, cash: 500 });
  const add = d.prepare('INSERT INTO accounts (id, name, type, unit, opening_cents, opening_date) VALUES (?, ?, ?, ?, ?, ?)');
  add.run('savings', 'Savings', 'savings', 'usd', 90000, '2026-08-17');
  add.run('dining', 'Dining dollars', 'meal_plan', 'usd', 30000, '2026-08-17');
  add.run('swipes', 'Swipes', 'meal_plan', 'swipes', 120, '2026-08-17');
  add.run('card', 'Card', 'credit_card', 'usd', -4000, '2026-08-17');
  const s = safeToSpend(d, TODAY);
  assert.equal(s.spendableCents, 1500);
});

test('bills count from today up to, but not including, the next income date', () => {
  const d = fresh({ checking: 10000 });
  addSource(d, 'biweekly', '2026-12-04'); // 12-18
  addBill(d, 'yesterday', 111, '2026-12-13');
  addBill(d, 'today', 200, '2026-12-14');
  addBill(d, 'before', 300, '2026-12-17');
  addBill(d, 'on-payday', 400, '2026-12-18');
  const s = safeToSpend(d, TODAY);
  assert.deepEqual(s.bills.map((b) => b.name), ['Bill today', 'Bill before']);
  assert.equal(s.billsCents, 500);
});

test('paid bills do not count', () => {
  const d = fresh({ checking: 10000 });
  addSource(d, 'biweekly', '2026-12-04');
  addBill(d, 'paid', 700, '2026-12-16', 1);
  assert.equal(safeToSpend(d, TODAY).billsCents, 0);
});

test('keep-aside comes from settings and defaults to zero', () => {
  const a = fresh({ checking: 10000, keepAside: 2500 });
  const b = fresh({ checking: 10000 });
  assert.equal(safeToSpend(a, TODAY).amountCents, 7500);
  assert.equal(safeToSpend(b, TODAY).keepAsideCents, 0);
});

test('unbilled card spending is never below zero', () => {
  const d = fresh({ checking: 10000 });
  d.prepare("INSERT INTO accounts (id, name, type, opening_cents, opening_date) VALUES ('card', 'Card', 'credit_card', -1000, '2026-08-17')").run();
  d.prepare("INSERT INTO card_statements (account_id, close_date, balance_cents, due_date) VALUES ('card', '2026-11-28', 5000, '2026-12-25')").run();
  assert.equal(safeToSpend(d, TODAY).unbilledCardCents, 0);
});

test('with no card there is no unbilled spending', () => {
  assert.equal(safeToSpend(fresh({ checking: 100 }), TODAY).unbilledCardCents, 0);
});

test('nextIncome is the soonest date after today across sources and hand-entered money', () => {
  const d = fresh();
  addSource(d, 'biweekly', '2026-12-04', 'Job'); // 12-18
  addSource(d, 'monthly', '2026-12-01', 'Family'); // 2027-01-01
  assert.deepEqual({ ...nextIncome(d, TODAY) }, { date: '2026-12-18', name: 'Job' });
  d.prepare("INSERT INTO expected_income (id, date, amount_cents, account_id, category_id, note) VALUES ('e1', '2026-12-16', 5000, 'checking', 'other-income', 'Birthday money')").run();
  assert.deepEqual({ ...nextIncome(d, TODAY) }, { date: '2026-12-16', name: 'Birthday money' });
});

test('money arriving today is not the next income', () => {
  const d = fresh();
  d.prepare("INSERT INTO expected_income (id, date, amount_cents, account_id, category_id, note) VALUES ('e1', '2026-12-14', 5000, 'checking', 'other-income', '')").run();
  assert.equal(nextIncome(d, TODAY), null);
});

test('nextIncome is null when nothing is expected', () => {
  assert.equal(nextIncome(fresh(), TODAY), null);
});
