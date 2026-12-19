// The JSON API. Every body is checked with Zod, every amount becomes exact integer cents,
// and every number the pages show comes from money.mjs, never from the AI.

import express from 'express';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z, ZodError } from 'zod';
import { inTransaction } from './db.mjs';
import { addDays, monthOf, todayLocal } from './dates.mjs';
import { balances, nextIncome, safeToSpend, statementAmountsDue } from './money.mjs';
import { createRecurring, deleteRecurring, firstDueBy, listRecurring, postDueRecurring, updateRecurring } from './recurring.mjs';
import { parseMoneyInput } from './format.mjs';
import { clearAll, loadDemo, readDemoFile } from './demo.mjs';
import { learnRule, suggestCategory } from './categorize.mjs';
import { ask, explain } from './ask.mjs';
import { AiUnavailableError, AllowlistError, listLog } from './ai/index.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const categories = JSON.parse(readFileSync(join(ROOT, 'config', 'categories.json'), 'utf8'));
const SPENDING_IDS = new Set(categories.spending.map((c) => c.id));
const INCOME_IDS = new Set(categories.income.map((c) => c.id));

// Parents first, so a restore never trips a foreign key.
const TABLES = [
  'accounts', 'recurring', 'settings', 'budgets', 'category_rules', 'ai_log',
  'income_sources', 'expected_income', 'bills', 'card_statements', 'transactions', 'recurring_posts',
];
const BACKUP_VERSION = 2;
// Tables a version-1 backup (made before recurring items existed) may leave out; they restore empty.
const ADDED_IN_V2 = new Set(['recurring', 'recurring_posts']);
// Every YYYY-MM-DD column (all NOT NULL). ai_log.at is a full timestamp, not a calendar date, so it is not here.
const DATE_COLUMNS = {
  accounts: ['opening_date'],
  transactions: ['date'],
  income_sources: ['last_paid'],
  expected_income: ['date'],
  bills: ['due_date'],
  card_statements: ['close_date', 'due_date'],
  recurring: ['start_date'],
  recurring_posts: ['due_date'],
};

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const bad = (message) => new HttpError(400, message);

// ---- Zod building blocks ---------------------------------------------------------------

const isRealDate = (s) => {
  try { addDays(s, 0); return true; } catch { return false; }
};
const dateField = z.string().refine(isRealDate, 'Use a real date like 2026-12-14.');
const monthField = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use a month like 2026-11.');
const idField = z.string().min(1).max(100);
const SCHEDULES = ['weekly', 'biweekly', 'semimonthly', 'monthly'];

/** Typed amount ("12.50") and/or integer cents: both fields are optional in the schema. */
const moneyFields = (name) => ({
  [name]: z.string().max(40).optional(),
  [`${name}Cents`]: z.number().int().safe().optional(),
});

/**
 * Turns `name` / `nameCents` from a request into integer cents, or undefined when neither is sent.
 * positive: must be greater than zero. signed: a negative integer is fine (opening balances).
 */
function resolveCents(input, name, { unit = 'usd', positive = true, signed = false } = {}) {
  const typed = input[name];
  const cents = input[`${name}Cents`];
  if (typed !== undefined && cents !== undefined) throw bad(`Send either ${name} or ${name}Cents, not both.`);
  let value;
  if (typed !== undefined) {
    if (unit === 'swipes') {
      if (!/^\d+$/.test(typed.trim())) throw bad('Meal plan swipes are whole numbers.');
      value = Number(typed.trim());
    } else {
      try { value = parseMoneyInput(typed); } catch (error) { throw bad(error.message); }
    }
  } else if (cents !== undefined) {
    value = cents;
  } else {
    return undefined;
  }
  if (positive && value <= 0) throw bad('Enter an amount greater than zero.');
  if (!signed && value < 0) throw bad('That amount can\'t be negative.');
  return value;
}

// ---- Row shapes ------------------------------------------------------------------------

