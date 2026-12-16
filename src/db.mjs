// SQLite storage. One local file (data/spendsafe.db) or ':memory:' for tests.
// Every table is STRICT, so a float can never end up in an *_cents column.

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

// Append-only: never edit a migration that has shipped. user_version = how many have run.
export const MIGRATIONS = [
  `
  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  ) STRICT;

  CREATE TABLE accounts (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('checking', 'savings', 'credit_card', 'cash', 'meal_plan')),
    unit TEXT NOT NULL DEFAULT 'usd' CHECK (unit IN ('usd', 'swipes')),
    opening_cents INTEGER NOT NULL DEFAULT 0,
    opening_date TEXT NOT NULL
  ) STRICT;

  CREATE TABLE transactions (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts (id),
    transfer_account_id TEXT REFERENCES accounts (id),
    date TEXT NOT NULL,
    amount_cents INTEGER NOT NULL,
    store TEXT NOT NULL DEFAULT '',
    category_id TEXT,
    note TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL CHECK (kind IN ('spend', 'income', 'transfer'))
  ) STRICT;
  CREATE INDEX transactions_date ON transactions (date);
  CREATE INDEX transactions_account ON transactions (account_id);

  CREATE TABLE budgets (
    category_id TEXT PRIMARY KEY,
    limit_cents INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE income_sources (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    category_id TEXT,
    account_id TEXT REFERENCES accounts (id),
    schedule TEXT NOT NULL CHECK (schedule IN ('weekly', 'biweekly', 'semimonthly', 'monthly')),
    last_paid TEXT NOT NULL,
    typical_cents INTEGER NOT NULL DEFAULT 0
  ) STRICT;

  CREATE TABLE expected_income (
    id TEXT PRIMARY KEY,
    date TEXT NOT NULL,
    amount_cents INTEGER NOT NULL,
    account_id TEXT REFERENCES accounts (id),
    category_id TEXT,
    note TEXT NOT NULL DEFAULT ''
  ) STRICT;

  CREATE TABLE bills (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    amount_cents INTEGER NOT NULL,
    due_date TEXT NOT NULL,
    account_id TEXT REFERENCES accounts (id),
    paid INTEGER NOT NULL DEFAULT 0 CHECK (paid IN (0, 1))
  ) STRICT;

  CREATE TABLE card_statements (
    id INTEGER PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts (id),
    close_date TEXT NOT NULL,
    balance_cents INTEGER NOT NULL,
    due_date TEXT NOT NULL
  ) STRICT;

  CREATE TABLE category_rules (
    store_key TEXT PRIMARY KEY,
    category_id TEXT NOT NULL
  ) STRICT;

  CREATE TABLE ai_log (
    id INTEGER PRIMARY KEY,
    at TEXT NOT NULL,
    provider TEXT NOT NULL,
    feature TEXT NOT NULL,
    private_mode INTEGER NOT NULL CHECK (private_mode IN (0, 1)),
    sent TEXT NOT NULL,
    received TEXT NOT NULL
  ) STRICT;
  `,
  // v2: recurring items (spend only, stored negative) and the ledger that posts each due date once.
  `
  CREATE TABLE recurring (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    amount_cents INTEGER NOT NULL CHECK (amount_cents < 0),
    category_id TEXT,
    account_id TEXT NOT NULL REFERENCES accounts (id),
    schedule TEXT NOT NULL CHECK (schedule IN ('weekly', 'biweekly', 'semimonthly', 'monthly')),
    -- IS, not =: SQLite's date() returns NULL for garbage, and a CHECK that is NULL passes.
    -- 2000-2999 matches parse() in src/dates.mjs, which rejects years 0-99.
    start_date TEXT NOT NULL CHECK (date(start_date) IS start_date AND start_date BETWEEN '2000-01-01' AND '2999-12-31')
  ) STRICT;

  CREATE TABLE recurring_posts (
    recurring_id TEXT NOT NULL REFERENCES recurring (id) ON DELETE CASCADE,
    due_date TEXT NOT NULL,
    transaction_id TEXT REFERENCES transactions (id) ON DELETE SET NULL,
    PRIMARY KEY (recurring_id, due_date)
  ) STRICT;
  -- One post per transaction. A unique index allows any number of NULLs (posts whose transaction was deleted).
  CREATE UNIQUE INDEX recurring_posts_transaction ON recurring_posts (transaction_id);
  `,
];

export function openDb(file = ':memory:') {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL');
  migrate(db);
  return db;
}

const open = new WeakSet(); // databases that are inside a transaction right now

/**
 * Run `work` inside one transaction: everything is saved, or nothing is.
 * Called from inside another transaction it just runs, and the outer one decides.
 */
export function inTransaction(db, work) {
  if (open.has(db)) return work();
  db.exec('BEGIN');
  open.add(db);
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  } finally {
    open.delete(db);
  }
}

function migrate(db) {
  const current = db.prepare('PRAGMA user_version').get().user_version;
  for (let version = current; version < MIGRATIONS.length; version++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[version]);
      db.exec(`PRAGMA user_version = ${version + 1}`);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
}
