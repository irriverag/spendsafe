import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDb } from '../src/db.mjs';
import { loadDemo, readDemoFile } from '../src/demo.mjs';
import { safeToSpend } from '../src/money.mjs';
import { runQuery, QueryError } from '../src/queries.mjs';
import { fillTemplate } from '../src/templates.mjs';

const T = '2026-12-14';
let db;
before(() => {
  db = openDb();
  loadDemo(db, readDemoFile());
});

// ---- the numbers -------------------------------------------------------------------------

test('spendingByCategory', () => assert.equal(runQuery(db, 'spendingByCategory', { category: 'eating-out', month: '2026-11' }, T).totalCents, 22535));
test('spendingByCategory is zero for a category with no spending', () => {
  assert.equal(runQuery(db, 'spendingByCategory', { category: 'rent', month: '2026-11' }, T).totalCents, 0);
});
test('spendingByMonth', () => {
  const r = runQuery(db, 'spendingByMonth', { month: '2026-11' }, T);
  assert.equal(r.totalCents, 84103);
  assert.deepEqual(r.top.map((t) => t.category), ['eating-out', 'groceries', 'transport']);
});
test('spendingByMonth leaves card payments and transfers out', () => {
  const direct = db.prepare("SELECT -SUM(amount_cents) AS s FROM transactions WHERE kind = 'spend' AND date LIKE '2026-11-%'").get().s;
  assert.equal(runQuery(db, 'spendingByMonth', { month: '2026-11' }, T).totalCents, direct);
});
test('compareMonths', () => assert.equal(runQuery(db, 'compareMonths', { category: 'eating-out', monthA: '2026-10', monthB: '2026-11' }, T).differenceCents, 6137));
test('compareMonths for all spending adds up every category', () => {
  const r = runQuery(db, 'compareMonths', { category: 'all', monthA: '2026-10', monthB: '2026-11' }, T);
  assert.equal(r.totalBCents, 84103);
  assert.equal(r.differenceCents, r.totalBCents - r.totalACents);
});
test('topStores', () => assert.deepEqual(runQuery(db, 'topStores', { month: '2026-11', limit: 2 }, T).stores.map((s) => s.store), ['Greyline Bus', 'Corner Market']));
test('incomeByMonth', () => assert.equal(runQuery(db, 'incomeByMonth', { month: '2026-11' }, T).totalCents, 77165));
test('incomeByMonth lists each source', () => {
  const r = runQuery(db, 'incomeByMonth', { month: '2026-11' }, T);
  assert.equal(r.sources.reduce((s, x) => s + x.totalCents, 0), r.totalCents);
});
test('budgetStatus for one category and for all', () => {
  const one = runQuery(db, 'budgetStatus', { category: 'groceries', month: '2026-11' }, T);
  assert.deepEqual(one.items.map((i) => [i.category, i.limitCents]), [['groceries', 16000]]);
  const spent = db.prepare("SELECT -SUM(amount_cents) AS s FROM transactions WHERE kind = 'spend' AND category_id = 'groceries' AND date LIKE '2026-11-%'").get().s;
  assert.equal(one.items[0].spentCents, spent);
  assert.equal(runQuery(db, 'budgetStatus', { category: 'all', month: '2026-11' }, T).items.length, 6);
  assert.deepEqual(runQuery(db, 'budgetStatus', { category: 'rent', month: '2026-11' }, T).items, []);
});
test('safeToSpend is the same number the home screen shows', () => {
  assert.deepEqual(runQuery(db, 'safeToSpend', {}, T), safeToSpend(db, T));
});
test('upcomingBills', () => {
  const r = runQuery(db, 'upcomingBills', { days: 7 }, T);
  assert.deepEqual(r.bills.map((b) => [b.name, b.amountCents, b.dueDate]), [['Bus ticket home for break', 4500, '2026-12-17']]);
  assert.equal(r.totalCents, 4500);
  assert.equal(runQuery(db, 'upcomingBills', { days: 1 }, T).bills.length, 0);
});

// ---- what Claude may and may not ask for ---------------------------------------------------

