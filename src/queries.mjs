// "Ask your money": the only things Claude can ask the laptop to look up.
// Claude names a function from config/ask-functions.json; this module checks the arguments
// against that list's params and runs plain SQL. Claude never writes SQL and never sees a result here.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { addDays, monthOf } from './dates.mjs';
import { formatMoney } from './format.mjs';
import { billsDue, safeToSpend } from './money.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (...parts) => JSON.parse(readFileSync(join(ROOT, ...parts), 'utf8'));
const FUNCTIONS = new Map(readJson('config', 'ask-functions.json').functions.map((f) => [f.name, f]));
const SPENDING_IDS = new Set(readJson('config', 'categories.json').spending.map((c) => c.id));

export class QueryError extends Error {
  constructor(message) {
    super(message);
    this.name = 'QueryError';
  }
}

const isRealMonth = (s) => /^\d{4}-(0[1-9]|1[0-2])$/.test(s);

function paramSchema(key, param, today) {
  if (key === 'category') {
    const allowAll = /\ball\b/i.test(param.description ?? '');
    return z.string().refine((v) => SPENDING_IDS.has(v) || (allowAll && v === 'all'), 'Unknown category.');
  }
  if (param.type === 'integer') {
    let schema = z.number().int();
    if (param.minimum !== undefined) schema = schema.min(param.minimum);
    if (param.maximum !== undefined) schema = schema.max(param.maximum);
    return schema;
  }
  if (param.type === 'string') {
    let schema = z.string();
    if (param.pattern) schema = schema.regex(new RegExp(param.pattern));
    if (key.startsWith('month')) {
      schema = schema.refine(isRealMonth, 'Use a month like 2026-11.').refine((v) => v <= monthOf(today), 'That month has not happened yet.');
    }
    return schema;
  }
  throw new Error(`Unsupported param type "${param.type}" for ${key}`);
}

// ---- SQL helpers -------------------------------------------------------------------------

// Spending with no category counts as "other", everywhere.
const IN_CATEGORY = "(COALESCE(category_id, 'other') = ?)";
// Money totals count accounts kept in dollars only: a meal plan counted in swipes is not money.
const IN_DOLLARS = "account_id IN (SELECT id FROM accounts WHERE unit = 'usd')";

function spentIn(db, month, category = 'all') {
  const row = category === 'all'
    ? db.prepare(`SELECT COALESCE(-SUM(amount_cents), 0) AS cents FROM transactions WHERE kind = 'spend' AND ${IN_DOLLARS} AND substr(date, 1, 7) = ?`).get(month)
    : db.prepare(`SELECT COALESCE(-SUM(amount_cents), 0) AS cents FROM transactions WHERE kind = 'spend' AND ${IN_DOLLARS} AND substr(date, 1, 7) = ? AND ${IN_CATEGORY}`).get(month, category);
  return row.cents;
}

const plain = (rows) => rows.map((r) => ({ ...r }));

// ---- The functions -----------------------------------------------------------------------

const RUN = {
  spendingByCategory(db, { category, month }) {
    return { category, month, totalCents: spentIn(db, month, category) };
  },

  spendingByMonth(db, { month }) {
    const top = db.prepare(`
      SELECT COALESCE(category_id, 'other') AS category, -SUM(amount_cents) AS totalCents
      FROM transactions WHERE kind = 'spend' AND ${IN_DOLLARS} AND substr(date, 1, 7) = ?
      GROUP BY 1 ORDER BY totalCents DESC, category LIMIT 3
    `).all(month);
    return { month, totalCents: spentIn(db, month), top: plain(top) };
  },

  compareMonths(db, { category, monthA, monthB }) {
    const totalACents = spentIn(db, monthA, category);
    const totalBCents = spentIn(db, monthB, category);
    return { category, monthA, monthB, totalACents, totalBCents, differenceCents: totalBCents - totalACents };
  },

  topStores(db, { month, limit }) {
    const stores = db.prepare(`
      SELECT store, -SUM(amount_cents) AS totalCents
      FROM transactions WHERE kind = 'spend' AND ${IN_DOLLARS} AND substr(date, 1, 7) = ? AND store != ''
      GROUP BY store ORDER BY totalCents DESC, store LIMIT ?
    `).all(month, limit);
    return { month, stores: plain(stores) };
  },

  budgetStatus(db, { category, month }) {
    const budgets = db.prepare('SELECT category_id AS category, limit_cents AS limitCents FROM budgets WHERE ? = \'all\' OR category_id = ? ORDER BY category_id').all(category, category);
    const items = budgets.map((b) => ({ category: b.category, limitCents: b.limitCents, spentCents: spentIn(db, month, b.category) }));
    return { category, month, items };
  },

  safeToSpend(db, args, today) {
    return safeToSpend(db, today);
  },

  upcomingBills(db, { days }, today) {
    const bills = billsDue(db, today, addDays(today, days));
    return { days, bills, totalCents: bills.reduce((sum, b) => sum + b.amountCents, 0) };
  },

  incomeByMonth(db, { month }) {
    const sources = plain(db.prepare(`
      SELECT COALESCE(NULLIF(store, ''), 'Other income') AS name, SUM(amount_cents) AS totalCents
      FROM transactions WHERE kind = 'income' AND ${IN_DOLLARS} AND substr(date, 1, 7) = ?
      GROUP BY 1 ORDER BY totalCents DESC, name
    `).all(month));
    return { month, totalCents: sources.reduce((sum, s) => sum + s.totalCents, 0), sources };
  },
};

/**
 * Total spending in each of the last `count` months that have any, oldest first, as text like
 * "$841.03". Only sent to Claude when Private mode is off, so its follow-up wording can mention a
 * monthly total; the code checks every amount in that wording against these.
 */
export function monthTotals(db, today, count = 6) {
  const rows = db.prepare(`
    SELECT substr(date, 1, 7) AS month, -SUM(amount_cents) AS cents
    FROM transactions WHERE kind = 'spend' AND ${IN_DOLLARS} AND substr(date, 1, 7) <= ?
    GROUP BY 1 ORDER BY month DESC LIMIT ?
  `).all(monthOf(today), count);
  return rows.reverse().map((r) => ({ month: r.month, total: formatMoney(r.cents) }));
}

/**
 * Runs one function from the list. Unknown names and invalid arguments throw QueryError,
 * so nothing Claude says can reach the database any other way.
 */
export function runQuery(db, name, args, today) {
  const def = typeof name === 'string' ? FUNCTIONS.get(name) : undefined;
  if (!def || !RUN[name]) throw new QueryError(`Unknown function: ${String(name).slice(0, 60)}`);
  const shape = Object.fromEntries(Object.entries(def.params).map(([key, param]) => [key, paramSchema(key, param, today)]));
  const parsed = z.strictObject(shape).safeParse(args);
  if (!parsed.success) {
    const why = parsed.error.issues.map((i) => (i.path.length ? `${i.path.join('.')}: ` : '') + i.message).join('; ');
    throw new QueryError(`Bad arguments for ${name}: ${why}`);
  }
  return RUN[name](db, parsed.data, today);
}
