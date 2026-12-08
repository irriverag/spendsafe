// A meal plan counted in swipes stores whole swipes in amount_cents. Swipes are not money, so
// they must stay out of every dollar total: Ask your money, budgets and the monthly totals.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.mjs';
import { loadDemo, readDemoFile } from '../src/demo.mjs';
import { monthTotals, runQuery } from '../src/queries.mjs';
import { startTestApp, DEMO_TODAY } from './support/app.mjs';

const T = DEMO_TODAY;

function addSwipes(db) {
  db.prepare("INSERT INTO accounts (id, name, type, unit, opening_cents, opening_date) VALUES ('swipes', 'Swipes', 'meal_plan', 'swipes', 120, '2026-08-17')").run();
  const add = db.prepare("INSERT INTO transactions (id, account_id, date, amount_cents, store, category_id, note, kind) VALUES (?, 'swipes', ?, -1, 'Dining Hall', ?, '', 'spend')");
  add.run('sw1', '2026-11-03', 'eating-out');
  add.run('sw2', '2026-11-04', 'eating-out');
  add.run('sw3', '2026-11-05', null);
}

function numbers(db) {
  return {
    category: runQuery(db, 'spendingByCategory', { category: 'eating-out', month: '2026-11' }, T).totalCents,
    other: runQuery(db, 'spendingByCategory', { category: 'other', month: '2026-11' }, T).totalCents,
    month: runQuery(db, 'spendingByMonth', { month: '2026-11' }, T),
    compare: runQuery(db, 'compareMonths', { category: 'all', monthA: '2026-10', monthB: '2026-11' }, T),
    stores: runQuery(db, 'topStores', { month: '2026-11', limit: 5 }, T).stores,
    budgets: runQuery(db, 'budgetStatus', { category: 'all', month: '2026-11' }, T).items,
    totals: monthTotals(db, T),
  };
}

test('swipes are left out of every money total in Ask your money', () => {
  const plain = openDb();
  loadDemo(plain, readDemoFile());
  const withSwipes = openDb();
  loadDemo(withSwipes, readDemoFile());
  addSwipes(withSwipes);
  assert.deepEqual(numbers(withSwipes), numbers(plain));
});

test('swipes are left out of the budget bars on the home page', async () => {
  const app = await startTestApp({ demo: true });
  try {
    const before = (await app.get('/api/state')).json.budgets;
    // The bars are for the current month, so log the swipes in December.
    addSwipes(app.db);
    app.db.prepare("UPDATE transactions SET date = '2026-12-10' WHERE account_id = 'swipes'").run();
    const after = (await app.get('/api/state')).json.budgets;
    assert.deepEqual(after, before);
  } finally {
    await app.close();
  }
});
