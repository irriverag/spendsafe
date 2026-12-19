import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp } from './support/app.mjs';

const count = (app, table) => app.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
const rowOf = (app, id) => app.db.prepare('SELECT * FROM transactions WHERE id = ?').get(id);
const state = async (app) => (await app.get('/api/state')).json;
// A recurring item on checking that starts after the demo horizon (2026-12-18), and one post that
// points at an existing demo transaction, so no pinned demo number can move.
const addRecurring = (app) => {
  app.db.prepare("INSERT INTO recurring (id, name, amount_cents, category_id, account_id, schedule, start_date) VALUES ('rec-rent', 'Rent', -65000, 'rent', 'checking', 'monthly', '2027-01-31')").run();
  app.db.prepare("INSERT INTO recurring_posts (recurring_id, due_date, transaction_id) VALUES ('rec-rent', '2027-01-31', 'demo-0028')").run();
  app.db.prepare("INSERT INTO recurring_posts (recurring_id, due_date, transaction_id) VALUES ('rec-rent', '2027-02-28', NULL)").run();
};
const REC_ROW = { id: 'rec-rent', name: 'Rent', amount_cents: -65000, category_id: 'rent', account_id: 'checking', schedule: 'monthly', start_date: '2027-01-31' };
const POST_ROWS = [
  { recurring_id: 'rec-rent', due_date: '2027-01-31', transaction_id: 'demo-0028' },
  { recurring_id: 'rec-rent', due_date: '2027-02-28', transaction_id: null },
];
const rows = (app, sql) => app.db.prepare(sql).all().map((r) => ({ ...r }));

describe('state', () => {
  let app;
  before(async () => { app = await startTestApp({ demo: true }); });
  after(() => app.close());

  test('GET /api/state returns everything the home page needs', async () => {
    const s = await state(app);
    assert.equal(s.setupDone, true);
    assert.equal(s.accounts.length, 5);
    assert.equal(s.safeToSpend.amountCents, 144522);
    assert.equal(s.safeToSpend.unbilledCardCents, 10631);
    assert.equal(s.balances.checking, 153938);
    assert.equal(s.budgets.length, 6);
    assert.equal(s.settings.privateMode, true);
    assert.equal(s.settings.keepAsideCents, 5000);
    assert.equal(s.ai, 'off');
    assert.equal(s.today, '2026-12-14');
    assert.equal(s.categories.spending.length, 17);
    assert.equal(s.categories.income.length, 4);
    assert.deepEqual(Object.keys(s.categories.spending[0]).sort(), ['group', 'id', 'name']);
    assert.deepEqual(Object.keys(s.accounts[0]).sort(), ['id', 'name', 'openingCents', 'openingDate', 'type', 'unit']);
  });

  test('budget spending is this month, spend only, counted on the day of purchase', async () => {
    const s = await state(app);
    const sql = app.db.prepare("SELECT -SUM(amount_cents) AS spent FROM transactions WHERE kind = 'spend' AND category_id = ? AND date LIKE '2026-12-%'");
    for (const b of s.budgets) {
      assert.equal(b.spentCents, sql.get(b.categoryId).spent ?? 0, b.categoryId);
      assert.equal(Number.isInteger(b.spentCents), true);
    }
  });
});

test('spending with no category counts toward the "other" budget, as in Ask your money', async () => {
  const app = await startTestApp({ demo: true });
  try {
    await app.post('/api/budgets', { categoryId: 'other', limit: '50' });
    await app.post('/api/transactions', { kind: 'spend', accountId: 'cash', amount: '10' });
    const other = (await state(app)).budgets.find((b) => b.categoryId === 'other');
    assert.equal(other.spentCents, 1000);
  } finally {
    await app.close();
  }
});

