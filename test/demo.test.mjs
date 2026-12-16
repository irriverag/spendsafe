import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.mjs';
import { loadDemo, clearAll, readDemoFile } from '../src/demo.mjs';

const count = (db, table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;

test('loadDemo loads every section of the demo semester', () => {
  const db = openDb();
  loadDemo(db, readDemoFile());
  assert.equal(count(db, 'transactions'), 184);
  assert.equal(count(db, 'accounts'), 5);
  assert.equal(count(db, 'card_statements'), 4);
  assert.equal(db.prepare("SELECT value FROM settings WHERE key = 'keepAsideCents'").get().value, '5000');
  assert.equal(db.prepare("SELECT value FROM settings WHERE key = 'privateMode'").get().value, 'true');
  assert.equal(db.prepare("SELECT value FROM settings WHERE key = 'setupDone'").get().value, 'true');
  assert.equal(count(db, 'income_sources'), 2);
  assert.equal(count(db, 'expected_income'), 1);
  assert.equal(count(db, 'bills'), 2);
  assert.equal(count(db, 'budgets'), 6);
});

test('opening balances land on their accounts', () => {
  const db = openDb();
  loadDemo(db, readDemoFile());
  const row = db.prepare("SELECT opening_cents, opening_date FROM accounts WHERE id = 'checking'").get();
  assert.deepEqual({ ...row }, { opening_cents: 42000, opening_date: '2026-08-17' });
});

test('a transfer keeps both of its accounts', () => {
  const db = openDb();
  loadDemo(db, readDemoFile());
  const row = db.prepare("SELECT account_id, transfer_account_id, amount_cents FROM transactions WHERE kind = 'transfer' ORDER BY date LIMIT 1").get();
  assert.equal(row.transfer_account_id !== null, true);
  assert.equal(row.amount_cents > 0, true);
});

test('calling loadDemo twice leaves one copy', () => {
  const db = openDb();
  loadDemo(db, readDemoFile());
  loadDemo(db, readDemoFile());
  assert.equal(count(db, 'transactions'), 184);
  assert.equal(count(db, 'accounts'), 5);
});

test('loadDemo replaces what was there before, including rules and log', () => {
  const db = openDb();
  db.prepare("INSERT INTO category_rules (store_key, category_id) VALUES ('old shop', 'other')").run();
  db.prepare("INSERT INTO ai_log (at, provider, feature, private_mode, sent, received) VALUES ('2026-12-01T00:00:00Z', 'claude', 'ask', 1, '{}', '{}')").run();
  loadDemo(db, readDemoFile());
  assert.equal(count(db, 'category_rules'), 0);
  assert.equal(count(db, 'ai_log'), 0);
});

test('a broken demo file changes nothing', () => {
  const db = openDb();
  loadDemo(db, readDemoFile());
  const broken = readDemoFile();
  broken.transactions.push({ id: 'bad', accountId: 'no-such-account', date: '2026-12-01', amountCents: -100, store: 'X', kind: 'spend' });
  assert.throws(() => loadDemo(db, broken));
  assert.equal(count(db, 'transactions'), 184);
  assert.equal(count(db, 'accounts'), 5);
});

const RECURRING = [
  { id: 'rec-rent', name: 'Rent', amountCents: -65000, categoryId: 'rent', accountId: 'checking', schedule: 'monthly', startDate: '2027-01-31' },
  { id: 'rec-phone', name: 'Phone', amountCents: -2500, categoryId: null, accountId: 'card', schedule: 'biweekly', startDate: '2027-01-05' },
];
const withRecurring = () => ({ ...structuredClone(readDemoFile()), recurring: structuredClone(RECURRING) });
const recurringRows = (db) => db.prepare('SELECT * FROM recurring ORDER BY id').all().map((r) => ({ ...r }));

test('loadDemo inserts a recurring section', () => {
  const db = openDb();
  loadDemo(db, withRecurring());
  assert.deepEqual(recurringRows(db), [
    { id: 'rec-phone', name: 'Phone', amount_cents: -2500, category_id: null, account_id: 'card', schedule: 'biweekly', start_date: '2027-01-05' },
    { id: 'rec-rent', name: 'Rent', amount_cents: -65000, category_id: 'rent', account_id: 'checking', schedule: 'monthly', start_date: '2027-01-31' },
  ]);
  assert.equal(count(db, 'recurring_posts'), 0);
  assert.equal(count(db, 'transactions'), 184);
});

test('loadDemo twice with a recurring section leaves one copy, and clears old posts', () => {
  const db = openDb();
  loadDemo(db, withRecurring());
  db.prepare("INSERT INTO recurring_posts (recurring_id, due_date, transaction_id) VALUES ('rec-rent', '2027-01-31', NULL)").run();
  loadDemo(db, withRecurring());
  assert.equal(count(db, 'recurring'), 2);
  assert.equal(count(db, 'recurring_posts'), 0);
  assert.equal(count(db, 'transactions'), 184);
});

test('the demo semester loads its two recurring items, none posted yet', () => {
  const db = openDb();
  loadDemo(db, readDemoFile());
  assert.deepEqual(recurringRows(db), [
    { id: 'gym', name: 'Campus gym', amount_cents: -2000, category_id: 'health', account_id: 'checking', schedule: 'monthly', start_date: '2027-01-02' },
    { id: 'tunebox', name: 'TuneBox Student', amount_cents: -599, category_id: 'subscriptions', account_id: 'card', schedule: 'monthly', start_date: '2027-01-05' },
  ]);
  assert.equal(count(db, 'recurring_posts'), 0);
  assert.equal(count(db, 'transactions'), 184);
  // the Phone bill stays a hand-entered bill, so the overlap question can be tried
  assert.deepEqual({ ...db.prepare("SELECT name, amount_cents, due_date, paid FROM bills WHERE id = 'phone-jan'").get() },
    { name: 'Phone bill', amount_cents: 3500, due_date: '2027-01-10', paid: 0 });
});

test('a demo file without a recurring section loads no recurring items', () => {
  const db = openDb();
  const demo = structuredClone(readDemoFile());
  delete demo.recurring;
  loadDemo(db, demo);
  assert.equal(count(db, 'recurring'), 0);
  assert.equal(count(db, 'transactions'), 184);
});

test('a recurring item with a positive amount breaks the load and changes nothing', () => {
  const db = openDb();
  loadDemo(db, withRecurring());
  const broken = withRecurring();
  broken.recurring[0].amountCents = 65000;
  assert.throws(() => loadDemo(db, broken), /CHECK constraint failed/);
  assert.equal(count(db, 'transactions'), 184);
  assert.equal(count(db, 'recurring'), 2);
});

test('clearAll empties every table', () => {
  const db = openDb();
  loadDemo(db, withRecurring());
  db.prepare("INSERT INTO recurring_posts (recurring_id, due_date, transaction_id) VALUES ('rec-rent', '2027-01-31', 'demo-0028')").run();
  assert.equal(count(db, 'recurring'), 2);
  assert.equal(count(db, 'recurring_posts'), 1);
  clearAll(db);
  for (const table of ['transactions', 'accounts', 'settings', 'budgets', 'bills', 'card_statements', 'income_sources', 'expected_income', 'category_rules', 'ai_log', 'recurring', 'recurring_posts']) {
    assert.equal(count(db, table), 0, table);
  }
});

test('node src/demo.mjs <file> loads the demo into that file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'spendsafe-demo-test-'));
  const file = join(dir, 'spendsafe.db');
  try {
    execFileSync(process.execPath, ['--no-warnings', 'src/demo.mjs', file], { stdio: 'pipe' });
    const db = openDb(file);
    assert.equal(count(db, 'transactions'), 184);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
