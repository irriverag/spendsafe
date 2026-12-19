import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.mjs';
import { loadDemo, readDemoFile } from '../src/demo.mjs';
import { addDays } from '../src/dates.mjs';
import { balances, nextIncome, safeToSpend } from '../src/money.mjs';
import { createRecurring, postDueRecurring } from '../src/recurring.mjs';
import { runQuery } from '../src/queries.mjs';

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
  // horizon 2027-01-01, statement $214.09 due 12-25; the $45 bus ticket was due 12-17 and is
  // still not marked paid in the demo, so it is overdue and counts too
  const s = safeToSpend(db, '2026-12-19');
  assert.equal(s.amountCents, 127613 - 4500);
  assert.deepEqual(s.bills.map((b) => [b.name, b.amountCents, b.dueDate]), [
    ['Bus ticket home for break', 4500, '2026-12-17'],
    ['Student credit card statement', 21409, '2026-12-25'],
  ]);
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

test('entries dated before an account opened are already in its opening amount', () => {
  const d = fresh({ checking: 100000 });
  const spend = (id, date, amount) =>
    d.prepare("INSERT INTO transactions (id, account_id, date, amount_cents, store, note, kind) VALUES (?, 'checking', ?, ?, 'Store', '', 'spend')").run(id, date, amount);
  spend('s1', '2026-08-16', -700); // the day before opening
  assert.equal(balances(d).checking, 100000);
  assert.equal(safeToSpend(d, TODAY).amountCents, 100000);
  spend('s2', '2026-08-17', -300); // the opening date itself
  assert.equal(balances(d).checking, 99700);
  assert.equal(safeToSpend(d, TODAY).amountCents, 99700);

  // Each side of a transfer goes by its own account's opening date.
  d.prepare("INSERT INTO accounts (id, name, type, opening_cents, opening_date) VALUES ('card', 'Card', 'credit_card', -50000, '2026-09-01')").run();
  const transfer = (id, from, to, date, amount) =>
    d.prepare("INSERT INTO transactions (id, account_id, transfer_account_id, date, amount_cents, store, note, kind) VALUES (?, ?, ?, ?, ?, '', '', 'transfer')").run(id, from, to, date, amount);
  transfer('t1', 'checking', 'card', '2026-08-31', 1000);
  assert.deepEqual(balances(d), { checking: 98700, cash: 0, card: -50000 });
  transfer('t2', 'card', 'checking', '2026-08-31', 200);
  assert.deepEqual(balances(d), { checking: 98900, cash: 0, card: -50000 });
  transfer('t3', 'checking', 'card', '2026-09-01', 40);
  transfer('t4', 'card', 'checking', '2026-09-01', 5);
  assert.deepEqual(balances(d), { checking: 98865, cash: 0, card: -49965 });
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

test('unpaid bills count up to, but not including, the next income date, overdue ones too', () => {
  const d = fresh({ checking: 10000 });
  addSource(d, 'biweekly', '2026-12-04'); // 12-18
  addBill(d, 'yesterday', 111, '2026-12-13'); // overdue and still unpaid: the money is still owed
  addBill(d, 'today', 200, '2026-12-14');
  addBill(d, 'before', 300, '2026-12-17');
  addBill(d, 'on-payday', 400, '2026-12-18');
  const s = safeToSpend(d, TODAY);
  assert.deepEqual(s.bills.map((b) => b.name), ['Bill yesterday', 'Bill today', 'Bill before']);
  assert.equal(s.billsCents, 611);
});

test('an overdue bill stops counting once it is marked paid', () => {
  const d = fresh({ checking: 10000 });
  addSource(d, 'biweekly', '2026-12-04');
  addBill(d, 'old', 600, '2026-11-30', 1);
  assert.equal(safeToSpend(d, TODAY).billsCents, 0);
});

test('an overdue card statement counts until it is paid', () => {
  const d = fresh({ checking: 100000 });
  addSource(d, 'biweekly', '2026-12-04');
  d.prepare("INSERT INTO accounts (id, name, type, opening_cents, opening_date) VALUES ('card', 'Card', 'credit_card', -25000, '2026-08-17')").run();
  d.prepare("INSERT INTO card_statements (account_id, close_date, balance_cents, due_date) VALUES ('card', '2026-11-15', 25000, '2026-12-10')").run();
  assert.deepEqual(safeToSpend(d, TODAY).bills.map((b) => [b.name, b.amountCents]), [['Card statement', 25000]]);
  d.prepare("INSERT INTO transactions (id, account_id, transfer_account_id, date, amount_cents, store, category_id, note, kind) VALUES ('p', 'checking', 'card', '2026-12-14', 25000, '', NULL, '', 'transfer')").run();
  assert.deepEqual(safeToSpend(d, TODAY).bills, []);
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

// ---- paying a card statement -------------------------------------------------------------------
// The statement is a bill on its due date. Paying it is a transfer from checking to the card, which
// already takes the money out of checking, so the paid part must stop counting as a bill.

function cardDb({ owed = 30000, statement = 30000 } = {}) {
  const d = fresh({ checking: 100000 });
  d.prepare("INSERT INTO accounts (id, name, type, opening_cents, opening_date) VALUES ('card', 'Card', 'credit_card', ?, '2026-08-17')").run(-owed);
  d.prepare("INSERT INTO card_statements (account_id, close_date, balance_cents, due_date) VALUES ('card', '2026-12-01', ?, '2026-12-20')").run(statement);
  return d;
}
const payCard = (d, id, amount, date) =>
  d.prepare("INSERT INTO transactions (id, account_id, transfer_account_id, date, amount_cents, store, category_id, note, kind) VALUES (?, 'checking', 'card', ?, ?, 'Card payment', NULL, '', 'transfer')").run(id, date, amount);
const cardBills = (s) => s.bills.map((b) => [b.name, b.amountCents]);

test('a statement paid in full stops counting, so paying it does not lower safe to spend twice', () => {
  const d = cardDb();
  const before = safeToSpend(d, TODAY);
  assert.equal(before.amountCents, 70000);
  payCard(d, 'p1', 30000, '2026-12-10');
  const after = safeToSpend(d, TODAY);
  assert.deepEqual(cardBills(after), []);
  assert.equal(after.amountCents, 70000);
});

test('a part payment leaves the rest of the statement as the bill', () => {
  const d = cardDb();
  payCard(d, 'p1', 10000, '2026-12-14');
  const s = safeToSpend(d, TODAY);
  assert.deepEqual(cardBills(s), [['Card statement', 20000]]);
  assert.equal(s.amountCents, 70000);
});

test('a payment made before the statement closed is already in its balance, so it does not count again', () => {
  const d = cardDb({ owed: 40000 });
  payCard(d, 'p0', 10000, '2026-11-25');
  assert.deepEqual(cardBills(safeToSpend(d, TODAY)), [['Card statement', 30000]]);
});

test('payments go to the oldest unpaid statement first', () => {
  const d = cardDb({ owed: 50000 });
  d.prepare("INSERT INTO card_statements (account_id, close_date, balance_cents, due_date) VALUES ('card', '2026-11-01', 20000, '2026-11-25')").run();
  payCard(d, 'late', 20000, '2026-12-05'); // the November statement, paid late
  assert.deepEqual(cardBills(safeToSpend(d, TODAY)), [['Card statement', 30000]]);
});

test('card spending not on a bill yet stays right after the statement is paid', () => {
  const d = cardDb({ owed: 34000 });
  assert.equal(safeToSpend(d, TODAY).unbilledCardCents, 4000);
  payCard(d, 'p1', 30000, '2026-12-10');
  assert.equal(safeToSpend(d, TODAY).unbilledCardCents, 4000);
});

test('the demo statements were all paid except the open one, and the state shows what is still due', async () => {
  const { startTestApp } = await import('./support/app.mjs');
  const app = await startTestApp({ demo: true });
  try {
    const { cardStatements, safeToSpend: s } = (await app.get('/api/state')).json;
    assert.deepEqual(cardStatements.map((c) => c.amountDueCents), [0, 0, 0, 21409]);
    assert.equal(s.amountCents, 144522);
    assert.equal(s.unbilledCardCents, 10631);
  } finally {
    await app.close();
  }
});

// ---- recurring items -----------------------------------------------------------------------------
// Until a due date posts it is a bill; once it posts it is a spend transaction. Never both, never neither.

function recurringDb({ schedule = 'monthly', startDate = '2026-12-16', amountCents = 30000, accountId = 'checking' } = {}) {
  const d = fresh({ checking: 100000 });
  addSource(d, 'biweekly', '2026-12-04'); // next payday 2026-12-18
  createRecurring(d, { name: 'Rent', amountCents, categoryId: 'rent', accountId, schedule, startDate });
  return d;
}

test('a recurring item on checking counts before next income, once', () => {
  const d = recurringDb();
  const before = safeToSpend(d, TODAY);
  assert.equal(before.amountCents, 70000);
  assert.deepEqual(before.bills, [{ name: 'Rent', amountCents: 30000, dueDate: '2026-12-16' }]);
  assert.equal(postDueRecurring(d, '2026-12-16'), 1);
  const after = safeToSpend(d, '2026-12-16');
  assert.equal(after.spendableCents, 70000);
  assert.deepEqual(after.bills, []);
  assert.equal(after.billsCents, 0);
  assert.equal(after.amountCents, 70000);
  // posting again changes nothing
  assert.equal(postDueRecurring(d, '2026-12-16'), 0);
  assert.equal(safeToSpend(d, '2026-12-16').amountCents, 70000);
});

test('a due date of today that has not posted yet still counts', () => {
  const s = safeToSpend(recurringDb(), '2026-12-16');
  assert.equal(s.billsCents, 30000);
  assert.equal(s.spendableCents, 100000);
  assert.equal(s.amountCents, 70000);
});

test('a due date on the next payday is not counted, the day before is', () => {
  const onPayday = safeToSpend(recurringDb({ startDate: '2026-12-18' }), TODAY);
  assert.equal(onPayday.billsCents, 0);
  assert.equal(onPayday.amountCents, 100000);
  const dayBefore = safeToSpend(recurringDb({ startDate: '2026-12-17' }), TODAY);
  assert.equal(dayBefore.billsCents, 30000);
  assert.equal(dayBefore.amountCents, 70000);
});

test('due dates missed while the app was closed count as overdue until they post, then never again', () => {
  // weekly from 2026-11-23: 11-23, 11-30, 12-07 and 12-14 (today) are all unposted; 12-21 is after payday
  const d = recurringDb({ schedule: 'weekly', startDate: '2026-11-23', amountCents: 10000 });
  const before = safeToSpend(d, TODAY);
  assert.deepEqual(before.bills.map((b) => [b.dueDate, b.amountCents]), [
    ['2026-11-23', 10000], ['2026-11-30', 10000], ['2026-12-07', 10000], ['2026-12-14', 10000],
  ]);
  assert.equal(before.amountCents, 60000);
  assert.equal(postDueRecurring(d, TODAY), 4);
  const after = safeToSpend(d, TODAY);
  assert.deepEqual([after.spendableCents, after.billsCents, after.amountCents], [60000, 0, 60000]);
  assert.equal(postDueRecurring(d, TODAY), 0);
  assert.equal(safeToSpend(d, TODAY).amountCents, 60000);
});

test('a recurring item on cash counts like one on checking', () => {
  assert.equal(safeToSpend(recurringDb({ accountId: 'cash' }), TODAY).billsCents, 30000);
});

test('a card or meal-plan recurring item is never a bill', () => {
  const d = fresh({ checking: 100000 });
  addSource(d, 'biweekly', '2026-12-04');
  d.prepare("INSERT INTO accounts (id, name, type, unit, opening_cents, opening_date) VALUES ('card', 'Card', 'credit_card', 'usd', 0, '2026-08-17')").run();
  d.prepare("INSERT INTO accounts (id, name, type, unit, opening_cents, opening_date) VALUES ('dining', 'Dining dollars', 'meal_plan', 'usd', 30000, '2026-08-17')").run();
  createRecurring(d, { name: 'Streaming', amountCents: 1599, accountId: 'card', schedule: 'monthly', startDate: '2026-12-16' });
  createRecurring(d, { name: 'Meal top-up', amountCents: 2500, accountId: 'dining', schedule: 'weekly', startDate: '2026-12-16' });
  const before = safeToSpend(d, TODAY);
  assert.deepEqual([before.billsCents, before.unbilledCardCents, before.amountCents], [0, 0, 100000]);
  assert.equal(postDueRecurring(d, '2026-12-16'), 2);
  const after = safeToSpend(d, '2026-12-16');
  assert.deepEqual([after.billsCents, after.unbilledCardCents, after.amountCents], [0, 1599, 100000]);
});

// The demo semester has two items: Campus gym (checking, monthly from 2027-01-02, $20.00) and
// TuneBox Student (card, monthly from 2027-01-05, $5.99). Both start after every pinned date.

test('demo recurring items leave the pinned values alone', () => {
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM recurring').get().n, 2);
  const s = safeToSpend(db, '2026-12-14');
  assert.equal(s.amountCents, 144522);
  assert.equal(s.unbilledCardCents, 10631);
  assert.deepEqual(s.bills.map((b) => b.name), ['Bus ticket home for break']);
  // 127613 less the overdue $45.00 bus ticket, as in 'card statement counts once it falls before next income'
  const later = safeToSpend(db, '2026-12-19');
  assert.equal(later.amountCents, 127613 - 4500);
  assert.equal(later.horizonDate, '2027-01-01');
  assert.deepEqual(later.bills.map((b) => b.name), ['Bus ticket home for break', 'Student credit card statement']);
  const b = balances(db);
  assert.deepEqual([b.checking, b.cash], [153938, 84]);
});

test('the demo gym counts once January starts', () => {
  const s = safeToSpend(db, '2027-01-01');
  assert.deepEqual(s.bills.filter((b) => b.name === 'Campus gym'), [{ name: 'Campus gym', amountCents: 2000, dueDate: '2027-01-02' }]);
  assert.equal(s.bills.some((b) => b.name.includes('TuneBox')), false);
});

test('posting the demo items on 2027-01-05 adds the gym and TuneBox once each', () => {
  const copy = openDb();
  loadDemo(copy, readDemoFile());
  assert.equal(postDueRecurring(copy, '2027-01-05'), 2);
  assert.equal(postDueRecurring(copy, '2027-01-05'), 0);
  const posted = copy.prepare(`SELECT account_id, transfer_account_id, date, amount_cents, store, category_id, note, kind
    FROM transactions WHERE id NOT LIKE 'demo-%' ORDER BY date`).all().map((r) => ({ ...r }));
  assert.deepEqual(posted, [
    { account_id: 'checking', transfer_account_id: null, date: '2027-01-02', amount_cents: -2000, store: 'Campus gym', category_id: 'health', note: '', kind: 'spend' },
    { account_id: 'card', transfer_account_id: null, date: '2027-01-05', amount_cents: -599, store: 'TuneBox Student', category_id: 'subscriptions', note: '', kind: 'spend' },
  ]);
  assert.equal(copy.prepare('SELECT COUNT(*) AS n FROM transactions').get().n, 186);
  // the shared demo database is untouched
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM transactions').get().n, 184);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM recurring_posts').get().n, 0);
});

test('a recurring item listed by upcomingBills', () => {
  const d = recurringDb();
  addBill(d, 'gym', 2000, '2026-12-16');
  const r = runQuery(d, 'upcomingBills', { days: 7 }, TODAY);
  assert.deepEqual(r.bills.map((b) => [b.name, b.amountCents, b.dueDate]), [['Bill gym', 2000, '2026-12-16'], ['Rent', 30000, '2026-12-16']]);
  assert.equal(r.totalCents, 32000);
  // the next one, 2027-01-16, is 33 days out
  assert.equal(runQuery(d, 'upcomingBills', { days: 1 }, TODAY).bills.length, 0);
  postDueRecurring(d, '2026-12-16');
  assert.deepEqual(runQuery(d, 'upcomingBills', { days: 7 }, '2026-12-16').bills.map((b) => b.name), ['Bill gym']);
});
