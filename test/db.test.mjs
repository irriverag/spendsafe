import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, inTransaction, MIGRATIONS } from '../src/db.mjs';
import { balances } from '../src/money.mjs';

const TABLES = [
  'accounts', 'ai_log', 'bills', 'budgets', 'card_statements',
  'category_rules', 'expected_income', 'income_sources', 'recurring', 'recurring_posts', 'settings', 'transactions',
];

function addAccount(db, id = 'checking') {
  db.prepare("INSERT INTO accounts (id, name, type, opening_cents, opening_date) VALUES (?, 'Checking', 'checking', 0, '2026-08-17')").run(id);
}

test('openDb creates every table', () => {
  const db = openDb();
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
  assert.deepEqual(names, TABLES);
});

test('amount_cents rejects a float', () => {
  const db = openDb();
  addAccount(db);
  const insert = db.prepare("INSERT INTO transactions (id, account_id, date, amount_cents, store, note, kind) VALUES (?, 'checking', '2026-12-14', ?, 'Shop', '', 'spend')");
  assert.throws(() => insert.run('t1', 12.5));
  insert.run('t2', -1250);
  assert.equal(db.prepare('SELECT amount_cents FROM transactions WHERE id = ?').get('t2').amount_cents, -1250);
});

test('foreign keys are on', () => {
  const db = openDb();
  assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
  assert.throws(() => db.prepare("INSERT INTO transactions (id, account_id, date, amount_cents, store, note, kind) VALUES ('t1', 'nope', '2026-12-14', -100, 'Shop', '', 'spend')").run());
});

test('account type and transaction kind are checked', () => {
  const db = openDb();
  assert.throws(() => db.prepare("INSERT INTO accounts (id, name, type, opening_cents, opening_date) VALUES ('x', 'X', 'brokerage', 0, '2026-08-17')").run());
  addAccount(db);
  assert.throws(() => db.prepare("INSERT INTO transactions (id, account_id, date, amount_cents, store, note, kind) VALUES ('t1', 'checking', '2026-12-14', -100, 'Shop', '', 'gift')").run());
});

test('a meal plan can be counted in swipes', () => {
  const db = openDb();
  db.prepare("INSERT INTO accounts (id, name, type, unit, opening_cents, opening_date) VALUES ('meals', 'Meal plan', 'meal_plan', 'swipes', 120, '2026-08-17')").run();
  assert.equal(db.prepare("SELECT unit FROM accounts WHERE id = 'meals'").get().unit, 'swipes');
  addAccount(db);
  assert.equal(db.prepare("SELECT unit FROM accounts WHERE id = 'checking'").get().unit, 'usd');
});

test('inTransaction can be nested, and a failure undoes everything', () => {
  const db = openDb();
  const names = () => db.prepare('SELECT COUNT(*) AS n FROM accounts').get().n;
  const add = (id) => db.prepare("INSERT INTO accounts (id, name, type, opening_cents, opening_date) VALUES (?, 'A', 'cash', 0, '2026-08-17')").run(id);
  inTransaction(db, () => { add('one'); inTransaction(db, () => add('two')); });
  assert.equal(names(), 2);
  assert.throws(() => inTransaction(db, () => {
    add('three');
    inTransaction(db, () => add('four'));
    throw new Error('boom');
  }), /boom/);
  assert.equal(names(), 2);
  inTransaction(db, () => add('five')); // still usable afterwards
  assert.equal(names(), 3);
});

