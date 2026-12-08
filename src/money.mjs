// Balances and the safe-to-spend number. Pure functions over the database:
// no AI, no floats, integer cents everywhere.

import { addDays, nextScheduledDate } from './dates.mjs';

const NO_INCOME_DAYS = 30;

/** Balance per account: opening + spend/income + transfers in − transfers out. */
export function balances(db) {
  const rows = db.prepare(`
    SELECT a.id AS id,
      a.opening_cents
      + COALESCE((SELECT SUM(t.amount_cents) FROM transactions t WHERE t.account_id = a.id AND t.kind != 'transfer'), 0)
      - COALESCE((SELECT SUM(t.amount_cents) FROM transactions t WHERE t.account_id = a.id AND t.kind = 'transfer'), 0)
      + COALESCE((SELECT SUM(t.amount_cents) FROM transactions t WHERE t.transfer_account_id = a.id AND t.kind = 'transfer'), 0)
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
 * Unpaid bills and credit card statements due on or after `from` and before `before`,
 * soonest first. Card statements count on their due date, as bills named "<card> statement".
 */
export function billsDue(db, from, before) {
  const bills = [
    ...db.prepare('SELECT name, amount_cents AS amountCents, due_date AS dueDate FROM bills WHERE paid = 0 AND due_date >= ? AND due_date < ?')
      .all(from, before),
    ...db.prepare(`
      SELECT a.name || ' statement' AS name, s.balance_cents AS amountCents, s.due_date AS dueDate
      FROM card_statements s JOIN accounts a ON a.id = s.account_id
      WHERE s.due_date >= ? AND s.due_date < ?
    `).all(from, before),
  ].map((b) => ({ name: b.name, amountCents: b.amountCents, dueDate: b.dueDate }));
  bills.sort((a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return bills;
}

function keepAsideCents(db) {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'keepAsideCents'").get();
  const n = row ? Number(row.value) : 0;
  return Number.isInteger(n) && n > 0 ? n : 0;
}

function unbilledCardCents(db, owedByAccount) {
  let total = 0;
  const latest = db.prepare('SELECT balance_cents FROM card_statements WHERE account_id = ? ORDER BY close_date DESC, id DESC LIMIT 1');
  for (const [accountId, owed] of owedByAccount) {
    const statement = latest.get(accountId);
    total += Math.max(0, owed - (statement?.balance_cents ?? 0));
  }
  return total;
}

/**
 * safe to spend = spendable balance − bills due before next income − keep-aside amount.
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

  const bills = billsDue(db, today, horizonDate);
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
