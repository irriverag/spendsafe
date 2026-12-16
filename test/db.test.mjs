import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, inTransaction } from '../src/db.mjs';

const TABLES = [
  'accounts', 'ai_log', 'bills', 'budgets', 'card_statements',
  'category_rules', 'expected_income', 'income_sources', 'recurring', 'settings', 'transactions',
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