describe('transactions', () => {
  let app;
  before(async () => { app = await startTestApp({ demo: true }); });
  after(() => app.close());

  test('GET ?month lists only that month, newest first', async () => {
    const res = await app.get('/api/transactions?month=2026-11');
    assert.equal(res.status, 200);
    const expected = app.db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE date LIKE '2026-11-%'").get().n;
    assert.equal(res.json.length, expected);
    assert.ok(res.json.every((t) => t.date.startsWith('2026-11')));
    const dates = res.json.map((t) => t.date);
    assert.deepEqual(dates, [...dates].sort().reverse());
    assert.deepEqual(Object.keys(res.json[0]).sort(), ['accountId', 'amountCents', 'categoryId', 'date', 'id', 'kind', 'note', 'recurringId', 'store', 'transferAccountId']);
  });

  test('a bad month is a 400', async () => {
    assert.equal((await app.get('/api/transactions?month=November')).status, 400);
  });

  test('a typed spend is stored as negative exact cents', async () => {
    const res = await app.post('/api/transactions', { kind: 'spend', accountId: 'checking', amount: '12.5', store: '  Bean There Coffee ', categoryId: 'coffee-snacks', note: 'with Sam', date: '2026-12-13' });
    assert.equal(res.status, 201);
    const row = rowOf(app, res.json.id);
    assert.equal(row.amount_cents, -1250);
    assert.equal(row.store, 'Bean There Coffee');
    assert.equal(row.note, 'with Sam');
    assert.equal(row.category_id, 'coffee-snacks');
  });

  test('amountCents works too and the sign still comes from the kind', async () => {
    const spend = await app.post('/api/transactions', { kind: 'spend', accountId: 'checking', amountCents: 1250 });
    const income = await app.post('/api/transactions', { kind: 'income', accountId: 'checking', amountCents: 5000, categoryId: 'paycheck' });
    assert.equal(rowOf(app, spend.json.id).amount_cents, -1250);
    assert.equal(rowOf(app, income.json.id).amount_cents, 5000);
  });

  test('a purchase with no date gets today in local time', async () => {
    const res = await app.post('/api/transactions', { kind: 'spend', accountId: 'cash', amount: '3' });
    assert.equal(rowOf(app, res.json.id).date, '2026-12-14');
  });

  test('bad amounts are a clear 400 and save nothing', async () => {
    const before = count(app, 'transactions');
    for (const amount of ['12.345', 'abc', '-3', '0', '', '1e3']) {
      const res = await app.post('/api/transactions', { kind: 'spend', accountId: 'checking', amount });
      assert.equal(res.status, 400, amount);
      assert.equal(typeof res.json.error, 'string');
    }
    for (const body of [{ kind: 'spend', accountId: 'checking' }, { kind: 'spend', accountId: 'checking', amountCents: 12.5 }, { kind: 'spend', accountId: 'checking', amountCents: 0 }, { kind: 'spend', accountId: 'checking', amountCents: -5 }, { kind: 'spend', accountId: 'checking', amount: '5', amountCents: 500 }]) {
      assert.equal((await app.post('/api/transactions', body)).status, 400, JSON.stringify(body));
    }
    assert.equal(count(app, 'transactions'), before);
  });

  test('an unknown account, kind, date or category is a 400', async () => {
    const base = { kind: 'spend', accountId: 'checking', amount: '5' };
    for (const bad of [{ accountId: 'nope' }, { kind: 'gift' }, { date: '2026-02-30' }, { date: '12/14/2026' }, { categoryId: 'not-a-category' }, { categoryId: 'paycheck' }]) {
      assert.equal((await app.post('/api/transactions', { ...base, ...bad })).status, 400, JSON.stringify(bad));
    }
    assert.equal((await app.post('/api/transactions', { kind: 'income', accountId: 'checking', amount: '5', categoryId: 'groceries' })).status, 400);
  });

  test('a transfer needs a different second account, a positive amount and no category', async () => {
    const ok = await app.post('/api/transactions', { kind: 'transfer', accountId: 'checking', transferAccountId: 'savings', amount: '20' });
    assert.equal(ok.status, 201);
    assert.equal(rowOf(app, ok.json.id).amount_cents, 2000);
    const t = { kind: 'transfer', accountId: 'checking', amount: '20' };
    assert.equal((await app.post('/api/transactions', t)).status, 400);
    assert.equal((await app.post('/api/transactions', { ...t, transferAccountId: 'checking' })).status, 400);
    assert.equal((await app.post('/api/transactions', { ...t, transferAccountId: 'nope' })).status, 400);
    assert.equal((await app.post('/api/transactions', { ...t, transferAccountId: 'savings', categoryId: 'groceries' })).status, 400);
    assert.equal((await app.post('/api/transactions', { kind: 'spend', accountId: 'checking', transferAccountId: 'savings', amount: '5' })).status, 400);
  });

  // Swipes can no longer be chosen, but an account made before that still has to read correctly.
  test('an older swipes account still takes whole swipes, not dollars', async () => {
    app.db.prepare("INSERT INTO accounts (id, name, type, unit, opening_cents, opening_date) VALUES ('old-swipes', 'Swipes', 'meal_plan', 'swipes', 120, '2026-08-17')").run();
    const ok = await app.post('/api/transactions', { kind: 'spend', accountId: 'old-swipes', amount: '1' });
    assert.equal(rowOf(app, ok.json.id).amount_cents, -1);
    assert.equal((await app.post('/api/transactions', { kind: 'spend', accountId: 'old-swipes', amount: '1.5' })).status, 400);
  });

  test('PATCH edits a transaction and keeps the sign rules', async () => {
    const made = await app.post('/api/transactions', { kind: 'spend', accountId: 'checking', amount: '10', store: 'Shop' });
    const id = made.json.id;
    assert.equal((await app.patch(`/api/transactions/${id}`, { amount: '20' })).status, 200);
    assert.equal(rowOf(app, id).amount_cents, -2000);
    assert.equal((await app.patch(`/api/transactions/${id}`, { kind: 'income', categoryId: 'other-income' })).status, 200);
    assert.equal(rowOf(app, id).amount_cents, 2000);
    assert.equal((await app.patch(`/api/transactions/${id}`, { store: 'New name', note: 'hi' })).status, 200);
    assert.equal(rowOf(app, id).store, 'New name');
  });

  test('a bad PATCH changes nothing; unknown ids are 404', async () => {
    const made = await app.post('/api/transactions', { kind: 'spend', accountId: 'checking', amount: '10' });
    const id = made.json.id;
    assert.equal((await app.patch(`/api/transactions/${id}`, { amount: '1.234' })).status, 400);
    assert.equal(rowOf(app, id).amount_cents, -1000);
    assert.equal((await app.patch('/api/transactions/nope', { amount: '5' })).status, 404);
    assert.equal((await app.del('/api/transactions/nope')).status, 404);
  });

  test('DELETE removes a transaction', async () => {
    const made = await app.post('/api/transactions', { kind: 'spend', accountId: 'checking', amount: '10' });
    assert.equal((await app.del(`/api/transactions/${made.json.id}`)).status, 200);
    assert.equal(rowOf(app, made.json.id), undefined);
  });
});

