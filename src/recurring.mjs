import { nanoid } from 'nanoid';

function plain(db, row) {
  return { ...row, amountCents: Math.abs(row.amount_cents) };
}

function toDb(recurring) {
  return {
    ...recurring,
    amount_cents: recurring.amountCents,
    day_of_month: recurring.dayOfMonth
  };
}

export function listRecurring(db) {
  return db.prepare('SELECT id, name, amount_cents, category_id, account_id, schedule, kind, day_of_month FROM recurring ORDER BY name').all().map((r) => plain(db, r));
}

export function getRecurring(db, id) {
  const row = db.prepare('SELECT id, name, amount_cents, category_id, account_id, schedule, kind, day_of_month FROM recurring WHERE id = ?').get(id);
  return row ? plain(db, row) : undefined;
}

export function createRecurring(db, recurring) {
  const row = toDb(recurring);
  const id = nanoid();
  db.prepare('INSERT INTO recurring (id, name, amount_cents, category_id, account_id, schedule, kind, day_of_month) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, row.name, row.amount_cents, row.category_id, row.account_id, row.schedule, row.kind, row.day_of_month);
  return { id, ...recurring };
}

export function deleteRecurring(db, id) {
  db.prepare('DELETE FROM recurring WHERE id = ?').run(id);
}