test('opening the same file twice keeps the schema and the data', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'spendsafe-db-test-'));
  const file = join(dir, 'nested', 'spendsafe.db');
  try {
    const a = openDb(file);
    addAccount(a);
    a.close();
    const b = openDb(file);
    assert.equal(b.prepare('SELECT COUNT(*) AS n FROM accounts').get().n, 1);
    b.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- Migration v2: recurring items ---------------------------------------------------

const addRecurring = (db, id = 'rent', amountCents = -1500) =>
  db.prepare("INSERT INTO recurring (id, name, amount_cents, category_id, account_id, schedule, start_date) VALUES (?, 'Rent', ?, NULL, 'checking', 'monthly', '2027-01-31')").run(id, amountCents);

test('recurring.amount_cents must be below zero', () => {
  const db = openDb();
  addAccount(db);
  assert.throws(() => addRecurring(db, 'zero', 0), /CHECK constraint failed/);
  assert.throws(() => addRecurring(db, 'plus', 100), /CHECK constraint failed/);
  assert.throws(() => addRecurring(db, 'float', -12.5)); // STRICT: no floats
  addRecurring(db, 'ok', -1500);
  assert.deepEqual({ ...db.prepare('SELECT * FROM recurring').get() }, {
    id: 'ok', name: 'Rent', amount_cents: -1500, category_id: null, account_id: 'checking', schedule: 'monthly', start_date: '2027-01-31',
  });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM recurring').get().n, 1);
});

test('recurring.schedule is checked', () => {
  const db = openDb();
  addAccount(db);
  assert.throws(() => db.prepare("INSERT INTO recurring (id, name, amount_cents, account_id, schedule, start_date) VALUES ('x', 'X', -100, 'checking', 'yearly', '2027-01-01')").run(), /CHECK constraint failed/);
});

test('recurring.start_date must be a real YYYY-MM-DD date in 2000-2999', () => {
  const db = openDb();
  addAccount(db);
  const insert = db.prepare("INSERT INTO recurring (id, name, amount_cents, account_id, schedule, start_date) VALUES (?, 'X', -100, 'checking', 'monthly', ?)");
  const bad = ['2026-02-30', '12/14/2026', '2026-12-14T00:00', '2026-12-14 ', '0050-01-01', '1999-12-31', '3000-01-01', '', '2026-1-05', 20261214];
  for (const [i, startDate] of bad.entries()) {
    assert.throws(() => insert.run(`bad-${i}`, startDate), /CHECK constraint failed/, JSON.stringify(startDate));
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM recurring').get().n, 0);
  insert.run('ok-1', '2026-12-14');
  insert.run('ok-2', '2028-02-29');
  assert.deepEqual(db.prepare('SELECT id, start_date FROM recurring ORDER BY id').all().map((r) => ({ ...r })), [
    { id: 'ok-1', start_date: '2026-12-14' },
    { id: 'ok-2', start_date: '2028-02-29' },
  ]);
});

test('deleting a posted transaction keeps the post with no transaction; deleting the item removes its posts', () => {
  const db = openDb();
  addAccount(db);
  addRecurring(db);
  db.prepare("INSERT INTO transactions (id, account_id, date, amount_cents, store, note, kind) VALUES ('t1', 'checking', '2027-01-31', -1500, 'Rent', '', 'spend')").run();
  db.prepare("INSERT INTO recurring_posts (recurring_id, due_date, transaction_id) VALUES ('rent', '2027-01-31', 't1')").run();
  db.prepare("INSERT INTO recurring_posts (recurring_id, due_date, transaction_id) VALUES ('rent', '2027-02-28', NULL)").run();
  assert.throws(() => db.prepare("INSERT INTO recurring_posts (recurring_id, due_date, transaction_id) VALUES ('rent', '2027-01-31', NULL)").run(), /UNIQUE constraint failed/);

  db.prepare("DELETE FROM transactions WHERE id = 't1'").run();
  assert.deepEqual(db.prepare('SELECT * FROM recurring_posts ORDER BY due_date').all().map((r) => ({ ...r })), [
    { recurring_id: 'rent', due_date: '2027-01-31', transaction_id: null },
    { recurring_id: 'rent', due_date: '2027-02-28', transaction_id: null },
  ]);

  db.prepare("DELETE FROM recurring WHERE id = 'rent'").run();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM recurring_posts').get().n, 0);
});

test('a version-1 database upgrades to version 2 and keeps its data and balances', () => {
  const dir = mkdtempSync(join(tmpdir(), 'spendsafe-migrate-test-'));
  const file = join(dir, 'spendsafe.db');
  try {
    const v1 = new DatabaseSync(file);
    v1.exec('PRAGMA foreign_keys = ON');
    v1.exec(MIGRATIONS[0]);
    v1.exec('PRAGMA user_version = 1');
    addAccount(v1);
    v1.prepare("INSERT INTO transactions (id, account_id, date, amount_cents, store, category_id, note, kind) VALUES ('t1', 'checking', '2026-12-14', -1250, 'Shop', 'groceries', 'milk', 'spend')").run();
    const accountBefore = { ...v1.prepare('SELECT * FROM accounts').get() };
    const txBefore = { ...v1.prepare('SELECT * FROM transactions').get() };
    const balancesBefore = balances(v1);
    const v1Tables = v1.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'recurring%'").all();
    v1.close();
    assert.deepEqual(v1Tables, []);
    assert.deepEqual(balancesBefore, { checking: -1250 });

    const db = openDb(file);
    try {
      assert.equal(db.prepare('PRAGMA user_version').get().user_version, 2);
      const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'recurring%' ORDER BY name").all().map((r) => r.name);
      assert.deepEqual(names, ['recurring', 'recurring_posts']);
      assert.deepEqual({ ...db.prepare('SELECT * FROM accounts').get() }, accountBefore);
      assert.deepEqual(accountBefore, { id: 'checking', name: 'Checking', type: 'checking', unit: 'usd', opening_cents: 0, opening_date: '2026-08-17' });
      assert.deepEqual({ ...db.prepare('SELECT * FROM transactions').get() }, txBefore);
      assert.deepEqual(txBefore, {
        id: 't1', account_id: 'checking', transfer_account_id: null, date: '2026-12-14', amount_cents: -1250,
        store: 'Shop', category_id: 'groceries', note: 'milk', kind: 'spend',
      });
      assert.deepEqual(balances(db), { checking: -1250 });
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM recurring').get().n, 0);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM recurring_posts').get().n, 0);
    } finally {
      db.close();
    }

    // Opening it again runs no migration twice.
    const again = openDb(file);
    assert.equal(again.prepare('PRAGMA user_version').get().user_version, 2);
    assert.equal(again.prepare('SELECT COUNT(*) AS n FROM transactions').get().n, 1);
    again.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a transaction can be linked from only one recurring post; unlinked posts (NULL) can be many', () => {
  const db = openDb();
  addAccount(db);
  db.prepare("INSERT INTO transactions (id, account_id, date, amount_cents, store, category_id, note, kind) VALUES ('t1', 'checking', '2026-12-14', -2000, 'Gym', NULL, '', 'spend')").run();
  db.prepare("INSERT INTO recurring (id, name, amount_cents, category_id, account_id, schedule, start_date) VALUES ('r1', 'Gym', -2000, NULL, 'checking', 'monthly', '2026-12-14')").run();
  const post = db.prepare('INSERT INTO recurring_posts (recurring_id, due_date, transaction_id) VALUES (?, ?, ?)');
  post.run('r1', '2026-12-14', 't1');
  assert.throws(() => post.run('r1', '2027-01-14', 't1'), /UNIQUE constraint failed: recurring_posts\.transaction_id/);
  post.run('r1', '2027-02-14', null);
  post.run('r1', '2027-03-14', null);
  assert.deepEqual(db.prepare('SELECT due_date, transaction_id FROM recurring_posts ORDER BY due_date').all().map((r) => ({ ...r })), [
    { due_date: '2026-12-14', transaction_id: 't1' },
    { due_date: '2027-02-14', transaction_id: null },
    { due_date: '2027-03-14', transaction_id: null },
  ]);
});
