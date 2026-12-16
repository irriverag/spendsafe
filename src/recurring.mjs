// Recurring items: rent, phone, subscriptions. Spend only, stored negative like transactions.
// Each (item, due date) is posted as a spend transaction exactly once: the recurring_posts
// primary key makes that hold even when posting runs twice. Until it posts, a due date on a
// checking or cash item is projected as a bill (see billsDue in money.mjs).

import { randomUUID } from 'node:crypto';
import { inTransaction } from './db.mjs';
import { addDays, dueDatesBetween } from './dates.mjs';

const SELECT_ITEM = 'SELECT id, name, amount_cents, category_id, account_id, schedule, start_date FROM recurring';
const SEARCH_WINDOW_DAYS = 366;

function checkAmount(amountCents) {
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
    throw new RangeError('The amount must be a whole number of cents above zero.');
  }
}

const postedDates = (db, id) =>
  new Set(db.prepare('SELECT due_date FROM recurring_posts WHERE recurring_id = ?').all(id).map((r) => r.due_date));

/** The first due date on or after `from` that has no post. Searches a year at a time; posts are finite, so it ends. */
function nextUnposted(db, row, from) {
  const posted = postedDates(db, row.id);
  let low = row.start_date > from ? row.start_date : from;
  for (;;) {
    const through = addDays(low, SEARCH_WINDOW_DAYS - 1);
    const found = dueDatesBetween(row.schedule, row.start_date, low, through).find((d) => !posted.has(d));
    if (found) return found;
    low = addDays(through, 1);
  }
}

function toItem(db, row, nextFrom) {
  return {
    id: row.id,
    name: row.name,
    amountCents: row.amount_cents,
    categoryId: row.category_id,
    accountId: row.account_id,
    schedule: row.schedule,
    startDate: row.start_date,
    nextDueDate: nextUnposted(db, row, nextFrom ?? row.start_date),
  };
}

/**
 * True when an item with this schedule and start date first falls due on or before `date`.
 * Not the same as startDate <= date: twice a month only falls on the 1st and 15th.
 */
export function firstDueBy(schedule, startDate, date) {
  return dueDatesBetween(schedule, startDate, startDate, date).length > 0;
}

const getRow = (db, id) => db.prepare(`${SELECT_ITEM} WHERE id = ?`).get(id);

/**
 * Adds an item. `amountCents` is the positive amount; it is stored negative.
 * With `replacesBillId`, that unpaid bill is deleted in the same transaction; it must not be due
 * before `startDate` (start date <= the bill's due date).
 */
export function createRecurring(db, { name, amountCents, categoryId = null, accountId, schedule, startDate }, { replacesBillId = null } = {}) {
  checkAmount(amountCents);
  const id = randomUUID();
  return inTransaction(db, () => {
    if (replacesBillId !== null) {
      const bill = db.prepare('SELECT paid, due_date FROM bills WHERE id = ?').get(replacesBillId);
      if (!bill) throw new RangeError('That bill does not exist.');
      if (bill.paid !== 0) throw new RangeError('That bill is already paid.');
      // The item must first fall due by the bill's due date, or the bill's money would go uncounted.
      if (!firstDueBy(schedule, startDate, bill.due_date)) throw new RangeError('That bill is due before this repeating bill would first be added.');
    }
    db.prepare('INSERT INTO recurring (id, name, amount_cents, category_id, account_id, schedule, start_date) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, name, -amountCents, categoryId, accountId, schedule, startDate);
    if (replacesBillId !== null) db.prepare('DELETE FROM bills WHERE id = ?').run(replacesBillId);
    return toItem(db, getRow(db, id));
  });
}

/**
 * Edits name, amount (positive), category and account. A key left out stays as it is;
 * categoryId null clears the category. Schedule and start date can't change here.
 * Transactions already posted keep their old values. Returns null when the item doesn't exist.
 */
export function updateRecurring(db, id, changes = {}) {
  const { name, amountCents, categoryId, accountId } = changes;
  if (amountCents !== undefined) checkAmount(amountCents);
  return inTransaction(db, () => {
    const row = getRow(db, id);
    if (!row) return null;
    db.prepare('UPDATE recurring SET name = ?, amount_cents = ?, category_id = ?, account_id = ? WHERE id = ?').run(
      name === undefined ? row.name : name,
      amountCents === undefined ? row.amount_cents : -amountCents,
      categoryId === undefined ? row.category_id : categoryId,
      accountId === undefined ? row.account_id : accountId,
      id,
    );
    return toItem(db, getRow(db, id));
  });
}

/** Deletes an item and its posts. The transactions it already posted stay. */
export function deleteRecurring(db, id) {
  return db.prepare('DELETE FROM recurring WHERE id = ?').run(id).changes > 0;
}

/** Every item, by name, each with its next due date on or after today that hasn't posted. */
export function listRecurring(db, today) {
  return db.prepare(`${SELECT_ITEM} ORDER BY name, id`).all().map((row) => toItem(db, row, today));
}

/**
 * Posts every due date from each item's start date through today that has no post yet,
 * as a spend transaction on the item's account. Safe to run any number of times.
 * Returns how many transactions it created.
 */
export function postDueRecurring(db, today) {
  return inTransaction(db, () => {
    const claim = db.prepare('INSERT OR IGNORE INTO recurring_posts (recurring_id, due_date, transaction_id) VALUES (?, ?, NULL)');
    const insertTx = db.prepare(`INSERT INTO transactions (id, account_id, transfer_account_id, date, amount_cents, store, category_id, note, kind)
      VALUES (?, ?, NULL, ?, ?, ?, ?, '', 'spend')`);
    const link = db.prepare('UPDATE recurring_posts SET transaction_id = ? WHERE recurring_id = ? AND due_date = ?');
    let created = 0;
    for (const item of db.prepare(`${SELECT_ITEM} ORDER BY start_date, id`).all()) {
      for (const dueDate of dueDatesBetween(item.schedule, item.start_date, item.start_date, today)) {
        if (claim.run(item.id, dueDate).changes !== 1) continue;
        const txId = randomUUID();
        insertTx.run(txId, item.account_id, dueDate, item.amount_cents, item.name, item.category_id);
        link.run(txId, item.id, dueDate);
        created++;
      }
    }
    return created;
  });
}

/**
 * Due dates d with from <= d < before that have no post, for items on a dollar checking or cash
 * account, soonest first. With `from` null each item counts from its start date.
 * Amounts are positive, the same as bills.
 */
export function unpostedRecurringDue(db, from, before) {
  const items = db.prepare(`
    SELECT r.id, r.name, r.amount_cents, r.schedule, r.start_date FROM recurring r JOIN accounts a ON a.id = r.account_id
    WHERE a.unit = 'usd' AND a.type IN ('checking', 'cash')
  `).all();
  // With no items, never read `before`: a student with no repeating bills must not be affected by it.
  if (items.length === 0) return [];
  const through = addDays(before, -1);
  const out = [];
  for (const item of items) {
    const posted = postedDates(db, item.id);
    for (const dueDate of dueDatesBetween(item.schedule, item.start_date, from ?? item.start_date, through)) {
      if (!posted.has(dueDate)) out.push({ name: item.name, amountCents: -item.amount_cents, dueDate });
    }
  }
  out.sort((a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return out;
}