describe('accounts', () => {
  let app;
  before(async () => { app = await startTestApp({ demo: true }); });
  after(() => app.close());

  test('a credit card opening amount is what is owed, so it is stored negative', async () => {
    const card = await app.post('/api/accounts', { name: 'Second card', type: 'credit_card', opening: '40' });
    const checking = await app.post('/api/accounts', { name: 'Credit union', type: 'checking', opening: '100.50' });
    assert.equal(app.db.prepare('SELECT opening_cents FROM accounts WHERE id = ?').get(card.json.id).opening_cents, -4000);
    assert.equal(app.db.prepare('SELECT opening_cents FROM accounts WHERE id = ?').get(checking.json.id).opening_cents, 10050);
    const s = await state(app);
    assert.equal(s.balances[checking.json.id], 10050);
  });

  test('accounts need a name and a real type', async () => {
    assert.equal((await app.post('/api/accounts', { name: '', type: 'checking' })).status, 400);
    assert.equal((await app.post('/api/accounts', { name: 'X', type: 'brokerage' })).status, 400);
    assert.equal((await app.post('/api/accounts', { name: 'X', type: 'checking', unit: 'swipes' })).status, 400);
  });

  test('a new meal plan is counted in dining dollars, never swipes', async () => {
    assert.equal((await app.post('/api/accounts', { name: 'Swipes', type: 'meal_plan', unit: 'swipes', opening: '120' })).status, 400);
    const empty = await startTestApp();
    try {
      assert.equal((await empty.post('/api/setup', { housing: 'dorm', mealPlan: 'swipes', hasCreditCard: false, income: [] })).status, 400);
      assert.equal((await state(empty)).setupDone, false);
    } finally {
      await empty.close();
    }
  });
});

describe('budgets, bills, income and statements', () => {
  let app;
  before(async () => { app = await startTestApp({ demo: true }); });
  after(() => app.close());

  test('a budget is saved per spending category and can be changed', async () => {
    assert.equal((await app.post('/api/budgets', { categoryId: 'groceries', limit: '175' })).status, 200);
    assert.equal((await state(app)).budgets.find((b) => b.categoryId === 'groceries').limitCents, 17500);
    assert.equal((await app.post('/api/budgets', { categoryId: 'clothing', limit: '40' })).status, 200);
    assert.equal((await state(app)).budgets.length, 7);
    assert.equal((await app.post('/api/budgets', { categoryId: 'paycheck', limit: '40' })).status, 400);
    assert.equal((await app.post('/api/budgets', { categoryId: 'nope', limit: '40' })).status, 400);
    assert.equal((await app.post('/api/budgets', { categoryId: 'gifts', limit: '0' })).status, 400);
  });

  test('marking a bill paid takes it out of safe to spend', async () => {
    assert.equal((await state(app)).safeToSpend.amountCents, 144522);
    assert.equal((await app.patch('/api/bills/bus-home', { paid: true })).status, 200);
    assert.equal((await state(app)).safeToSpend.amountCents, 149022);
    assert.equal((await app.patch('/api/bills/nope', { paid: true })).status, 404);
  });

  test('a new bill before next income lowers safe to spend', async () => {
    const before = (await state(app)).safeToSpend.amountCents;
    const res = await app.post('/api/bills', { name: 'Parking pass', amount: '30', dueDate: '2026-12-16' });
    assert.equal(res.status, 201);
    assert.equal((await state(app)).safeToSpend.amountCents, before - 3000);
    assert.equal((await app.post('/api/bills', { name: 'Bad', amount: '12.345', dueDate: '2026-12-16' })).status, 400);
    assert.equal((await app.post('/api/bills', { name: 'Bad', amount: '5', dueDate: 'soon' })).status, 400);
  });

  test('hand-entered money sooner than payday moves the horizon', async () => {
    const res = await app.post('/api/expected-income', { date: '2026-12-15', amount: '60', accountId: 'checking', note: 'Birthday money' });
    assert.equal(res.status, 201);
    assert.equal((await state(app)).safeToSpend.horizonDate, '2026-12-15');
  });

  test('an income source needs a schedule and a last payday', async () => {
    const ok = await app.post('/api/income-sources', { name: 'Tutoring', categoryId: 'paycheck', accountId: 'checking', schedule: 'weekly', lastPaid: '2026-12-12', typical: '45' });
    assert.equal(ok.status, 201);
    assert.equal((await state(app)).safeToSpend.horizonDate, '2026-12-15'); // the hand-entered money is still sooner
    assert.equal((await app.post('/api/income-sources', { name: 'X', schedule: 'daily', lastPaid: '2026-12-12' })).status, 400);
    assert.equal((await app.post('/api/income-sources', { name: 'X', schedule: 'weekly' })).status, 400);
  });

  test('a card statement becomes a bill and shrinks the unbilled line', async () => {
    const before = await state(app);
    const res = await app.post('/api/card-statements', { accountId: 'card', closeDate: '2026-12-12', balance: '300', dueDate: '2026-12-14' });
    assert.equal(res.status, 201);
    const after = await state(app);
    assert.equal(after.safeToSpend.unbilledCardCents, 32040 - 30000);
    assert.equal(after.safeToSpend.billsCents, before.safeToSpend.billsCents + 30000);
    assert.equal((await app.post('/api/card-statements', { accountId: 'checking', closeDate: '2026-12-01', balance: '5', dueDate: '2026-12-20' })).status, 400);
  });

  // A statement closes before it reaches the student, so filling in today would ignore any card
  // payment made since it closed and count that money twice.
  test('a card statement needs its closing date, because the app cannot guess it', async () => {
    const before = (await state(app)).cardStatements.length;
    const res = await app.post('/api/card-statements', { accountId: 'card', balance: '20', dueDate: '2026-12-30' });
    assert.equal(res.status, 400);
    assert.match(res.text, /closing date/i);
    assert.equal((await state(app)).cardStatements.length, before);
  });
});