test('rejects unknown functions and bad args', () => {
  assert.throws(() => runQuery(db, 'dropTables', {}, T), QueryError);
  assert.throws(() => runQuery(db, 'spendingByCategory', { category: 'eating-out', month: 'November' }, T), QueryError);
  assert.throws(() => runQuery(db, 'spendingByCategory', { category: 'not-a-category', month: '2026-11' }, T), QueryError);
});
test('rejects missing, extra and wrongly typed args', () => {
  assert.throws(() => runQuery(db, 'spendingByCategory', { category: 'eating-out' }, T), QueryError);
  assert.throws(() => runQuery(db, 'spendingByCategory', { category: 'eating-out', month: '2026-11', sql: 'DROP TABLE x' }, T), QueryError);
  assert.throws(() => runQuery(db, 'topStores', { month: '2026-11', limit: '2' }, T), QueryError);
  assert.throws(() => runQuery(db, 'topStores', { month: '2026-11', limit: 99 }, T), QueryError);
  assert.throws(() => runQuery(db, 'topStores', { month: '2026-11', limit: 0 }, T), QueryError);
  assert.throws(() => runQuery(db, 'upcomingBills', { days: 1.5 }, T), QueryError);
  assert.throws(() => runQuery(db, 'upcomingBills', null, T), QueryError);
});
test('"all" is only allowed where the function says so', () => {
  assert.throws(() => runQuery(db, 'spendingByCategory', { category: 'all', month: '2026-11' }, T), QueryError);
  assert.doesNotThrow(() => runQuery(db, 'compareMonths', { category: 'all', monthA: '2026-10', monthB: '2026-11' }, T));
});
test('future months and impossible months are rejected', () => {
  assert.throws(() => runQuery(db, 'spendingByMonth', { month: '2027-01' }, T), QueryError);
  assert.throws(() => runQuery(db, 'spendingByMonth', { month: '2026-13' }, T), QueryError);
  assert.doesNotThrow(() => runQuery(db, 'spendingByMonth', { month: '2026-12' }, T));
});
test('income categories are not spending categories', () => {
  assert.throws(() => runQuery(db, 'spendingByCategory', { category: 'paycheck', month: '2026-11' }, T), QueryError);
});

// ---- the sentences -------------------------------------------------------------------------

