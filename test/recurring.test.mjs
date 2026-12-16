import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.mjs';
import { dueDatesBetween } from '../src/dates.mjs';
import {
  createRecurring, updateRecurring, deleteRecurring, listRecurring, postDueRecurring, unpostedRecurringDue,
} from '../src/recurring.mjs';

// Checking (opening $1,000.00), cash, a credit card and a meal plan.
function setup() {
  const db = openDb();
  const add = db.prepare('INSERT INTO accounts (id, name, type, unit, opening_cents, opening_date) VALUES (?, ?, ?, ?, ?, ?)');
  add.run('checking', 'Checking', 'checking', 'usd', 100000, '2026-08-17');
  add.run('cash', 'Cash', 'cash', 'usd', 0, '2026-08-17');
  add.run('card', 'Card', 'credit_card', 'usd', 0, '2026-08-17');
  add.run('dining', 'Dining dollars', 'meal_plan', 'usd', 30000, '2026-08-17');
  return db;
}
const rent = (over = {}) => ({ name: 'Rent', amountCents: 85000, categoryId: 'rent', accountId: 'checking', schedule: 'monthly', startDate: '2026-12-01', ...over });
const count = (db, table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
const txFor = (db, store) => db.prepare('SELECT * FROM transactions WHERE store = ? ORDER BY date').all(store).map((r) => ({ ...r }));
const datesFor = (db, store) => txFor(db, store).map((t) => t.date);

test('amounts are stored negative, like spending', () => {
  const db = setup();
  const item = createRecurring(db, rent());
  const row = { ...db.prepare('SELECT * FROM recurring').get() };
  assert.equal(row.amount_cents, -85000);
  assert.equal(item.amountCents, -85000);
  assert.deepEqual(listRecurring(db, '2026-11-20'), [{
    id: item.id, name: 'Rent', amountCents: -85000, categoryId: 'rent', accountId: 'checking',
    schedule: 'monthly', startDate: '2026-12-01', nextDueDate: '2026-12-01',
  }]);
  assert.deepEqual(item, listRecurring(db, '2026-11-20')[0]);
  assert.match(item.id, /^[0-9a-f-]{36}$/);
});

test('createRecurring rejects zero, negative, fractional and non-number amounts, and saves nothing', () => {
  const db = setup();
  for (const amountCents of [0, -1, -85000, 12.5, '85000', Number.NaN, Number.MAX_SAFE_INTEGER + 1, null, undefined]) {
    assert.throws(() => createRecurring(db, rent({ amountCents })), RangeError, String(amountCents));
  }
  assert.equal(count(db, 'recurring'), 0);
  // the largest safe integer is accepted as is
  assert.equal(createRecurring(db, rent({ amountCents: Number.MAX_SAFE_INTEGER })).amountCents, -Number.MAX_SAFE_INTEGER);
});

test('a missing account or an unknown schedule is refused by the database, and nothing is saved', () => {
  const db = setup();
  assert.throws(() => createRecurring(db, rent({ accountId: null })), /NOT NULL constraint failed/);
  assert.throws(() => createRecurring(db, rent({ accountId: 'nope' })), /FOREIGN KEY constraint failed/);
  assert.throws(() => createRecurring(db, rent({ schedule: 'yearly' })), /CHECK constraint failed/);
  assert.equal(count(db, 'recurring'), 0);
});

test('posting adds each due date once, even when run twice', () => {
  const db = setup();
  createRecurring(db, rent());
  assert.equal(postDueRecurring(db, '2027-02-15'), 3);
  const txs = txFor(db, 'Rent');
  assert.deepEqual(txs.map((t) => t.date), ['2026-12-01', '2027-01-01', '2027-02-01']);
  for (const t of txs) {
    assert.deepEqual(
      [t.amount_cents, t.kind, t.store, t.category_id, t.account_id, t.transfer_account_id, t.note],
      [-85000, 'spend', 'Rent', 'rent', 'checking', null, ''],
    );
  }
  // every post points at its transaction
  const posts = db.prepare('SELECT due_date, transaction_id FROM recurring_posts ORDER BY due_date').all().map((r) => ({ ...r }));
  assert.deepEqual(posts, txs.map((t) => ({ due_date: t.date, transaction_id: t.id })));
  assert.equal(postDueRecurring(db, '2027-02-15'), 0);
  assert.equal(count(db, 'transactions'), 3);
  assert.equal(count(db, 'recurring_posts'), 3);
});

test('an app left closed for weeks catches up once, run after run', () => {
  const db = setup();
  createRecurring(db, rent());
  assert.equal(postDueRecurring(db, '2026-11-30'), 0); // before the start date
  assert.equal(postDueRecurring(db, '2026-12-01'), 1); // due date equal to today posts
  assert.equal(postDueRecurring(db, '2026-12-16'), 0);
  assert.equal(postDueRecurring(db, '2027-02-15'), 2);
  assert.equal(postDueRecurring(db, '2027-02-15'), 0);
  assert.deepEqual(datesFor(db, 'Rent'), ['2026-12-01', '2027-01-01', '2027-02-01']);
  const checking = db.prepare("SELECT SUM(amount_cents) AS s FROM transactions WHERE account_id = 'checking'").get().s;
  assert.equal(checking, -255000);
});

test('with no items, posting does nothing', () => {
  assert.equal(postDueRecurring(setup(), '2026-12-16'), 0);
});

test('every schedule posts on its own dates', () => {
  const db = setup();
  const items = [
    createRecurring(db, rent({ name: 'Weekly', schedule: 'weekly', startDate: '2026-12-03', amountCents: 1000 })),
    createRecurring(db, rent({ name: 'Biweekly', schedule: 'biweekly', startDate: '2026-12-10', amountCents: 2000 })),
    createRecurring(db, rent({ name: 'Semimonthly', schedule: 'semimonthly', startDate: '2026-12-05', amountCents: 3000 })),
    createRecurring(db, rent({ name: 'Monthly', schedule: 'monthly', startDate: '2026-12-31', amountCents: 4000 })),
  ];
  const expected = {
    Weekly: ['2026-12-03', '2026-12-10', '2026-12-17', '2026-12-24', '2026-12-31', '2027-01-07', '2027-01-14', '2027-01-21', '2027-01-28'],
    Biweekly: ['2026-12-10', '2026-12-24', '2027-01-07', '2027-01-21'],
    Semimonthly: ['2026-12-15', '2027-01-01', '2027-01-15'],
    Monthly: ['2026-12-31', '2027-01-31'],
  };
  assert.equal(postDueRecurring(db, '2027-01-31'), 18);
  for (const item of items) {
    assert.deepEqual(datesFor(db, item.name), expected[item.name], item.name);
    assert.deepEqual(datesFor(db, item.name), dueDatesBetween(item.schedule, item.startDate, item.startDate, '2027-01-31'), item.name);
  }
  const total = db.prepare("SELECT SUM(amount_cents) AS s FROM transactions WHERE kind = 'spend'").get().s;
  assert.equal(total, -(9 * 1000 + 4 * 2000 + 3 * 3000 + 2 * 4000));
});

test('a monthly item on the 31st posts on each month\'s last day, then the 31st again', () => {
  const db = setup();
  createRecurring(db, rent({ startDate: '2027-01-31' }));
  assert.equal(postDueRecurring(db, '2027-03-31'), 3);
  assert.deepEqual(datesFor(db, 'Rent'), ['2027-01-31', '2027-02-28', '2027-03-31']);
});

test('a monthly item on the 31st posts on Feb 29 in a leap year, across the year end', () => {
  const db = setup();
  createRecurring(db, rent({ startDate: '2027-12-31' }));
  assert.equal(postDueRecurring(db, '2028-03-30'), 3);
  assert.deepEqual(datesFor(db, 'Rent'), ['2027-12-31', '2028-01-31', '2028-02-29']);
  assert.equal(postDueRecurring(db, '2028-03-31'), 1);
  assert.deepEqual(datesFor(db, 'Rent'), ['2027-12-31', '2028-01-31', '2028-02-29', '2028-03-31']);
});

test('a deleted posted transaction does not come back', () => {
  const db = setup();
  createRecurring(db, rent());
  postDueRecurring(db, '2027-02-15');
  db.prepare("DELETE FROM transactions WHERE store = 'Rent' AND date = '2027-01-01'").run();
  assert.equal(postDueRecurring(db, '2027-02-15'), 0);
  assert.deepEqual(datesFor(db, 'Rent'), ['2026-12-01', '2027-02-01']);
  assert.deepEqual({ ...db.prepare("SELECT transaction_id FROM recurring_posts WHERE due_date = '2027-01-01'").get() }, { transaction_id: null });
  assert.deepEqual(unpostedRecurringDue(db, null, '2027-03-01'), []);
  assert.deepEqual(unpostedRecurringDue(db, '2027-01-01', '2027-01-02'), []);
  // the next month still posts as usual
  assert.equal(postDueRecurring(db, '2027-03-01'), 1);
  assert.deepEqual(datesFor(db, 'Rent'), ['2026-12-01', '2027-02-01', '2027-03-01']);
});

test('a null category posts and projects fine', () => {
  const db = setup();
  const item = createRecurring(db, { name: 'Gym', amountCents: 2500, accountId: 'checking', schedule: 'monthly', startDate: '2026-12-20' });
  assert.equal(item.categoryId, null);
  assert.deepEqual(unpostedRecurringDue(db, '2026-12-16', '2027-01-21'), [
    { name: 'Gym', amountCents: 2500, dueDate: '2026-12-20' },
    { name: 'Gym', amountCents: 2500, dueDate: '2027-01-20' },
  ]);
  assert.equal(postDueRecurring(db, '2026-12-20'), 1);
  const [t] = txFor(db, 'Gym');
  assert.deepEqual([t.date, t.amount_cents, t.category_id, t.kind], ['2026-12-20', -2500, null, 'spend']);
});

test('unpostedRecurringDue with no items is empty and never reads the dates', () => {
  // A restored expected_income row with a time on it must not break safe to spend for a student with no repeating bills.
  assert.deepEqual(unpostedRecurringDue(openDb(), null, '2026-12-15T00:00'), []);
  assert.deepEqual(unpostedRecurringDue(openDb(), '2026-12-14', '2026-12-15T00:00'), []);
});

test('unpostedRecurringDue counts from <= d < before, from the start date when from is null', () => {
  const db = setup();
  createRecurring(db, rent({ name: 'Phone', amountCents: 4000, accountId: 'cash', schedule: 'semimonthly', startDate: '2026-12-15' }));
  assert.deepEqual(unpostedRecurringDue(db, null, '2027-01-15'), [
    { name: 'Phone', amountCents: 4000, dueDate: '2026-12-15' },
    { name: 'Phone', amountCents: 4000, dueDate: '2027-01-01' },
  ]);
  // from equal to a due date includes it; before equal to a due date leaves it out
  assert.deepEqual(unpostedRecurringDue(db, '2027-01-01', '2027-01-15').map((b) => b.dueDate), ['2027-01-01']);
  assert.deepEqual(unpostedRecurringDue(db, '2027-01-02', '2027-01-15'), []);
  assert.deepEqual(unpostedRecurringDue(db, '2027-01-02', '2027-01-16').map((b) => b.dueDate), ['2027-01-15']);
  // before not after from: nothing
  assert.deepEqual(unpostedRecurringDue(db, '2027-01-15', '2027-01-15'), []);
  assert.deepEqual(unpostedRecurringDue(db, '2027-01-15', '2027-01-01'), []);
  // posted dates are not due any more
  postDueRecurring(db, '2027-01-01');
  assert.deepEqual(unpostedRecurringDue(db, null, '2027-01-16').map((b) => b.dueDate), ['2027-01-15']);
});

test('only checking and cash items are projected', () => {
  const db = setup();
  db.prepare("INSERT INTO accounts (id, name, type, unit, opening_cents, opening_date) VALUES ('savings', 'Savings', 'savings', 'usd', 0, '2026-08-17')").run();
  db.prepare("INSERT INTO accounts (id, name, type, unit, opening_cents, opening_date) VALUES ('swipes', 'Swipes', 'meal_plan', 'swipes', 120, '2026-08-17')").run();
  for (const accountId of ['checking', 'cash', 'card', 'dining', 'savings', 'swipes']) {
    createRecurring(db, rent({ name: accountId, amountCents: 100, accountId, startDate: '2026-12-16' }));
  }
  // soonest first, then by name
  assert.deepEqual(unpostedRecurringDue(db, null, '2026-12-17'), [
    { name: 'cash', amountCents: 100, dueDate: '2026-12-16' },
    { name: 'checking', amountCents: 100, dueDate: '2026-12-16' },
  ]);
});

test('deleting an item keeps its posted transactions and stops future ones', () => {
  const db = setup();
  const item = createRecurring(db, rent());
  postDueRecurring(db, '2027-01-15');
  assert.equal(deleteRecurring(db, item.id), true);
  assert.equal(deleteRecurring(db, item.id), false);
  assert.equal(deleteRecurring(db, 'nope'), false);
  assert.equal(count(db, 'recurring'), 0);
  assert.equal(count(db, 'recurring_posts'), 0);
  assert.deepEqual(datesFor(db, 'Rent'), ['2026-12-01', '2027-01-01']);
  assert.equal(postDueRecurring(db, '2027-03-15'), 0);
  assert.deepEqual(datesFor(db, 'Rent'), ['2026-12-01', '2027-01-01']);
  assert.deepEqual(unpostedRecurringDue(db, null, '2027-04-01'), []);
  assert.deepEqual(listRecurring(db, '2027-03-15'), []);
});

test('replacing a bill deletes it in the same step', () => {
  const db = setup();
  const bill = db.prepare("INSERT INTO bills (id, name, amount_cents, due_date, account_id, paid) VALUES (?, ?, ?, ?, 'checking', ?)");
  bill.run('phone', 'Phone bill', 4500, '2026-12-20', 0);
  bill.run('paid', 'Phone bill', 4500, '2026-11-20', 1);
  const phone = { name: 'Phone bill', amountCents: 4500, categoryId: 'phone', accountId: 'checking', schedule: 'monthly', startDate: '2026-12-20' };

  // a paid bill or an unknown id throws, and nothing is saved
  assert.throws(() => createRecurring(db, phone, { replacesBillId: 'paid' }), RangeError);
  assert.throws(() => createRecurring(db, phone, { replacesBillId: 'nope' }), RangeError);
  assert.equal(count(db, 'recurring'), 0);
  assert.deepEqual(db.prepare('SELECT id FROM bills ORDER BY id').all().map((r) => r.id), ['paid', 'phone']);

  // a bad amount with a valid bill also leaves the bill alone
  assert.throws(() => createRecurring(db, { ...phone, amountCents: 0 }, { replacesBillId: 'phone' }), RangeError);
  // so does a database error after the bill check
  assert.throws(() => createRecurring(db, { ...phone, accountId: 'nope' }, { replacesBillId: 'phone' }), /FOREIGN KEY constraint failed/);
  assert.equal(count(db, 'recurring'), 0);
  assert.deepEqual(db.prepare('SELECT id FROM bills ORDER BY id').all().map((r) => r.id), ['paid', 'phone']);

  const item = createRecurring(db, phone, { replacesBillId: 'phone' });
  assert.equal(item.name, 'Phone bill');
  assert.equal(count(db, 'recurring'), 1);
  assert.deepEqual(db.prepare('SELECT id FROM bills ORDER BY id').all().map((r) => r.id), ['paid']);
});

test('a bill due before the start date can not be replaced, and nothing is saved', () => {
  const db = setup();
  db.prepare("INSERT INTO bills (id, name, amount_cents, due_date, account_id, paid) VALUES ('bus', 'Bus ticket', 4500, '2026-12-17', 'checking', 0)").run();
  const bus = { name: 'Bus ticket', amountCents: 4500, categoryId: null, accountId: 'checking', schedule: 'monthly', startDate: '2026-12-18' };
  // one day after the due date: refused
  assert.throws(() => createRecurring(db, bus, { replacesBillId: 'bus' }), RangeError);
  // across a year end too
  assert.throws(() => createRecurring(db, { ...bus, startDate: '2027-01-01' }, { replacesBillId: 'bus' }), RangeError);
  assert.equal(count(db, 'recurring'), 0);
  assert.deepEqual(db.prepare('SELECT id, due_date FROM bills').all().map((r) => ({ ...r })), [{ id: 'bus', due_date: '2026-12-17' }]);
  // on the due date itself: allowed
  createRecurring(db, { ...bus, startDate: '2026-12-17' }, { replacesBillId: 'bus' });
  assert.equal(count(db, 'recurring'), 1);
  assert.equal(count(db, 'bills'), 0);
});

test('twice a month: the first real due date (1st or 15th), not the start date, must be on or before the bill', () => {
  const db = setup();
  db.prepare("INSERT INTO bills (id, name, amount_cents, due_date, account_id, paid) VALUES ('bus', 'Bus ticket', 4500, '2026-12-17', 'checking', 0)").run();
  const bus = { name: 'Bus ticket', amountCents: 4500, categoryId: null, accountId: 'checking', schedule: 'semimonthly' };
  // starts 12-16 or 12-17, but first falls due 2027-01-01: refused, nothing saved
  assert.throws(() => createRecurring(db, { ...bus, startDate: '2026-12-16' }, { replacesBillId: 'bus' }), RangeError);
  assert.throws(() => createRecurring(db, { ...bus, startDate: '2026-12-17' }, { replacesBillId: 'bus' }), RangeError);
  assert.equal(count(db, 'recurring'), 0);
  assert.equal(count(db, 'bills'), 1);
  // starts 12-15, first falls due 12-15: allowed
  createRecurring(db, { ...bus, startDate: '2026-12-15' }, { replacesBillId: 'bus' });
  assert.equal(count(db, 'recurring'), 1);
  assert.equal(count(db, 'bills'), 0);
});

test('without replacesBillId, bills are left alone', () => {
  const db = setup();
  db.prepare("INSERT INTO bills (id, name, amount_cents, due_date, account_id, paid) VALUES ('phone', 'Phone bill', 4500, '2026-12-20', 'checking', 0)").run();
  createRecurring(db, rent({ name: 'Phone bill', amountCents: 4500 }));
  assert.equal(count(db, 'bills'), 1);
});

test('listRecurring gives the next unposted due date, ordered by name', () => {
  const db = setup();
  createRecurring(db, rent()); // monthly from 2026-12-01
  createRecurring(db, rent({ name: 'Bus pass', amountCents: 6000, categoryId: null, schedule: 'semimonthly', startDate: '2026-12-16' }));
  createRecurring(db, rent({ name: 'Netflix', amountCents: 799, schedule: 'monthly', startDate: '2027-01-31' }));
  const next = (today) => listRecurring(db, today).map((i) => [i.name, i.nextDueDate]);

  assert.deepEqual(next('2026-12-14'), [['Bus pass', '2027-01-01'], ['Netflix', '2027-01-31'], ['Rent', '2027-01-01']]);
  // a due date of today that has not posted yet is still next
  assert.deepEqual(next('2027-01-01'), [['Bus pass', '2027-01-01'], ['Netflix', '2027-01-31'], ['Rent', '2027-01-01']]);
  postDueRecurring(db, '2027-01-01');
  assert.deepEqual(next('2027-01-01'), [['Bus pass', '2027-01-15'], ['Netflix', '2027-01-31'], ['Rent', '2027-02-01']]);
  // Feb 28, not Feb 31, then the 31st again
  postDueRecurring(db, '2027-01-31');
  assert.deepEqual(next('2027-01-31'), [['Bus pass', '2027-02-01'], ['Netflix', '2027-02-28'], ['Rent', '2027-02-01']]);
});

test('listRecurring skips due dates that were posted ahead of today', () => {
  const db = setup();
  const item = createRecurring(db, rent());
  const post = db.prepare('INSERT INTO recurring_posts (recurring_id, due_date, transaction_id) VALUES (?, ?, NULL)');
  for (const d of ['2027-01-01', '2027-02-01', '2027-03-01']) post.run(item.id, d);
  assert.equal(listRecurring(db, '2026-12-14')[0].nextDueDate, '2027-04-01');
  // a post far ahead does not stop the search
  post.run(item.id, '2029-06-01');
  for (let m = 4; m <= 12; m++) post.run(item.id, `2027-${String(m).padStart(2, '0')}-01`);
  for (let y = 2028; y <= 2029; y++) for (let m = 1; m <= 12; m++) if (!(y === 2029 && m === 6)) post.run(item.id, `${y}-${String(m).padStart(2, '0')}-01`);
  assert.equal(listRecurring(db, '2026-12-14')[0].nextDueDate, '2030-01-01');
});

test('updateRecurring changes name, amount, category and account; posted transactions stay as they were', () => {
  const db = setup();
  const item = createRecurring(db, rent());
  postDueRecurring(db, '2026-12-01');
  const updated = updateRecurring(db, item.id, { name: 'Rent share', amountCents: 90000, categoryId: null, accountId: 'cash' });
  assert.deepEqual(updated, {
    id: item.id, name: 'Rent share', amountCents: -90000, categoryId: null, accountId: 'cash',
    schedule: 'monthly', startDate: '2026-12-01', nextDueDate: '2027-01-01',
  });
  assert.deepEqual(txFor(db, 'Rent').map((t) => [t.date, t.amount_cents, t.category_id, t.account_id]), [['2026-12-01', -85000, 'rent', 'checking']]);
  postDueRecurring(db, '2027-01-01');
  assert.deepEqual(txFor(db, 'Rent share').map((t) => [t.date, t.amount_cents, t.category_id, t.account_id]), [['2027-01-01', -90000, null, 'cash']]);
});

test('updateRecurring leaves fields it is not given, and only the given ones change', () => {
  const db = setup();
  const item = createRecurring(db, rent());
  assert.deepEqual(updateRecurring(db, item.id, {}), item);
  assert.deepEqual(updateRecurring(db, item.id, { amountCents: 1 }), { ...item, amountCents: -1 });
  assert.deepEqual(updateRecurring(db, item.id, { categoryId: 'housing' }), { ...item, amountCents: -1, categoryId: 'housing' });
  // schedule and start date are not editable: delete and add again
  assert.deepEqual(updateRecurring(db, item.id, { schedule: 'weekly', startDate: '2027-05-05' }), { ...item, amountCents: -1, categoryId: 'housing' });
});

test('updateRecurring returns null for an unknown item and rejects bad amounts without saving', () => {
  const db = setup();
  const item = createRecurring(db, rent());
  assert.equal(updateRecurring(db, 'nope', { name: 'X' }), null);
  for (const amountCents of [0, -1, 12.5, '85000', Number.NaN, Number.MAX_SAFE_INTEGER + 1, null]) {
    assert.throws(() => updateRecurring(db, item.id, { name: 'Changed', amountCents }), RangeError, String(amountCents));
  }
  assert.deepEqual(listRecurring(db, '2026-11-20')[0], item);
});