describe('settings', () => {
  let app;
  before(async () => { app = await startTestApp({ demo: true }); });
  after(() => app.close());

  test('Private mode is on by default, even with nothing saved', async () => {
    const empty = await startTestApp();
    try {
      assert.equal((await empty.get('/api/settings')).json.privateMode, true);
    } finally {
      await empty.close();
    }
  });

  test('turning Private mode off needs the student to confirm', async () => {
    assert.equal((await app.patch('/api/settings', { privateMode: false })).status, 400);
    assert.equal((await app.get('/api/settings')).json.privateMode, true);
    assert.equal((await app.patch('/api/settings', { privateMode: false, confirmed: true })).status, 200);
    assert.equal((await app.get('/api/settings')).json.privateMode, false);
    assert.equal((await app.patch('/api/settings', { privateMode: true })).status, 200);
    assert.equal((await app.get('/api/settings')).json.privateMode, true);
  });

  test('keep-aside is typed money and changes safe to spend', async () => {
    assert.equal((await app.patch('/api/settings', { keepAside: '75' })).status, 200);
    const s = await state(app);
    assert.equal(s.settings.keepAsideCents, 7500);
    assert.equal(s.safeToSpend.amountCents, 154022 - 4500 - 7500);
    assert.equal((await app.patch('/api/settings', { keepAside: '-5' })).status, 400);
  });

  test('unknown settings are refused', async () => {
    assert.equal((await app.patch('/api/settings', { setupDone: false })).status, 400);
    assert.equal((await app.patch('/api/settings', { anything: 1 })).status, 400);
  });
});