const accountRow = (r) => ({ id: r.id, name: r.name, type: r.type, unit: r.unit, openingCents: r.opening_cents, openingDate: r.opening_date });
const txRow = (r) => ({
  id: r.id, accountId: r.account_id, transferAccountId: r.transfer_account_id, date: r.date,
  amountCents: r.amount_cents, store: r.store, categoryId: r.category_id, note: r.note, kind: r.kind,
});
const billRow = (r) => ({ id: r.id, name: r.name, amountCents: r.amount_cents, dueDate: r.due_date, accountId: r.account_id, paid: r.paid === 1 });
const statementRow = (r) => ({ id: r.id, accountId: r.account_id, closeDate: r.close_date, balanceCents: r.balance_cents, dueDate: r.due_date });

// ---- Settings --------------------------------------------------------------------------

function rawSettings(db) {
  return Object.fromEntries(db.prepare('SELECT key, value FROM settings').all().map((r) => [r.key, r.value]));
}
/** Private mode is on unless the student explicitly turned it off. */
function typedSettings(db) {
  const raw = rawSettings(db);
  const keepAside = Number(raw.keepAsideCents);
  return {
    privateMode: raw.privateMode !== 'false',
    keepAsideCents: Number.isInteger(keepAside) && keepAside > 0 ? keepAside : 0,
    setupDone: raw.setupDone === 'true',
    studentName: raw.studentName ?? '',
  };
}
export const isSetupDone = (db) => typedSettings(db).setupDone;
const saveSetting = (db, key, value) => db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, String(value));

// ---- Transactions ----------------------------------------------------------------------

function requireAccount(db, id, label = 'account') {
  const row = db.prepare('SELECT id, type, unit FROM accounts WHERE id = ?').get(id);
  if (!row) throw bad(`Unknown ${label}.`);
  return row;
}

/** Checks one transaction (a new one, or an edit merged onto the old one) and returns its row values. */
function normalizeTransaction(db, input, today) {
  const account = requireAccount(db, input.accountId);
  const transferId = input.transferAccountId ?? null;
  const categoryId = input.categoryId ?? null;
  let transferAccount = null;

  if (input.kind === 'transfer') {
    if (!transferId) throw bad('A transfer needs the account it moves money to.');
    if (transferId === input.accountId) throw bad('A transfer needs two different accounts.');
    transferAccount = requireAccount(db, transferId, 'account to transfer to');
    if (transferAccount.unit !== account.unit) throw bad('A transfer has to be between accounts that count the same thing.');
    if (categoryId !== null) throw bad('Transfers don\'t have a category.');
  } else {
    if (transferId !== null) throw bad('Only a transfer has a second account.');
    const allowed = input.kind === 'spend' ? SPENDING_IDS : INCOME_IDS;
    if (categoryId !== null && !allowed.has(categoryId)) throw bad('Unknown category.');
  }

  const magnitude = resolveCents(input, 'amount', { unit: account.unit });
  if (magnitude === undefined) throw bad('Enter an amount.');

  return {
    account_id: input.accountId,
    transfer_account_id: transferId,
    date: input.date ?? today,
    amount_cents: input.kind === 'spend' ? -magnitude : magnitude,
    store: (input.store ?? '').trim(),
    category_id: categoryId,
    note: (input.note ?? '').trim(),
    kind: input.kind,
  };
}

const transactionFields = {
  kind: z.enum(['spend', 'income', 'transfer']),
  accountId: idField,
  transferAccountId: idField.nullish(),
  date: dateField.optional(),
  ...moneyFields('amount'),
  store: z.string().max(120).optional(),
  categoryId: z.string().max(60).nullish(),
  note: z.string().max(500).optional(),
};
const createTransaction = z.strictObject(transactionFields);
const patchTransaction = z.strictObject(Object.fromEntries(Object.entries(transactionFields).map(([k, v]) => [k, v.optional()])));

// ---- Other request shapes --------------------------------------------------------------

