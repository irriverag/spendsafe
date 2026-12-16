// Builds data-demo/demo-semester.json: one made-up fall semester for a first-year
// student living in a dorm with a meal plan. Every name, store and amount is invented.
// Deterministic: the same seed always produces the same file.
//
// Usage: node scripts/make-demo-data.mjs

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(root, 'data-demo', 'demo-semester.json');

const START = '2026-08-17';
const AS_OF = '2026-12-14';

// mulberry32: tiny seeded PRNG so the file is reproducible
function rng(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = rng(20261214);
const pick = (arr) => arr[Math.floor(rand() * arr.length)];
const between = (lo, hi) => Math.round(lo + rand() * (hi - lo)); // cents

// Local calendar dates as YYYY-MM-DD strings; UTC math avoids DST shifts.
const toDate = (s) => new Date(`${s}T00:00:00Z`);
const fmt = (d) => d.toISOString().slice(0, 10);
const addDays = (s, n) => { const d = toDate(s); d.setUTCDate(d.getUTCDate() + n); return fmt(d); };
const dayOfWeek = (s) => toDate(s).getUTCDay(); // 0 = Sunday

const accounts = [
  { id: 'checking', name: 'Checking', type: 'checking' },
  { id: 'savings', name: 'Savings', type: 'savings' },
  { id: 'card', name: 'Student credit card', type: 'credit_card' },
  { id: 'cash', name: 'Cash', type: 'cash' },
  { id: 'dining', name: 'Dining dollars', type: 'meal_plan' },
];

const openingBalances = [
  { accountId: 'checking', amountCents: 42000, date: START },
  { accountId: 'savings', amountCents: 50000, date: START },
  { accountId: 'card', amountCents: 0, date: START },
  { accountId: 'cash', amountCents: 4000, date: START },
  { accountId: 'dining', amountCents: 30000, date: START },
];

const tx = [];
let n = 0;
const add = (t) => tx.push({ id: `demo-${String(++n).padStart(4, '0')}`, note: '', ...t });

// --- Income -------------------------------------------------------------
// Work-study paycheck every other Friday from Aug 28.
const paydays = [];
for (let d = '2026-08-28'; d <= AS_OF; d = addDays(d, 14)) paydays.push(d);
for (const d of paydays) {
  add({ accountId: 'checking', date: d, amountCents: between(24000, 32000), store: 'Campus work-study payroll', categoryId: 'paycheck', kind: 'income' });
}
// Family support on the 1st of each month.
for (const d of ['2026-09-01', '2026-10-01', '2026-11-01', '2026-12-01']) {
  add({ accountId: 'checking', date: d, amountCents: 20000, store: 'Transfer from family', categoryId: 'family', kind: 'income' });
}
// Fall aid refund.
add({ accountId: 'checking', date: '2026-08-28', amountCents: 120000, store: 'University aid refund', categoryId: 'aid-refund', kind: 'income' });

// --- One-off school costs -------------------------------------------------
add({ accountId: 'card', date: '2026-08-19', amountCents: -12850, store: 'Campus Bookstore', categoryId: 'textbooks', kind: 'spend' });
add({ accountId: 'card', date: '2026-08-24', amountCents: -6420, store: 'Campus Bookstore', categoryId: 'textbooks', kind: 'spend', note: 'lab manual + calculator' });
add({ accountId: 'checking', date: '2026-09-03', amountCents: -4500, store: 'Online Course Access', categoryId: 'textbooks', kind: 'spend' });

// --- Monthly bills --------------------------------------------------------
for (const d of ['2026-09-10', '2026-10-10', '2026-11-10', '2026-12-10']) {
  add({ accountId: 'checking', date: d, amountCents: -3500, store: 'Phone Co.', categoryId: 'phone', kind: 'spend' });
}
for (const d of ['2026-09-05', '2026-10-05', '2026-11-05', '2026-12-05']) {
  add({ accountId: 'card', date: d, amountCents: -599, store: 'TuneBox Student', categoryId: 'subscriptions', kind: 'spend' });
}
for (const d of ['2026-09-15', '2026-10-15', '2026-11-15']) {
  add({ accountId: 'card', date: d, amountCents: -799, store: 'StreamFlix', categoryId: 'subscriptions', kind: 'spend' });
}

// --- Everyday spending, day by day -----------------------------------------
const coffee = ['Bean There Coffee', 'Daily Grind Cafe', 'Corner Market'];
const eatingOut = ['Main Street Pizza', 'Taco Shack', 'Noodle House', 'Burger Barn', 'Sub Stop'];
const groceries = ['Corner Market', 'Hilltop Grocery'];
const goingOut = ['Cinema 8', 'Lucky Strike Bowling', 'Downtown Arcade'];
const notes = ['with roommate', 'study group', 'birthday dinner', 'late night', ''];

for (let d = START; d < AS_OF; d = addDays(d, 1)) {
  const dow = dayOfWeek(d);
  const payMethod = () => (rand() < 0.45 ? 'card' : 'checking');

  if (rand() < 0.45) add({ accountId: payMethod(), date: d, amountCents: -between(425, 725), store: pick(coffee), categoryId: 'coffee-snacks', kind: 'spend' });
  if (rand() < 0.22) add({ accountId: 'dining', date: d, amountCents: -between(600, 950), store: 'Dining Hall Cafe', categoryId: 'eating-out', kind: 'spend' });
  if (rand() < (dow === 5 || dow === 6 ? 0.55 : 0.2)) add({ accountId: payMethod(), date: d, amountCents: -between(900, 1850), store: pick(eatingOut), categoryId: 'eating-out', kind: 'spend', note: rand() < 0.3 ? pick(notes) : '' });
  if (dow === 0) add({ accountId: payMethod(), date: d, amountCents: -between(2400, 5600), store: pick(groceries), categoryId: 'groceries', kind: 'spend' });
  if (dow === 6 && rand() < 0.4) add({ accountId: 'card', date: d, amountCents: -between(1200, 2800), store: pick(goingOut), categoryId: 'going-out', kind: 'spend' });
  if (rand() < 0.05) add({ accountId: 'checking', date: d, amountCents: -between(800, 2200), store: 'RideShare', categoryId: 'transport', kind: 'spend' });
  if (rand() < 0.03) add({ accountId: 'cash', date: d, amountCents: -between(300, 1200), store: 'Farmers Market', categoryId: 'groceries', kind: 'spend' });
}
add({ accountId: 'card', date: '2026-09-20', amountCents: -4299, store: 'Thread & Co', categoryId: 'clothing', kind: 'spend' });
add({ accountId: 'card', date: '2026-10-18', amountCents: -5999, store: 'Game Vault', categoryId: 'entertainment', kind: 'spend' });
add({ accountId: 'checking', date: '2026-10-02', amountCents: -1875, store: 'Pharmacy Plus', categoryId: 'health', kind: 'spend' });
add({ accountId: 'checking', date: '2026-11-14', amountCents: -2240, store: 'Pharmacy Plus', categoryId: 'personal-care', kind: 'spend' });
add({ accountId: 'card', date: '2026-12-03', amountCents: -3500, store: 'Gift Shop on Main', categoryId: 'gifts', kind: 'spend', note: 'mom birthday' });

// --- Card statements and payments -------------------------------------------
// Statements close on the 28th; payment is due on the 25th of the next month.
// Each due date gets a transfer from checking that pays the statement in full.
const closes = ['2026-08-28', '2026-09-28', '2026-10-28', '2026-11-28'];
const cardSpendBetween = (from, to) => tx
  .filter((t) => t.accountId === 'card' && t.kind === 'spend' && t.date > from && t.date <= to)
  .reduce((s, t) => s - t.amountCents, 0);
const statements = [];
let prev = '2000-01-01';
for (const close of closes) {
  const balance = cardSpendBetween(prev, close);
  const c = toDate(close);
  const due = fmt(new Date(Date.UTC(c.getUTCFullYear(), c.getUTCMonth() + 1, 25))); // 25th of next month
  statements.push({ accountId: 'card', closeDate: close, balanceCents: balance, dueDate: due });
  if (due <= AS_OF) {
    add({ accountId: 'checking', transferAccountId: 'card', date: due, amountCents: balance, store: 'Card payment', categoryId: null, kind: 'transfer' });
  }
  prev = close;
}
// Most of the aid refund goes to savings, plus one small transfer later.
add({ accountId: 'checking', transferAccountId: 'savings', date: '2026-08-29', amountCents: 80000, store: 'Move to savings', categoryId: null, kind: 'transfer' });
add({ accountId: 'checking', transferAccountId: 'savings', date: '2026-09-29', amountCents: 10000, store: 'Move to savings', categoryId: null, kind: 'transfer' });
add({ accountId: 'checking', date: '2026-11-20', amountCents: -18400, store: 'Greyline Bus', categoryId: 'transport', kind: 'spend', note: 'Thanksgiving trip home' });

tx.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id < b.id ? -1 : 1));