describe('setup, demo, delete and backup', () => {
  test('setup builds starter accounts, budgets and income, once', async () => {
    const app = await startTestApp();
    try {
      assert.equal((await state(app)).setupDone, false);
      const body = {
        studentName: 'Sam', housing: 'dorm', mealPlan: 'dollars', mealPlanBalance: '120.50', hasCreditCard: true, keepAside: '50', checking: '420', cash: '20',
        income: [{ source: 'paycheck', schedule: 'biweekly', lastPaid: '2026-12-04', amount: '280' }, { source: 'family', schedule: 'none' }],
      };
      const res = await app.post('/api/setup', body);
      assert.equal(res.status, 200);
      const s = await state(app);
      assert.equal(s.setupDone, true);
      assert.deepEqual(s.accounts.map((a) => a.type).sort(), ['cash', 'checking', 'credit_card', 'meal_plan', 'savings']);
      const meals = s.accounts.find((a) => a.type === 'meal_plan');
      assert.deepEqual([meals.unit, s.balances[meals.id]], ['usd', 12050]);
      assert.equal(s.balances[s.accounts.find((a) => a.type === 'checking').id], 42000);
      assert.equal(s.settings.keepAsideCents, 5000);
      assert.equal(count(app, 'income_sources'), 1);
      assert.ok(s.budgets.length > 0);
      assert.equal(s.safeToSpend.horizonDate, '2026-12-18');
      assert.equal((await app.post('/api/setup', body)).status, 409);
    } finally {
      await app.close();
    }
  });

  test('setup starts the card at what is already owed', async () => {
    const setup = { housing: 'apartment', hasCreditCard: true, checking: '420', income: [] };
    for (const [owed, cents] of [[{ cardOwed: '312.45' }, 31245], [{}, 0]]) {
      const app = await startTestApp();
      try {
        assert.equal((await app.post('/api/setup', { ...setup, cardOwed: '-5' })).status, 400);
        assert.equal((await app.post('/api/setup', { ...setup, ...owed })).status, 200);
        const s = await state(app);
        assert.equal(s.accounts.find((a) => a.type === 'credit_card').openingCents, 0 - cents);
        assert.equal(s.safeToSpend.unbilledCardCents, cents);
        assert.equal(s.safeToSpend.amountCents, 42000);
      } finally {
        await app.close();
      }
    }
  });

  test('an apartment with no card and no set schedule', async () => {
    const app = await startTestApp();
    try {
      const res = await app.post('/api/setup', { housing: 'apartment', hasCreditCard: false, income: [{ source: 'aid-refund', schedule: 'none' }] });
      assert.equal(res.status, 200);
      const s = await state(app);
      assert.deepEqual(s.accounts.map((a) => a.type).sort(), ['cash', 'checking', 'savings']);
      assert.equal(s.safeToSpend.noIncomeExpected, true);
      assert.equal(s.settings.keepAsideCents, 0);
    } finally {
      await app.close();
    }
  });

  test('setup refuses a schedule with no last payday', async () => {
    const app = await startTestApp();
    try {
      const res = await app.post('/api/setup', { housing: 'dorm', hasCreditCard: false, income: [{ source: 'paycheck', schedule: 'weekly' }] });
      assert.equal(res.status, 400);
      assert.equal(count(app, 'accounts'), 0);
    } finally {
      await app.close();
    }
  });

  test('loading the demo over real data needs confirmation; into an empty database it does not', async () => {
    const app = await startTestApp();
    try {
      assert.equal((await app.post('/api/demo/load', {})).status, 200);
      assert.equal(count(app, 'transactions'), 184);
      assert.equal((await app.post('/api/demo/load', {})).status, 409);
      assert.equal(count(app, 'transactions'), 184);
      assert.equal((await app.post('/api/demo/load', { confirm: true })).status, 200);
      assert.equal(count(app, 'transactions'), 184);
    } finally {
      await app.close();
    }
  });

  test('delete all my data needs confirmation, then leaves nothing behind', async () => {
    const app = await startTestApp({ demo: true });
    try {
      app.db.prepare("INSERT INTO category_rules (store_key, category_id) VALUES ('shop', 'other')").run();
      addRecurring(app);
      assert.equal((await app.post('/api/data/delete-all', {})).status, 400);
      assert.equal(count(app, 'transactions'), 184);
      assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM recurring WHERE id = 'rec-rent'").get().n, 1);
      assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM recurring_posts WHERE recurring_id = 'rec-rent'").get().n, 2);
      assert.equal((await app.post('/api/data/delete-all', { confirm: true })).status, 200);
      for (const table of ['transactions', 'accounts', 'settings', 'category_rules', 'ai_log', 'budgets', 'recurring', 'recurring_posts']) assert.equal(count(app, table), 0, table);
      assert.equal((await state(app)).setupDone, false);
    } finally {
      await app.close();
    }
  });

  test('backup then restore brings every table back', async () => {
    const app = await startTestApp({ demo: true });
    try {
      app.db.prepare("INSERT INTO category_rules (store_key, category_id) VALUES ('shop', 'other')").run();
      addRecurring(app);
      const backup = await app.get('/api/backup');
      assert.equal(backup.status, 200);
      assert.match(backup.headers.get('content-disposition'), /attachment; filename="spendsafe-backup-\d{4}-\d{2}-\d{2}\.json"/);
      assert.equal(backup.json.version, 2);
      assert.equal(backup.json.tables.transactions.length, 184);
      assert.deepEqual(backup.json.tables.recurring.filter((r) => r.id === 'rec-rent'), [REC_ROW]);
      assert.deepEqual(backup.json.tables.recurring_posts.filter((r) => r.recurring_id === 'rec-rent'), POST_ROWS);
      await app.post('/api/data/delete-all', { confirm: true });
      assert.equal(count(app, 'transactions'), 0);
      const restored = await app.post('/api/restore', backup.json);
      assert.equal(restored.status, 200);
      assert.equal(count(app, 'transactions'), 184);
      assert.equal(count(app, 'category_rules'), 1);
      assert.deepEqual(rows(app, "SELECT * FROM recurring WHERE id = 'rec-rent'"), [REC_ROW]);
      assert.deepEqual(rows(app, "SELECT * FROM recurring_posts WHERE recurring_id = 'rec-rent' ORDER BY due_date"), POST_ROWS);
      assert.equal((await state(app)).safeToSpend.amountCents, 144522);
    } finally {
      await app.close();
    }
  });

  test('a restore that is not a Spendsafe backup, or has a bad row, changes nothing', async () => {
    const app = await startTestApp({ demo: true });
    try {
      const backup = (await app.get('/api/backup')).json;
      assert.equal((await app.post('/api/restore', {})).status, 400);
      assert.equal((await app.post('/api/restore', { app: 'other', version: 1, tables: {} })).status, 400);
      const floaty = structuredClone(backup);
      floaty.tables.transactions[0].amount_cents = 12.5;
      assert.equal((await app.post('/api/restore', floaty)).status, 400);
      const alien = structuredClone(backup);
      alien.tables.accounts[0].password = 'x';
      assert.equal((await app.post('/api/restore', alien)).status, 400);
      const orphan = structuredClone(backup);
      orphan.tables.transactions[0].account_id = 'nope';
      assert.equal((await app.post('/api/restore', orphan)).status, 400);
      assert.equal(count(app, 'transactions'), 184);
      assert.equal(count(app, 'accounts'), 5);
    } finally {
      await app.close();
    }
  });

  test('a version-1 backup from before the upgrade restores, with no recurring items', async () => {
    const app = await startTestApp({ demo: true });
    try {
      addRecurring(app);
      const v1 = structuredClone((await app.get('/api/backup')).json);
      delete v1.tables.recurring;
      delete v1.tables.recurring_posts;
      v1.version = 1;
      const restored = await app.post('/api/restore', v1);
      assert.equal(restored.status, 200);
      assert.equal(count(app, 'transactions'), 184);
      assert.equal(count(app, 'accounts'), 5);
      assert.equal(count(app, 'recurring'), 0);
      assert.equal(count(app, 'recurring_posts'), 0);
      const s = await state(app);
      assert.equal(s.safeToSpend.amountCents, 144522);
      assert.equal(s.safeToSpend.unbilledCardCents, 10631);
      assert.equal(s.balances.checking, 153938);
      assert.equal(s.balances.cash, 84);
    } finally {
      await app.close();
    }
  });

  test('a version-1 backup that still has recurring tables restores them', async () => {
    const app = await startTestApp({ demo: true });
    try {
      addRecurring(app);
      const v1 = structuredClone((await app.get('/api/backup')).json);
      v1.version = 1;
      assert.equal((await app.post('/api/restore', v1)).status, 200);
      assert.deepEqual(rows(app, "SELECT * FROM recurring WHERE id = 'rec-rent'"), [REC_ROW]);
      assert.deepEqual(rows(app, "SELECT * FROM recurring_posts WHERE recurring_id = 'rec-rent' ORDER BY due_date"), POST_ROWS);
    } finally {
      await app.close();
    }
  });

  test('a backup with an impossible recurring start date gets 400 and changes nothing', async () => {
    const app = await startTestApp({ demo: true });
    try {
      const recurringBefore = rows(app, 'SELECT * FROM recurring ORDER BY id');
      const postsBefore = rows(app, 'SELECT * FROM recurring_posts ORDER BY recurring_id, due_date');
      assert.equal(recurringBefore.length, 2);
      const backup = (await app.get('/api/backup')).json;
      assert.equal(backup.version, 2);
      const badDate = structuredClone(backup);
      badDate.tables.recurring[0].start_date = '2026-02-30';
      assert.equal((await app.post('/api/restore', badDate)).status, 400);
      assert.equal(count(app, 'transactions'), 184);
      assert.deepEqual(rows(app, 'SELECT * FROM recurring ORDER BY id'), recurringBefore);
      assert.deepEqual(rows(app, 'SELECT * FROM recurring_posts ORDER BY recurring_id, due_date'), postsBefore);
      const s = await app.get('/api/state');
      assert.equal(s.status, 200);
      assert.equal(s.json.safeToSpend.amountCents, 144522);
    } finally {
      await app.close();
    }
  });

  test('a backup with a bad date in any date column gets 400 and changes nothing', async () => {
    const app = await startTestApp({ demo: true });
    try {
      const backup = (await app.get('/api/backup')).json;
      const snapshot = () => Object.fromEntries(['accounts', 'transactions', 'income_sources', 'expected_income', 'bills', 'card_statements', 'recurring', 'recurring_posts']
        .map((t) => [t, rows(app, `SELECT * FROM ${t} ORDER BY 1, 2`)]));
      const before = snapshot();
      assert.deepEqual(before.expected_income.map((r) => r.date), ['2027-01-12']);
      assert.ok(before.card_statements.length > 0);
      assert.ok(before.income_sources.length > 0);

      const broken = (table, column, value, index = 0) => {
        const copy = structuredClone(backup);
        copy.tables[table][index][column] = value;
        return copy;
      };
      const cases = [
        ['expected_income', 'date', '2026-12-16 '],
        ['transactions', 'date', '2026-02-30'],
        ['accounts', 'opening_date', '2026-8-17'],
        ['income_sources', 'last_paid', 'yesterday'],
        ['bills', 'due_date', '2026-12-17T00:00'],
        ['card_statements', 'close_date', ''],
        ['card_statements', 'due_date', 20261217],
        ['recurring', 'start_date', ' 2027-01-02'],
      ];
      const results = [];
      for (const [table, column, value] of cases) {
        const res = await app.post('/api/restore', broken(table, column, value));
        results.push(`${table}.${column}: ${res.status} ${res.json?.error}`);
      }
      assert.deepEqual(results, cases.map(([table, column]) => `${table}.${column}: 400 That file is not a Spendsafe backup, so nothing was changed.`));
      // recurring_posts.due_date: the demo has no posts yet, so add one with a bad date
      const withPost = structuredClone(backup);
      withPost.tables.recurring_posts = [{ recurring_id: 'gym', due_date: '2027-02-31', transaction_id: null }];
      assert.equal((await app.post('/api/restore', withPost)).status, 400);
      // a row that is not an object is still a plain 400, not a crash
      const nullRow = structuredClone(backup);
      nullRow.tables.bills = [null];
      assert.equal((await app.post('/api/restore', nullRow)).status, 400);

      assert.deepEqual(snapshot(), before);
      const s = await app.get('/api/state');
      assert.equal(s.status, 200);
      assert.equal(s.json.safeToSpend.amountCents, 144522);
      // the untouched backup still restores
      assert.equal((await app.post('/api/restore', backup)).status, 200);
      assert.deepEqual(snapshot(), before);
    } finally {
      await app.close();
    }
  });

  test('a backup missing a table, or of an unknown version, gets 400 and changes nothing', async () => {
    const app = await startTestApp({ demo: true });
    try {
      addRecurring(app);
      const backup = (await app.get('/api/backup')).json;

      const noRecurring = structuredClone(backup);
      delete noRecurring.tables.recurring;
      assert.equal((await app.post('/api/restore', noRecurring)).status, 400);

      const noPosts = structuredClone(backup);
      delete noPosts.tables.recurring_posts;
      assert.equal((await app.post('/api/restore', noPosts)).status, 400);

      const v1NoBills = structuredClone(backup);
      v1NoBills.version = 1;
      delete v1NoBills.tables.recurring;
      delete v1NoBills.tables.recurring_posts;
      delete v1NoBills.tables.bills;
      assert.equal((await app.post('/api/restore', v1NoBills)).status, 400);

      const v3 = structuredClone(backup);
      v3.version = 3;
      assert.equal((await app.post('/api/restore', v3)).status, 400);

      const v1BadRecurring = structuredClone(backup);
      v1BadRecurring.version = 1;
      v1BadRecurring.tables.recurring = 'nope';
      assert.equal((await app.post('/api/restore', v1BadRecurring)).status, 400);

      assert.equal(count(app, 'transactions'), 184);
      assert.equal(count(app, 'accounts'), 5);
      assert.deepEqual(rows(app, "SELECT * FROM recurring WHERE id = 'rec-rent'"), [REC_ROW]);
      assert.deepEqual(rows(app, "SELECT * FROM recurring_posts WHERE recurring_id = 'rec-rent' ORDER BY due_date"), POST_ROWS);
    } finally {
      await app.close();
    }
  });
});

