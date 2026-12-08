// Loads the made-up demo semester (data-demo/demo-semester.json) into a database.
// Run directly to fill a file:  node src/demo.mjs data/spendsafe.db

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// Children first, so foreign keys never block a delete.
const CLEAR_ORDER = [
  'transactions', 'card_statements', 'bills', 'expected_income', 'income_sources',
  'budgets', 'category_rules', 'ai_log', 'settings', 'accounts',
];

export function readDemoFile() {
  return JSON.parse(readFileSync(join(ROOT, 'data-demo', 'demo-semester.json'), 'utf8'));
}

export function clearAll(db) {
  inTransaction(db, () => deleteEverything(db));
}

export function loadDemo(db, demo) {
  inTransaction(db, () => {
    deleteEverything(db);

    const opening = new Map((demo.openingBalances ?? []).map((o) => [o.accountId, o]));
    const insertAccount = db.prepare('INSERT INTO accounts (id, name, type, unit, opening_cents, opening_date) VALUES (?, ?, ?, ?, ?, ?)');
    for (const a of demo.accounts ?? []) {
      const o = opening.get(a.id);
      insertAccount.run(a.id, a.name, a.type, a.unit ?? 'usd', o?.amountCents ?? 0, o?.date ?? demo.asOf);
    }

    const insertSetting = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)');
    for (const [key, value] of Object.entries(demo.settings ?? {})) insertSetting.run(key, String(value));
    if (demo.student?.name) insertSetting.run('studentName', demo.student.name);

    const insertSource = db.prepare('INSERT INTO income_sources (id, name, category_id, account_id, schedule, last_paid, typical_cents) VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (const s of demo.incomeSources ?? []) {
      insertSource.run(s.id, s.name, s.categoryId ?? null, s.accountId ?? null, s.schedule, s.lastPaid, s.typicalAmountCents ?? 0);
    }

    const insertExpected = db.prepare('INSERT INTO expected_income (id, date, amount_cents, account_id, category_id, note) VALUES (?, ?, ?, ?, ?, ?)');
    for (const e of demo.expectedIncome ?? []) {
      insertExpected.run(e.id, e.date, e.amountCents, e.accountId ?? null, e.categoryId ?? null, e.note ?? '');
    }

    const insertBill = db.prepare('INSERT INTO bills (id, name, amount_cents, due_date, account_id, paid) VALUES (?, ?, ?, ?, ?, ?)');
    for (const b of demo.bills ?? []) {
      insertBill.run(b.id, b.name, b.amountCents, b.dueDate, b.accountId ?? null, b.paid ? 1 : 0);
    }

    const insertStatement = db.prepare('INSERT INTO card_statements (account_id, close_date, balance_cents, due_date) VALUES (?, ?, ?, ?)');
    for (const s of demo.cardStatements ?? []) insertStatement.run(s.accountId, s.closeDate, s.balanceCents, s.dueDate);

    const insertBudget = db.prepare('INSERT INTO budgets (category_id, limit_cents) VALUES (?, ?)');
    for (const b of demo.budgets ?? []) insertBudget.run(b.categoryId, b.limitCents);

    const insertTx = db.prepare('INSERT INTO transactions (id, account_id, transfer_account_id, date, amount_cents, store, category_id, note, kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
    for (const t of demo.transactions ?? []) {
      insertTx.run(t.id, t.accountId, t.transferAccountId ?? null, t.date, t.amountCents, t.store ?? '', t.categoryId ?? null, t.note ?? '', t.kind);
    }
  });
}

function deleteEverything(db) {
  for (const table of CLEAR_ORDER) db.exec(`DELETE FROM ${table}`);
}

function inTransaction(db, work) {
  db.exec('BEGIN');
  try {
    work();
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = process.argv[2];
  if (!file) {
    console.error('Usage: node src/demo.mjs <database file>');
    process.exit(1);
  }
  const db = openDb(file);
  loadDemo(db, readDemoFile());
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM transactions').get();
  db.close();
  console.log(`Loaded the demo semester (${n} transactions).`);
}
