// Balances and the safe-to-spend number. Pure functions over the database:
// no AI, no floats, integer cents everywhere.

import { addDays, nextScheduledDate } from './dates.mjs';
import { unpostedRecurringDue } from './recurring.mjs';

const NO_INCOME_DAYS = 30;

/** Balance per account: opening + spend/income + transfers in − transfers out, dated on or after its opening date. */
export function balances(db) {
  const rows = db.prepare(`
    SELECT a.id AS id,
      a.opening_cents
      + COALESCE((SELECT SUM(t.amount_cents) FROM transactions t WHERE t.account_id = a.id AND t.kind != 'transfer' AND t.date >= a.opening_date), 0)
      - COALESCE((SELECT SUM(t.amount_cents) FROM transactions t WHERE t.account_id = a.id AND t.kind = 'transfer' AND t.date >= a.opening_date), 0)
      + COALESCE((SELECT SUM(t.amount_cents) FROM transactions t WHERE t.transfer_account_id = a.id AND t.kind = 'transfer' AND t.date >= a.opening_date), 0)
      AS cents
    FROM accounts a
    ORDER BY a.id
  `).all();
  return Object.fromEntries(rows.map((r) => [r.id, r.cents]));
}

/** The soonest payday or hand-entered money strictly after today, from any source. */
export function nextIncome(db, today) {
  const candidates = [];
  for (const s of db.prepare('SELECT name, schedule, last_paid FROM income_sources').all()) {
    candidates.push({ date: nextScheduledDate(s.schedule, s.last_paid, today), name: s.name });
  }
  for (const e of db.prepare('SELECT date, note FROM expected_income WHERE date > ?').all(today)) {
    candidates.push({ date: e.date, name: e.note || 'Expected money' });
  }
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return candidates[0];
}

/**
 * What is still owed on each card statement, by statement id: its balance minus the payments to
 * that card (transfers into it) made after the statement closed. A payment goes to the oldest
 * statement that still has something owed, and anything left over goes to the next one.
 * A payment made on or before the closing date is already part of that statement's balance.
 */
export function statementAmountsDue(db) {
  const statements = db.prepare('SELECT id, account_id, close_date, balance_cents FROM card_statements ORDER BY close_date, id').all();
  const payments = db.prepare(`
    SELECT transfer_account_id AS accountId, date, amount_cents AS cents FROM transactions
    WHERE kind = 'transfer' AND transfer_account_id IN (SELECT id FROM accounts WHERE type = 'credit_card')
    ORDER BY date, id
  `).all();
  const due = new Map(statements.map((s) => [s.id, Math.max(0, s.balance_cents)]));
  for (const payment of payments) {
    let left = payment.cents;
    for (const s of statements) {
      if (left <= 0) break;
      if (s.account_id !== payment.accountId || s.close_date >= payment.date) continue;
      const applied = Math.min(due.get(s.id), left);
      due.set(s.id, due.get(s.id) - applied);
      left -= applied;
    }
  }
  return due;
}

/**
 * Unpaid bills and credit card statements due on or after `from` and before `before`,
 * soonest first. With `from` null there is no start: overdue ones that are still unpaid count too.
 * Card statements count on their due date, as bills named "<card> statement".
 * Recurring items on checking or cash count on each due date that hasn't posted yet.
 */
export function billsDue(db, from, before) {
  const statementDue = statementAmountsDue(db);
  // '' sorts before every date, so it stands for "no start date".
  const start = from ?? '';
  const bills = [
    ...db.prepare('SELECT name, amount_cents AS amountCents, due_date AS dueDate FROM bills WHERE paid = 0 AND due_date >= ? AND due_date < ?')
      .all(start, before),
    ...db.prepare(`
      SELECT s.id, a.name || ' statement' AS name, s.due_date AS dueDate
      FROM card_statements s JOIN accounts a ON a.id = s.account_id
      WHERE s.due_date >= ? AND s.due_date < ?
    `).all(start, before)
      .map((s) => ({ name: s.name, amountCents: statementDue.get(s.id), dueDate: s.dueDate }))
      .filter((s) => s.amountCents > 0),
    ...unpostedRecurringDue(db, from, before),
  ].map((b) => ({ name: b.name, amountCents: b.amountCents, dueDate: b.dueDate }));
  bills.sort((a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return bills;
}

function keepAsideCents(db) {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'keepAsideCents'").get();
  const n = row ? Number(row.value) : 0;
  return Number.isInteger(n) && n > 0 ? n : 0;
}

/** Owed on the card minus what is still due on its latest statement, never below zero. */
function unbilledCardCents(db, owedByAccount) {
  let total = 0;
  const statementDue = statementAmountsDue(db);
  const latest = db.prepare('SELECT id FROM card_statements WHERE account_id = ? ORDER BY close_date DESC, id DESC LIMIT 1');
  for (const [accountId, owed] of owedByAccount) {
    const statement = latest.get(accountId);
    total += Math.max(0, owed - (statement ? statementDue.get(statement.id) : 0));
  }
  return total;
}

/**
 * safe to spend = spendable balance − unpaid bills due before next income (overdue ones too) − keep-aside amount.
 * The amount is not clamped: bills larger than the balance give a negative number.
 */
export function safeToSpend(db, today) {
  const all = balances(db);
  const accounts = db.prepare('SELECT id, name, type, unit FROM accounts').all();

  let spendableCents = 0;
  const owedByCard = new Map();
  for (const a of accounts) {
    if (a.unit !== 'usd') continue;
    if (a.type === 'checking' || a.type === 'cash') spendableCents += all[a.id];
    if (a.type === 'credit_card') owedByCard.set(a.id, Math.max(0, -all[a.id]));
  }

  const next = nextIncome(db, today);
  const noIncomeExpected = next === null;
  const horizonDate = next ? next.date : addDays(today, NO_INCOME_DAYS);

  // Bills already past due but still unpaid are owed too, so they count along with what is coming up.
  const bills = billsDue(db, null, horizonDate);
  const billsCents = bills.reduce((sum, b) => sum + b.amountCents, 0);
  const keepAside = keepAsideCents(db);

  return {
    amountCents: spendableCents - billsCents - keepAside,
    spendableCents,
    billsCents,
    bills,
    keepAsideCents: keepAside,
    horizonDate,
    noIncomeExpected,
    unbilledCardCents: unbilledCardCents(db, owedByCard),
  };
}