test('template', () => assert.equal(
  fillTemplate('spendingByCategory', runQuery(db, 'spendingByCategory', { category: 'eating-out', month: '2026-11' }, T)),
  'You spent $225.35 on eating out in November 2026.',
));
test('an empty month uses the empty template', () => {
  assert.equal(
    fillTemplate('spendingByCategory', runQuery(db, 'spendingByCategory', { category: 'rent', month: '2026-11' }, T)),
    "You didn't spend anything on rent in November 2026.",
  );
});
test('a category name that starts the sentence is capitalized', () => {
  const r = { category: 'eating-out', monthA: '2026-10', monthB: '2026-11', totalACents: 16398, totalBCents: 22535, differenceCents: 6137 };
  assert.equal(fillTemplate('compareMonths', r), 'Eating out: $163.98 in October 2026 and $225.35 in November 2026, a change of +$61.37.');
  assert.equal(fillTemplate('compareMonths', { ...r, totalBCents: 10000, differenceCents: -6398 }), 'Eating out: $163.98 in October 2026 and $100.00 in November 2026, a change of -$63.98.');
});
test('spendingByMonth names the top categories, even when there are fewer than three', () => {
  const top = [{ category: 'eating-out', totalCents: 5000 }, { category: 'groceries', totalCents: 4000 }, { category: 'gifts', totalCents: 3000 }];
  assert.equal(fillTemplate('spendingByMonth', { month: '2026-11', totalCents: 12000, top }), 'You spent $120.00 in November 2026. The most went to eating out, groceries and gifts.');
  assert.equal(fillTemplate('spendingByMonth', { month: '2026-11', totalCents: 9000, top: top.slice(0, 2) }), 'You spent $90.00 in November 2026. The most went to eating out and groceries.');
  assert.equal(fillTemplate('spendingByMonth', { month: '2026-11', totalCents: 0, top: [] }), 'No spending is logged for November 2026 yet.');
});
test('budgetStatus says left or over', () => {
  const item = { category: 'groceries', limitCents: 16000, spentCents: 12000 };
  assert.equal(fillTemplate('budgetStatus', { month: '2026-11', items: [item] }), 'Groceries: $120.00 of $160.00 used in November 2026, $40.00 left.');
  assert.equal(fillTemplate('budgetStatus', { month: '2026-11', items: [{ ...item, spentCents: 17000 }] }), 'Groceries: $170.00 of $160.00 used in November 2026, $10.00 over budget.');
  assert.equal(fillTemplate('budgetStatus', { month: '2026-11', items: [] }), "There's no budget set for any category.");
});
test('safe-to-spend sentences', () => {
  const base = { amountCents: 144522, horizonDate: '2026-12-18', noIncomeExpected: false };
  assert.equal(fillTemplate('safeToSpend', base), 'You can safely spend $1,445.22 until December 18, 2026.');
  assert.equal(
    fillTemplate('safeToSpend', { ...base, noIncomeExpected: true }),
    'You can safely spend $1,445.22 over the next 30 days. No money is expected, so this has to last.',
  );
});
test('negative safe-to-spend uses negativeTemplate', () => {
  const text = fillTemplate('safeToSpend', { amountCents: -3000, horizonDate: '2026-12-18', noIncomeExpected: false });
  assert.ok(text.startsWith('Bills due before'));
  assert.equal(text, 'Bills due before December 18, 2026 are $30.00 more than you have right now.');
});
test('upcoming bills, top stores and income sentences', () => {
  assert.equal(
    fillTemplate('upcomingBills', runQuery(db, 'upcomingBills', { days: 7 }, T)),
    'Due in the next 7 days: Bus ticket home for break ($45.00 on December 17), $45.00 in all.',
  );
  assert.equal(fillTemplate('upcomingBills', runQuery(db, 'upcomingBills', { days: 1 }, T)), 'Nothing is due in the next 1 day.');
  assert.equal(fillTemplate('upcomingBills', runQuery(db, 'upcomingBills', { days: 2 }, T)), 'Nothing is due in the next 2 days.');
  assert.match(fillTemplate('topStores', runQuery(db, 'topStores', { month: '2026-11', limit: 2 }, T)), /^Your top stores in November 2026: Greyline Bus \(\$184\.00\), Corner Market \(\$[\d,.]+\)\.$/);
  assert.match(fillTemplate('incomeByMonth', runQuery(db, 'incomeByMonth', { month: '2026-11' }, T)), /^\$771\.65 came in during November 2026: .+\.$/);
});
test('no template ever leaves a {placeholder} behind', () => {
  const calls = [
    ['spendingByCategory', { category: 'eating-out', month: '2026-11' }], ['spendingByCategory', { category: 'rent', month: '2026-11' }],
    ['spendingByMonth', { month: '2026-11' }], ['spendingByMonth', { month: '2026-12' }],
    ['compareMonths', { category: 'all', monthA: '2026-10', monthB: '2026-11' }], ['compareMonths', { category: 'rent', monthA: '2026-10', monthB: '2026-11' }],
    ['topStores', { month: '2026-11', limit: 3 }], ['budgetStatus', { category: 'all', month: '2026-11' }], ['budgetStatus', { category: 'rent', month: '2026-11' }],
    ['safeToSpend', {}], ['upcomingBills', { days: 30 }], ['incomeByMonth', { month: '2026-11' }], ['incomeByMonth', { month: '2025-01' }],
  ];
  for (const [name, args] of calls) assert.doesNotMatch(fillTemplate(name, runQuery(db, name, args, T)), /[{}]/, `${name} ${JSON.stringify(args)}`);
});
test('every function in the shared list has a query', () => {
  const { functions } = JSON.parse(readFileSync(new URL('../config/ask-functions.json', import.meta.url), 'utf8'));
  for (const f of functions) {
    const args = Object.fromEntries(Object.entries(f.params).map(([k, p]) => [k, p.type === 'integer' ? 3 : k === 'category' ? 'groceries' : '2026-11']));
    assert.doesNotThrow(() => runQuery(db, f.name, args, T), f.name);
  }
});
test('fillTemplate refuses a name it does not know', () => assert.throws(() => fillTemplate('dropTables', {}), QueryError));