describe('recurring items', () => {
  const body = (extra = {}) => ({ name: 'Gym', amount: '20', accountId: 'checking', categoryId: 'subscriptions', schedule: 'monthly', startDate: '2026-12-16', ...extra });
  const counts = (app) => ({
    recurring: app.db.prepare('SELECT COUNT(*) AS n FROM recurring').get().n,
    transactions: app.db.prepare('SELECT COUNT(*) AS n FROM transactions').get().n,
    bills: app.db.prepare('SELECT COUNT(*) AS n FROM bills').get().n,
  });
  const safe = async (app) => (await app.get('/api/state')).json.safeToSpend.amountCents;

  test('a POST from checking is listed with its next due date', async () => {
    const app = await startTestApp({ demo: true });
    try {
      const res = await app.post('/api/recurring', body());
      assert.equal(res.status, 201);
      assert.equal(res.json.amountCents, -2000);
      assert.equal(res.json.nextDueDate, '2026-12-16');
      const list = (await app.get('/api/recurring')).json.filter((i) => i.name === 'Gym');
      assert.equal(list.length, 1);
      assert.equal(list[0].nextDueDate, '2026-12-16');
    } finally { await app.close(); }
  });

  test('safe to spend drops by the amount when it starts before next income, not after', async () => {
    const app = await startTestApp({ demo: true });
    try {
      const before = await safe(app);
      assert.equal((await app.post('/api/recurring', body({ startDate: '2026-12-18' }))).status, 201);
      assert.equal(await safe(app), before);
      assert.equal((await app.post('/api/recurring', body({ startDate: '2026-12-16' }))).status, 201);
      assert.equal(await safe(app), before - 2000);
    } finally { await app.close(); }
  });

  test('an item starting today posts at once and the transaction links back', async () => {
    const app = await startTestApp({ demo: true });
    try {
      const res = await app.post('/api/recurring', body({ startDate: '2026-12-14' }));
      assert.equal(res.status, 201);
      assert.equal(res.json.nextDueDate, '2027-01-14');
      const tx = (await app.get('/api/transactions?month=2026-12')).json.find((t) => t.recurringId === res.json.id);
      assert.ok(tx);
      assert.equal(tx.amountCents, -2000);
      assert.equal(tx.date, '2026-12-14');
      const plain = (await app.get('/api/transactions')).json.filter((t) => t.recurringId === null);
      assert.ok(plain.length > 0);
    } finally { await app.close(); }
  });

  test('every 400 saves nothing', async () => {
    const app = await startTestApp({ demo: true });
    app.db.prepare("INSERT INTO accounts (id, name, type, unit, opening_cents, opening_date) VALUES ('meals', 'Meal plan', 'meal_plan', 'usd', 0, '2026-09-01')").run();
    try {
      const start = counts(app);
      const cases = [
        [body({ accountId: 'savings' }), 'Repeating bills can come from checking, cash or a credit card.'],
        [body({ accountId: 'meals' }), 'Repeating bills can come from checking, cash or a credit card.'],
        [body({ startDate: '2026-12-13' }), 'Pick today or a later date. Spendsafe adds it from then on.'],
        [body({ startDate: '2026-02-30' }), null],
        [body({ startDate: '3000-01-01' }), 'Pick a date before the year 3000.'],
        [body({ amount: '0' }), null],
        [body({ amount: '12.345' }), null],
        [body({ amountCents: 12.5, amount: undefined }), null],
        [body({ nope: 1 }), null],
        [body({ replacesBillId: 'no-such-bill' }), 'That bill was not found or is already paid.'],
      ];
      for (const [payload, message] of cases) {
        const res = await app.post('/api/recurring', payload);
        assert.equal(res.status, 400, JSON.stringify(payload));
        if (message) assert.equal(res.json.error, message);
        assert.deepEqual(counts(app), start);
      }
    } finally { await app.close(); }
  });

  test('a paid bill can not be replaced', async () => {
    const app = await startTestApp({ demo: true });
    try {
      app.db.prepare("UPDATE bills SET paid = 1 WHERE id = 'phone-jan'").run();
      const start = counts(app);
      const res = await app.post('/api/recurring', body({ replacesBillId: 'phone-jan' }));
      assert.equal(res.status, 400);
      assert.equal(res.json.error, 'That bill was not found or is already paid.');
      assert.deepEqual(counts(app), start);
    } finally { await app.close(); }
  });

  test('replacesBillId deletes the demo Phone bill', async () => {
    const app = await startTestApp({ demo: true });
    try {
      const res = await app.post('/api/recurring', body({ name: 'Phone bill', amount: '35', startDate: '2027-01-10', replacesBillId: 'phone-jan' }));
      assert.equal(res.status, 201);
      assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM bills WHERE id = 'phone-jan'").get().n, 0);
    } finally { await app.close(); }
  });

  test('a bill due before the repeating bill starts can not be replaced, and safe to spend does not move', async () => {
    const app = await startTestApp({ demo: true });
    try {
      assert.equal(await safe(app), 144522);
      const start = counts(app);
      const res = await app.post('/api/recurring', {
        name: 'Bus ticket home for break', amount: '45', accountId: 'checking', schedule: 'monthly', startDate: '2026-12-20', replacesBillId: 'bus-home',
      });
      assert.equal(res.status, 400);
      assert.equal(res.json.error, "That bill is due before this repeating bill would first be added, so it can't be replaced. Pick an earlier start date, or keep both.");
      assert.deepEqual(counts(app), start);
      assert.deepEqual({ ...app.db.prepare("SELECT id, amount_cents, due_date, paid FROM bills WHERE id = 'bus-home'").get() },
        { id: 'bus-home', amount_cents: 4500, due_date: '2026-12-17', paid: 0 });
      assert.equal(await safe(app), 144522);
    } finally { await app.close(); }
  });

  test('twice a month from 12-16 first falls due on Jan 1, so it can not replace the 12-17 bus ticket', async () => {
    const app = await startTestApp({ demo: true });
    try {
      const start = counts(app);
      const res = await app.post('/api/recurring', {
        name: 'Bus ticket home for break', amount: '45', accountId: 'checking', schedule: 'semimonthly', startDate: '2026-12-16', replacesBillId: 'bus-home',
      });
      assert.equal(res.status, 400);
      assert.equal(res.json.error, "That bill is due before this repeating bill would first be added, so it can't be replaced. Pick an earlier start date, or keep both.");
      assert.deepEqual(counts(app), start);
      assert.equal(await safe(app), 144522);
      // from 12-15 it first falls due on 12-15, before payday: allowed, and the $45 still counts
      const ok = await app.post('/api/recurring', {
        name: 'Bus ticket home for break', amount: '45', accountId: 'checking', schedule: 'semimonthly', startDate: '2026-12-15', replacesBillId: 'bus-home',
      });
      assert.equal(ok.status, 201);
      assert.equal(ok.json.nextDueDate, '2026-12-15');
      assert.equal(await safe(app), 144522);
    } finally { await app.close(); }
  });

  test('a bill can be replaced by a repeating bill starting on its due date', async () => {
    const app = await startTestApp({ demo: true });
    try {
      const res = await app.post('/api/recurring', body({ name: 'Phone bill', amount: '35', categoryId: 'phone', startDate: '2027-01-10', replacesBillId: 'phone-jan' }));
      assert.equal(res.status, 201);
      assert.equal(res.json.nextDueDate, '2027-01-10');
      assert.equal(res.json.amountCents, -3500);
      assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM bills WHERE id = 'phone-jan'").get().n, 0);
      assert.equal(await safe(app), 144522);
    } finally { await app.close(); }
  });

  test('a repeating bill on the card is not counted in safe to spend; the same on checking is', async () => {
    const app = await startTestApp({ demo: true });
    try {
      const card = await app.post('/api/recurring', body({ name: 'Card gym', accountId: 'card', startDate: '2026-12-16' }));
      assert.equal(card.status, 201);
      assert.equal(card.json.accountId, 'card');
      let s = (await app.get('/api/state')).json.safeToSpend;
      assert.deepEqual(s.bills.filter((b) => b.name === 'Card gym'), []);
      assert.equal(s.amountCents, 144522);

      assert.equal((await app.post('/api/recurring', body({ name: 'Checking gym', startDate: '2026-12-16' }))).status, 201);
      s = (await app.get('/api/state')).json.safeToSpend;
      assert.deepEqual(s.bills.filter((b) => b.name === 'Checking gym'), [{ name: 'Checking gym', amountCents: 2000, dueDate: '2026-12-16' }]);
      assert.equal(s.amountCents, 142522);
    } finally { await app.close(); }
  });

  test('an empty category is refused on POST and PATCH, like an unknown one, and nothing changes', async () => {
    const app = await startTestApp({ demo: true });
    try {
      const start = counts(app);
      const res = await app.post('/api/recurring', body({ categoryId: '' }));
      assert.equal(res.status, 400);
      assert.equal(res.json.error, 'Unknown category.');
      assert.deepEqual(counts(app), start);

      const { json: item } = await app.post('/api/recurring', body({ startDate: '2026-12-20' }));
      const rowBefore = { ...app.db.prepare('SELECT * FROM recurring WHERE id = ?').get(item.id) };
      assert.equal(rowBefore.category_id, 'subscriptions');
      for (const categoryId of ['', 'no-such-category']) {
        const patched = await app.patch(`/api/recurring/${item.id}`, { categoryId, amount: '99' });
        assert.equal(patched.status, 400, JSON.stringify(categoryId));
        assert.equal(patched.json.error, 'Unknown category.');
        assert.deepEqual({ ...app.db.prepare('SELECT * FROM recurring WHERE id = ?').get(item.id) }, rowBefore);
      }
      // null still clears the category
      const cleared = await app.patch(`/api/recurring/${item.id}`, { categoryId: null });
      assert.equal(cleared.status, 200);
      assert.equal(cleared.json.categoryId, null);
    } finally { await app.close(); }
  });

  test('when posting fails after a POST, the item is still saved and the reply is 201', async (t) => {
    const app = await startTestApp({ demo: true });
    try {
      const errors = t.mock.method(console, 'error', () => {});
      app.db.exec("CREATE TRIGGER no_tx BEFORE INSERT ON transactions BEGIN SELECT RAISE(ABORT, 'boom'); END");
      const res = await app.post('/api/recurring', body({ startDate: '2026-12-14' }));
      assert.equal(res.status, 201);
      assert.equal(res.json.name, 'Gym');
      assert.equal(res.json.amountCents, -2000);
      assert.equal(res.json.nextDueDate, '2026-12-14');
      assert.equal(errors.mock.callCount(), 1);
      assert.equal(errors.mock.calls[0].arguments[0], "Could not add today's repeating bills: boom");
      assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM recurring_posts WHERE recurring_id = ?').get(res.json.id).n, 0);
      assert.equal(count(app, 'transactions'), 184);
    } finally { await app.close(); }
  });

  test('PATCH changes the amount, 404 for an unknown id; DELETE then 404', async () => {
    const app = await startTestApp({ demo: true });
    try {
      const { json: item } = await app.post('/api/recurring', body({ startDate: '2026-12-20' }));
      const patched = await app.patch(`/api/recurring/${item.id}`, { amount: '25' });
      assert.equal(patched.status, 200);
      assert.equal(patched.json.amountCents, -2500);
      assert.equal((await app.patch(`/api/recurring/${item.id}`, { accountId: 'savings' })).status, 400);
      assert.equal((await app.patch(`/api/recurring/${item.id}`, { schedule: 'weekly' })).status, 400);
      assert.equal((await app.patch('/api/recurring/nope', { amount: '25' })).status, 404);
      assert.equal((await app.del(`/api/recurring/${item.id}`)).status, 200);
      assert.equal((await app.del(`/api/recurring/${item.id}`)).status, 404);
    } finally { await app.close(); }
  });

  test('GET routes never post', async () => {
    const app = await startTestApp({ demo: true });
    try {
      app.db.prepare("INSERT INTO recurring (id, name, amount_cents, category_id, account_id, schedule, start_date) VALUES ('late', 'Late', -500, NULL, 'checking', 'weekly', '2026-12-01')").run();
      const start = counts(app);
      await app.get('/api/state'); await app.get('/api/recurring'); await app.get('/api/transactions');
      assert.deepEqual(counts(app), start);
    } finally { await app.close(); }
  });
});