// --- Balances, for a sanity check -------------------------------------------
const balances = Object.fromEntries(openingBalances.map((o) => [o.accountId, o.amountCents]));
for (const t of tx) {
  if (t.kind === 'transfer') {
    balances[t.accountId] -= t.amountCents;
    balances[t.transferAccountId] += t.amountCents;
  } else {
    balances[t.accountId] += t.amountCents;
  }
}

const demo = {
  version: 1,
  description: 'Made-up fall semester for the Spendsafe demo. No real person, account or bank data.',
  asOf: AS_OF,
  student: { name: 'Jordan (demo)' },
  settings: { keepAsideCents: 5000, privateMode: true, setupDone: true },
  accounts,
  openingBalances,
  incomeSources: [
    { id: 'work-study', name: 'Work-study job', categoryId: 'paycheck', accountId: 'checking', schedule: 'biweekly', lastPaid: paydays.filter((d) => d <= AS_OF).at(-1), typicalAmountCents: 28000 },
    { id: 'family', name: 'Money from family', categoryId: 'family', accountId: 'checking', schedule: 'monthly', lastPaid: '2026-12-01', typicalAmountCents: 20000 },
  ],
  expectedIncome: [
    { id: 'spring-refund', date: '2027-01-12', amountCents: 120000, accountId: 'checking', categoryId: 'aid-refund', note: 'Spring aid refund' },
  ],
  bills: [
    { id: 'bus-home', name: 'Bus ticket home for break', amountCents: 4500, dueDate: '2026-12-17', accountId: 'checking' },
    { id: 'phone-jan', name: 'Phone bill', amountCents: 3500, dueDate: '2027-01-10', accountId: 'checking' },
  ],
  // Spend only, so amounts are negative, as in transactions. Both start after every pinned demo
  // date, so they post nothing and count as no bill until January. The Phone bill above stays a
  // hand-entered bill, so the "replace this bill?" question can be tried.
  recurring: [
    { id: 'tunebox', name: 'TuneBox Student', amountCents: -599, categoryId: 'subscriptions', accountId: 'card', schedule: 'monthly', startDate: '2027-01-05' },
    { id: 'gym', name: 'Campus gym', amountCents: -2000, categoryId: 'health', accountId: 'checking', schedule: 'monthly', startDate: '2027-01-02' },
  ],
  cardStatements: statements,
  budgets: [
    { categoryId: 'groceries', limitCents: 16000 },
    { categoryId: 'eating-out', limitCents: 14000 },
    { categoryId: 'coffee-snacks', limitCents: 6000 },
    { categoryId: 'going-out', limitCents: 5000 },
    { categoryId: 'subscriptions', limitCents: 1500 },
    { categoryId: 'transport', limitCents: 4000 },
  ],
  transactions: tx,
};

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(demo, null, 2) + '\n');

const usd = (c) => `$${(c / 100).toFixed(2)}`;
console.log(`Wrote ${tx.length} transactions to ${OUT}`);
for (const [id, c] of Object.entries(balances)) console.log(`  ${id.padEnd(9)} ${usd(c)}`);
console.log('  statements:', statements.map((s) => `${s.closeDate} ${usd(s.balanceCents)} due ${s.dueDate}`).join('; '));