const createAccount = z.strictObject({
  name: z.string().trim().min(1).max(60),
  type: z.enum(['checking', 'savings', 'credit_card', 'cash', 'meal_plan']),
  // New accounts are always in dollars. Swipes are only read, for accounts made before they were removed.
  unit: z.literal('usd').optional(),
  openingDate: dateField.optional(),
  ...moneyFields('opening'),
});
const setBudget = z.strictObject({ categoryId: idField, ...moneyFields('limit') });
const createBill = z.strictObject({ name: z.string().trim().min(1).max(120), dueDate: dateField, accountId: idField.nullish(), ...moneyFields('amount') });
const patchBill = z.strictObject({
  name: z.string().trim().min(1).max(120).optional(), dueDate: dateField.optional(), accountId: idField.nullish(),
  paid: z.boolean().optional(), ...moneyFields('amount'),
});
const recurringName = z.string().trim().min(1).max(120);
const createRecurringBody = z.strictObject({
  name: recurringName, categoryId: z.string().max(60).nullish(), accountId: idField,
  schedule: z.enum(SCHEDULES), startDate: dateField, replacesBillId: idField.nullish(), ...moneyFields('amount'),
});
const patchRecurringBody = z.strictObject({
  name: recurringName.optional(), categoryId: z.string().max(60).nullish(), accountId: idField.optional(), ...moneyFields('amount'),
});
const createIncomeSource = z.strictObject({
  name: z.string().trim().min(1).max(80), categoryId: z.string().max(60).nullish(), accountId: idField.nullish(),
  schedule: z.enum(SCHEDULES), lastPaid: dateField, ...moneyFields('typical'),
});
const createExpectedIncome = z.strictObject({
  date: dateField, accountId: idField.nullish(), categoryId: z.string().max(60).nullish(), note: z.string().max(200).optional(), ...moneyFields('amount'),
});
const createStatement = z.strictObject({ accountId: idField, closeDate: dateField.optional(), dueDate: dateField, ...moneyFields('balance') });
const patchSettings = z.strictObject({
  privateMode: z.boolean().optional(), confirmed: z.boolean().optional(),
  studentName: z.string().trim().max(60).optional(), ...moneyFields('keepAside'),
});
const confirmBody = z.strictObject({ confirm: z.boolean().optional() });
const storeField = z.string().trim().min(1).max(100);
const categorizeBody = z.strictObject({ store: storeField });
const ruleBody = z.strictObject({ store: storeField, categoryId: z.string().max(60) });
const askBody = z.strictObject({ question: z.string().trim().min(1).max(300) });
const explainBody = z.strictObject({ functionName: z.string().max(60), resultText: z.string().min(1).max(600) });
const setupBody = z.strictObject({
  studentName: z.string().trim().max(60).optional(),
  housing: z.enum(['dorm', 'apartment']),
  mealPlan: z.enum(['dollars', 'none']).optional(),
  ...moneyFields('mealPlanBalance'),
  hasCreditCard: z.boolean(),
  ...moneyFields('cardOwed'),
  ...moneyFields('keepAside'), ...moneyFields('checking'), ...moneyFields('cash'), ...moneyFields('savings'),
  income: z.array(z.strictObject({
    source: z.enum(['paycheck', 'family', 'aid-refund']),
    schedule: z.enum([...SCHEDULES, 'none']),
    lastPaid: dateField.optional(),
    ...moneyFields('amount'),
  })).max(5).default([]),
});

const STARTER_BUDGETS = {
  dorm: { groceries: 4000, 'eating-out': 6000, 'coffee-snacks': 3000, 'going-out': 4000, subscriptions: 1500, transport: 2500 },
  apartment: { groceries: 16000, 'eating-out': 8000, 'coffee-snacks': 3000, 'going-out': 4000, subscriptions: 1500, transport: 4000 },
};
const INCOME_NAMES = { paycheck: 'Paycheck', family: 'Money from family', 'aid-refund': 'Financial aid refund' };

// ---- The router ------------------------------------------------------------------------

export function createApi({ db, ai = null, today = () => todayLocal() }) {
  const router = express.Router();

  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  const parse = (schema, body) => schema.parse(body ?? {});
  const one = (sql, ...params) => db.prepare(sql).get(...params);

  router.get('/state', (req, res) => {
    const day = today();
    const settings = typedSettings(db);
    res.json({
      today: day,
      categories,
      accounts: db.prepare('SELECT * FROM accounts ORDER BY rowid').all().map(accountRow),
      balances: balances(db),
      safeToSpend: safeToSpend(db, day),
      nextIncome: nextIncome(db, day),
      budgets: db.prepare(`
        SELECT b.category_id AS categoryId, b.limit_cents AS limitCents,
          COALESCE(-(SELECT SUM(t.amount_cents) FROM transactions t
                     WHERE t.kind = 'spend' AND COALESCE(t.category_id, 'other') = b.category_id AND substr(t.date, 1, 7) = ?
                       AND t.account_id IN (SELECT id FROM accounts WHERE unit = 'usd')), 0) AS spentCents
        FROM budgets b ORDER BY b.category_id
      `).all(monthOf(day)).map((r) => ({ ...r })),
      bills: db.prepare('SELECT * FROM bills ORDER BY due_date, id').all().map(billRow),
      cardStatements: (() => {
        const due = statementAmountsDue(db);
        return db.prepare('SELECT * FROM card_statements ORDER BY due_date, id').all().map((r) => ({ ...statementRow(r), amountDueCents: due.get(r.id) }));
      })(),
      settings,
      setupDone: settings.setupDone,
      ai: ai ? ai.status() : 'off',
    });
  });

  // -- transactions
  router.get('/transactions', (req, res) => {
    const query = z.strictObject({ month: monthField.optional() }).parse(req.query);
    const select = `SELECT t.*, rp.recurring_id AS recurring_id FROM transactions t
      LEFT JOIN recurring_posts rp ON rp.transaction_id = t.id`;
    const rows = query.month
      ? db.prepare(`${select} WHERE substr(t.date, 1, 7) = ? ORDER BY t.date DESC, t.id DESC`).all(query.month)
      : db.prepare(`${select} ORDER BY t.date DESC, t.id DESC`).all();
    res.json(rows.map((r) => ({ ...txRow(r), recurringId: r.recurring_id ?? null })));
  });

  router.post('/transactions', (req, res) => {
    const values = normalizeTransaction(db, parse(createTransaction, req.body), today());
    const id = randomUUID();
    db.prepare(`INSERT INTO transactions (id, account_id, transfer_account_id, date, amount_cents, store, category_id, note, kind)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, values.account_id, values.transfer_account_id, values.date, values.amount_cents, values.store, values.category_id, values.note, values.kind);
    res.status(201).json(txRow(one('SELECT * FROM transactions WHERE id = ?', id)));
  });

  router.patch('/transactions/:id', (req, res) => {
    const existing = one('SELECT * FROM transactions WHERE id = ?', req.params.id);
    if (!existing) throw new HttpError(404, 'That transaction was not found.');
    const patch = parse(patchTransaction, req.body);
    const merged = {
      kind: existing.kind, accountId: existing.account_id, transferAccountId: existing.transfer_account_id,
      date: existing.date, amountCents: Math.abs(existing.amount_cents), store: existing.store,
      categoryId: existing.category_id, note: existing.note,
    };
    if (patch.amount !== undefined || patch.amountCents !== undefined) delete merged.amountCents;
    // An edit that turns the kind into spend or income drops the old second account and category.
    if (patch.kind && patch.kind !== existing.kind) {
      if (patch.kind !== 'transfer') merged.transferAccountId = null;
      if (patch.kind === 'transfer') merged.categoryId = null;
      if (patch.kind !== 'transfer' && !('categoryId' in patch)) merged.categoryId = null;
    }
    const values = normalizeTransaction(db, { ...merged, ...patch }, today());
    db.prepare(`UPDATE transactions SET account_id = ?, transfer_account_id = ?, date = ?, amount_cents = ?, store = ?, category_id = ?, note = ?, kind = ?
                WHERE id = ?`)
      .run(values.account_id, values.transfer_account_id, values.date, values.amount_cents, values.store, values.category_id, values.note, values.kind, req.params.id);
    res.json(txRow(one('SELECT * FROM transactions WHERE id = ?', req.params.id)));
  });

  router.delete('/transactions/:id', (req, res) => {
    const result = db.prepare('DELETE FROM transactions WHERE id = ?').run(req.params.id);
    if (result.changes === 0) throw new HttpError(404, 'That transaction was not found.');
    res.json({ ok: true });
  });

  // -- accounts, budgets, bills, income, statements
  router.post('/accounts', (req, res) => {
    const body = parse(createAccount, req.body);
    const unit = body.unit ?? 'usd';
    let opening = resolveCents(body, 'opening', { unit, positive: false, signed: true }) ?? 0;
    // Typed for a credit card means "what I owe", which the books keep as a negative balance.
    if (body.opening !== undefined && body.type === 'credit_card') opening = -opening;
    const id = randomUUID();
    db.prepare('INSERT INTO accounts (id, name, type, unit, opening_cents, opening_date) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, body.name, body.type, unit, opening, body.openingDate ?? today());
    res.status(201).json(accountRow(one('SELECT * FROM accounts WHERE id = ?', id)));
  });

  router.post('/budgets', (req, res) => {
    const body = parse(setBudget, req.body);
    if (!SPENDING_IDS.has(body.categoryId)) throw bad('Unknown category.');
    const limit = resolveCents(body, 'limit');
    if (limit === undefined) throw bad('Enter a monthly limit.');
    db.prepare('INSERT OR REPLACE INTO budgets (category_id, limit_cents) VALUES (?, ?)').run(body.categoryId, limit);
    res.json({ categoryId: body.categoryId, limitCents: limit });
  });

  router.post('/bills', (req, res) => {
    const body = parse(createBill, req.body);
    if (body.accountId) requireAccount(db, body.accountId);
    const amount = resolveCents(body, 'amount');
    if (amount === undefined) throw bad('Enter an amount.');
    const id = randomUUID();
    db.prepare('INSERT INTO bills (id, name, amount_cents, due_date, account_id, paid) VALUES (?, ?, ?, ?, ?, 0)')
      .run(id, body.name, amount, body.dueDate, body.accountId ?? null);
    res.status(201).json(billRow(one('SELECT * FROM bills WHERE id = ?', id)));
  });

  router.patch('/bills/:id', (req, res) => {
    const existing = one('SELECT * FROM bills WHERE id = ?', req.params.id);
    if (!existing) throw new HttpError(404, 'That bill was not found.');
    const body = parse(patchBill, req.body);
    if (body.accountId) requireAccount(db, body.accountId);
    const amount = resolveCents(body, 'amount') ?? existing.amount_cents;
    db.prepare('UPDATE bills SET name = ?, amount_cents = ?, due_date = ?, account_id = ?, paid = ? WHERE id = ?').run(
      body.name ?? existing.name, amount, body.dueDate ?? existing.due_date,
      body.accountId === undefined ? existing.account_id : body.accountId,
      body.paid === undefined ? existing.paid : (body.paid ? 1 : 0), req.params.id,
    );
    res.json(billRow(one('SELECT * FROM bills WHERE id = ?', req.params.id)));
  });

  // -- recurring items (rent, phone, subscriptions)
  const recurringAccount = (accountId) => {
    const account = requireAccount(db, accountId);
    if (account.unit !== 'usd' || !['checking', 'cash', 'credit_card'].includes(account.type)) {
      throw bad('Repeating bills can come from checking, cash or a credit card.');
    }
  };
  // undefined leaves it alone and null clears it; anything else, '' included, must be a spending category.
  const recurringCategory = (categoryId) => {
    if (categoryId !== undefined && categoryId !== null && !SPENDING_IDS.has(categoryId)) throw bad('Unknown category.');
  };
  const listedRecurring = (id) => listRecurring(db, today()).find((item) => item.id === id);

  router.get('/recurring', (req, res) => res.json(listRecurring(db, today())));

  router.post('/recurring', (req, res) => {
    const body = parse(createRecurringBody, req.body);
    recurringAccount(body.accountId);
    recurringCategory(body.categoryId);
    const amount = resolveCents(body, 'amount');
    if (amount === undefined) throw bad('Enter an amount.');
    if (body.startDate < today()) throw bad('Pick today or a later date. Spendsafe adds it from then on.');
    // The recurring table only holds years 2000–2999 (its start_date CHECK).
    if (body.startDate > '2999-12-31') throw bad('Pick a date before the year 3000.');
    if (body.replacesBillId) {
      const bill = one('SELECT paid, due_date FROM bills WHERE id = ?', body.replacesBillId);
      if (!bill || bill.paid !== 0) throw bad('That bill was not found or is already paid.');
      if (!firstDueBy(body.schedule, body.startDate, bill.due_date)) {
        throw bad("That bill is due before this repeating bill would first be added, so it can't be replaced. Pick an earlier start date, or keep both.");
      }
    }
    let created;
    try {
      created = createRecurring(db, {
        name: body.name, amountCents: amount, categoryId: body.categoryId ?? null,
        accountId: body.accountId, schedule: body.schedule, startDate: body.startDate,
      }, { replacesBillId: body.replacesBillId ?? null });
    } catch (error) {
      if (error instanceof RangeError) throw bad('That bill was not found or is already paid.');
      throw error;
    }
    // The item is saved; if posting fails now, startup or the hourly run adds it later.
    try {
      postDueRecurring(db, today());
    } catch (error) {
      console.error(`Could not add today's repeating bills: ${error.message}`);
    }
    res.status(201).json(listedRecurring(created.id));
  });

  router.patch('/recurring/:id', (req, res) => {
    if (!one('SELECT id FROM recurring WHERE id = ?', req.params.id)) throw new HttpError(404, 'That repeating bill was not found.');
    const body = parse(patchRecurringBody, req.body);
    if (body.accountId !== undefined) recurringAccount(body.accountId);
    recurringCategory(body.categoryId);
    const amount = resolveCents(body, 'amount');
    const updated = updateRecurring(db, req.params.id, {
      name: body.name, amountCents: amount, categoryId: body.categoryId, accountId: body.accountId,
    });
    if (!updated) throw new HttpError(404, 'That repeating bill was not found.');
    res.json(listedRecurring(req.params.id));
  });

  router.delete('/recurring/:id', (req, res) => {
    if (!deleteRecurring(db, req.params.id)) throw new HttpError(404, 'That repeating bill was not found.');
    res.json({ ok: true });
  });

  router.post('/income-sources', (req, res) => {
    const body = parse(createIncomeSource, req.body);
    if (body.accountId) requireAccount(db, body.accountId);
    if (body.categoryId && !INCOME_IDS.has(body.categoryId)) throw bad('Unknown category.');
    const typical = resolveCents(body, 'typical', { positive: false }) ?? 0;
    const id = randomUUID();
    db.prepare('INSERT INTO income_sources (id, name, category_id, account_id, schedule, last_paid, typical_cents) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, body.name, body.categoryId ?? null, body.accountId ?? null, body.schedule, body.lastPaid, typical);
    res.status(201).json({ id });
  });

  router.post('/expected-income', (req, res) => {
    const body = parse(createExpectedIncome, req.body);
    if (body.accountId) requireAccount(db, body.accountId);
    if (body.categoryId && !INCOME_IDS.has(body.categoryId)) throw bad('Unknown category.');
    const amount = resolveCents(body, 'amount');
    if (amount === undefined) throw bad('Enter an amount.');
    const id = randomUUID();
    db.prepare('INSERT INTO expected_income (id, date, amount_cents, account_id, category_id, note) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, body.date, amount, body.accountId ?? null, body.categoryId ?? null, body.note ?? '');
    res.status(201).json({ id });
  });

  router.post('/card-statements', (req, res) => {
    const body = parse(createStatement, req.body);
    const account = requireAccount(db, body.accountId);
    if (account.type !== 'credit_card') throw bad('Statements belong to a credit card.');
    const balance = resolveCents(body, 'balance', { positive: false });
    if (balance === undefined) throw bad('Enter the statement balance.');
    // Never filled in for the student: card payments after this date pay the statement down.
    if (!body.closeDate) throw bad('Enter the closing date from your statement.');
    const result = db.prepare('INSERT INTO card_statements (account_id, close_date, balance_cents, due_date) VALUES (?, ?, ?, ?)')
      .run(body.accountId, body.closeDate, balance, body.dueDate);
    res.status(201).json({ id: Number(result.lastInsertRowid) });
  });

  // -- settings
  router.get('/settings', (req, res) => res.json(typedSettings(db)));

  router.patch('/settings', (req, res) => {
    const body = parse(patchSettings, req.body);
    if (body.privateMode === false && body.confirmed !== true) {
      throw bad('Turning off Private mode needs your OK after you have seen what would be sent.');
    }
    const keepAside = resolveCents(body, 'keepAside', { positive: false });
    inTransaction(db, () => {
      if (body.privateMode !== undefined) saveSetting(db, 'privateMode', body.privateMode);
      if (keepAside !== undefined) saveSetting(db, 'keepAsideCents', keepAside);
      if (body.studentName !== undefined) saveSetting(db, 'studentName', body.studentName);
    });
    res.json(typedSettings(db));
  });

  // -- auto-categorize: a saved rule first, then Claude (store name only), never an error
  router.post('/ai/categorize', async (req, res) => {
    const body = parse(categorizeBody, req.body);
    res.json(await suggestCategory(db, body.store, { provider: ai, privateMode: typedSettings(db).privateMode }));
  });

  router.post('/rules', (req, res) => {
    const body = parse(ruleBody, req.body);
    try {
      learnRule(db, body.store, body.categoryId);
    } catch (error) {
      if (error instanceof RangeError) throw bad(error.message);
      throw error;
    }
    res.status(201).json({ ok: true });
  });

  // -- Ask your money, Explain, and what was sent
  router.post('/ai/ask', async (req, res) => {
    const body = parse(askBody, req.body);
    res.json(await ask(db, body.question, { provider: ai, privateMode: typedSettings(db).privateMode, today: today() }));
  });

  router.post('/ai/explain', async (req, res) => {
    const body = parse(explainBody, req.body);
    res.json(await explain(db, body, { provider: ai, privateMode: typedSettings(db).privateMode }));
  });

  router.get('/ai/log', (req, res) => res.json(listLog(db, 100)));

  // -- first-run setup
  router.post('/setup', (req, res) => {
    const body = parse(setupBody, req.body);
    if (typedSettings(db).setupDone) throw new HttpError(409, 'Setup is already done.');
    for (const source of body.income) {
      if (source.schedule !== 'none' && !source.lastPaid) throw bad('Add the date of your last payday.');
    }
    const day = today();
    inTransaction(db, () => {
      const account = db.prepare('INSERT INTO accounts (id, name, type, unit, opening_cents, opening_date) VALUES (?, ?, ?, ?, ?, ?)');
      account.run('checking', 'Checking', 'checking', 'usd', resolveCents(body, 'checking', { positive: false }) ?? 0, day);
      account.run('savings', 'Savings', 'savings', 'usd', resolveCents(body, 'savings', { positive: false }) ?? 0, day);
      account.run('cash', 'Cash', 'cash', 'usd', resolveCents(body, 'cash', { positive: false }) ?? 0, day);
      // What is owed is typed as a positive amount and kept as a negative balance.
      if (body.hasCreditCard) account.run('card', 'Credit card', 'credit_card', 'usd', -(resolveCents(body, 'cardOwed', { positive: false }) ?? 0), day);
      if (body.housing === 'dorm' && body.mealPlan && body.mealPlan !== 'none') {
        account.run('meals', 'Meal plan', 'meal_plan', 'usd', resolveCents(body, 'mealPlanBalance', { positive: false }) ?? 0, day);
      }

      const source = db.prepare('INSERT INTO income_sources (id, name, category_id, account_id, schedule, last_paid, typical_cents) VALUES (?, ?, ?, ?, ?, ?, ?)');
      for (const s of body.income) {
        if (s.schedule === 'none') continue;
        source.run(`income-${s.source}`, INCOME_NAMES[s.source], s.source, 'checking', s.schedule, s.lastPaid, resolveCents(s, 'amount', { positive: false }) ?? 0);
      }

      const budget = db.prepare('INSERT INTO budgets (category_id, limit_cents) VALUES (?, ?)');
      for (const [categoryId, limit] of Object.entries(STARTER_BUDGETS[body.housing])) budget.run(categoryId, limit);

      saveSetting(db, 'keepAsideCents', resolveCents(body, 'keepAside', { positive: false }) ?? 0);
      if (body.studentName) saveSetting(db, 'studentName', body.studentName);
      saveSetting(db, 'setupDone', true);
    });
    res.json({ ok: true });
  });

  // -- demo, delete, backup, restore
  router.post('/demo/load', (req, res) => {
    const body = parse(confirmBody, req.body);
    if (one('SELECT COUNT(*) AS n FROM accounts').n > 0 && body.confirm !== true) {
      throw new HttpError(409, 'Loading the demo replaces what is on this computer. Confirm to go ahead.');
    }
    loadDemo(db, readDemoFile());
    res.json({ ok: true });
  });

  router.post('/data/delete-all', (req, res) => {
    const body = parse(confirmBody, req.body);
    if (body.confirm !== true) throw bad('Deleting everything needs your confirmation.');
    clearAll(db);
    res.json({ ok: true });
  });

  router.get('/backup', (req, res) => {
    const tables = Object.fromEntries(TABLES.map((t) => [t, db.prepare(`SELECT * FROM ${t}`).all().map((r) => ({ ...r }))]));
    res.set('Content-Disposition', `attachment; filename="spendsafe-backup-${today()}.json"`);
    res.json({ app: 'spendsafe', version: BACKUP_VERSION, exportedAt: new Date().toISOString(), tables });
  });

  router.post('/restore', (req, res) => {
    const notABackup = bad('That file is not a Spendsafe backup, so nothing was changed.');
    const body = req.body;
    if (!body || body.app !== 'spendsafe' || (body.version !== 1 && body.version !== 2) || typeof body.tables !== 'object' || body.tables === null) throw notABackup;
    const rowsOf = {};
    for (const table of TABLES) {
      const rows = body.tables[table];
      if (Array.isArray(rows)) rowsOf[table] = rows;
      else if (body.version === 1 && ADDED_IN_V2.has(table) && rows === undefined) rowsOf[table] = [];
      else throw notABackup;
    }
    // A bad date would restore fine and then break every page, so check them all before changing anything.
    for (const [table, columns] of Object.entries(DATE_COLUMNS)) {
      for (const row of rowsOf[table]) {
        if (typeof row !== 'object' || row === null) throw notABackup;
        for (const column of columns) {
          if (column in row && !(typeof row[column] === 'string' && isRealDate(row[column]))) throw notABackup;
        }
      }
    }
    try {
      inTransaction(db, () => {
        clearAll(db);
        for (const table of TABLES) {
          const columns = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
          for (const row of rowsOf[table]) {
            const keys = Object.keys(row ?? {});
            if (keys.length === 0 || keys.some((k) => !columns.has(k))) throw notABackup;
            db.prepare(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...keys.map((k) => row[k]));
          }
        }
      });
    } catch {
      throw notABackup;
    }
    res.json({ ok: true });
  });

  router.use((req, res) => {
    res.status(404).json({ error: 'There is nothing at that address.' });
  });

  return router;
}

export function errorHandler(error, req, res, next) {
  if (res.headersSent) return next(error);
  if (error instanceof HttpError) return res.status(error.status).json({ error: error.message });
  if (error instanceof ZodError) {
    const message = error.issues.map((i) => (i.path.length ? `${i.path.join('.')}: ` : '') + i.message).join('; ');
    return res.status(400).json({ error: message });
  }
  if (error instanceof AiUnavailableError) return res.status(503).json({ error: 'The AI helper is not available right now. Everything else still works.' });
  if (error instanceof AllowlistError) return res.status(400).json({ error: error.message });
  if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'That request was not valid JSON.' });
  if (error.type === 'entity.too.large') return res.status(413).json({ error: 'That file is too large.' });
  console.error(error);
  return res.status(500).json({ error: 'Something went wrong on this computer. Please try again.' });
}
