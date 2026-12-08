// Turns a query result into the sentence the student reads. Every number in the sentence comes
// from the result (and so from local code); the wording comes from config/ask-functions.json.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatDate, formatMoney, formatMonth } from './format.mjs';
import { QueryError } from './queries.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (...parts) => JSON.parse(readFileSync(join(ROOT, ...parts), 'utf8'));
const FUNCTIONS = new Map(readJson('config', 'ask-functions.json').functions.map((f) => [f.name, f]));
const CATEGORY_NAMES = new Map(readJson('config', 'categories.json').spending.map((c) => [c.id, c.name]));
CATEGORY_NAMES.set('all', 'All spending');

const categoryName = (id) => CATEGORY_NAMES.get(id) ?? id;
const shortDate = (date) => formatDate(date).replace(/, \d{4}$/, '');
const signed = (cents) => (cents > 0 ? `+${formatMoney(cents)}` : formatMoney(cents));
const joinNames = (names) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/**
 * Fills {placeholders}. A category name is lowercase in the middle of a sentence and keeps its
 * capital where it starts one. A placeholder with no value is a bug, so it throws.
 */
function fill(template, values) {
  return template.replace(/\{(\w+)\}/g, (match, key, offset, whole) => {
    if (!(key in values) || values[key] === undefined) throw new Error(`Template placeholder ${match} has no value`);
    const value = String(values[key]);
    if (key === 'categoryName') {
      const startsSentence = offset === 0 || whole.slice(offset - 2, offset) === '. ';
      return startsSentence ? value : value.toLowerCase();
    }
    return value;
  });
}

const BUILDERS = {
  spendingByCategory(def, r) {
    const values = { total: formatMoney(r.totalCents), categoryName: categoryName(r.category), month: formatMonth(r.month) };
    return fill(r.totalCents === 0 ? def.emptyTemplate : def.template, values);
  },

  spendingByMonth(def, r) {
    if (r.totalCents === 0 || r.top.length === 0) return fill(def.emptyTemplate, { month: formatMonth(r.month) });
    const values = { total: formatMoney(r.totalCents), month: formatMonth(r.month) };
    r.top.forEach((t, i) => { values[`top${i + 1}`] = categoryName(t.category).toLowerCase(); });
    const names = r.top.map((t, i) => `{top${i + 1}}`);
    const template = def.template.replace('{top1}, {top2} and {top3}', joinNames(names));
    return fill(template, values);
  },

  compareMonths(def, r) {
    const values = {
      categoryName: categoryName(r.category), monthA: formatMonth(r.monthA), monthB: formatMonth(r.monthB),
      totalA: formatMoney(r.totalACents), totalB: formatMoney(r.totalBCents), difference: signed(r.differenceCents),
    };
    return fill(r.totalACents === 0 && r.totalBCents === 0 ? def.emptyTemplate : def.template, values);
  },

  topStores(def, r) {
    if (r.stores.length === 0) return fill(def.emptyTemplate, { month: formatMonth(r.month) });
    const storeList = r.stores.map((s) => `${s.store} (${formatMoney(s.totalCents)})`).join(', ');
    return fill(def.template, { month: formatMonth(r.month), storeList });
  },

  budgetStatus(def, r) {
    if (r.items.length === 0) {
      const name = r.category && r.category !== 'all' ? categoryName(r.category) : 'any category';
      return fill(def.emptyTemplate, { categoryName: name });
    }
    return r.items.map((item) => {
      const over = item.spentCents - item.limitCents;
      return fill(over > 0 ? def.overTemplate : def.template, {
        categoryName: categoryName(item.category), spent: formatMoney(item.spentCents), limit: formatMoney(item.limitCents),
        month: formatMonth(r.month), remaining: formatMoney(item.limitCents - item.spentCents), over: formatMoney(over),
      });
    }).join(' ');
  },

  safeToSpend(def, r) {
    const values = { amount: formatMoney(r.amountCents), horizonDate: formatDate(r.horizonDate), shortfall: formatMoney(-r.amountCents) };
    if (r.amountCents < 0) return fill(def.negativeTemplate, values);
    return fill(r.noIncomeExpected ? def.noIncomeTemplate : def.template, values);
  },

  upcomingBills(def, r) {
    // "1 days" reads badly; the shared template says days, so fix the one case here.
    const singular = (template) => (r.days === 1 ? template.replace('{days} days', '{days} day') : template);
    if (r.bills.length === 0) return fill(singular(def.emptyTemplate), { days: r.days });
    const billList = r.bills.map((b) => `${b.name} (${formatMoney(b.amountCents)} on ${shortDate(b.dueDate)})`).join(', ');
    return fill(singular(def.template), { days: r.days, billList, total: formatMoney(r.totalCents) });
  },

  incomeByMonth(def, r) {
    if (r.totalCents === 0) return fill(def.emptyTemplate, { month: formatMonth(r.month) });
    const sourceList = r.sources.map((s) => `${s.name} (${formatMoney(s.totalCents)})`).join(', ');
    return fill(def.template, { total: formatMoney(r.totalCents), month: formatMonth(r.month), sourceList });
  },
};

export function fillTemplate(name, result) {
  const def = typeof name === 'string' ? FUNCTIONS.get(name) : undefined;
  if (!def || !BUILDERS[name]) throw new QueryError(`Unknown function: ${String(name).slice(0, 60)}`);
  return BUILDERS[name](def, result);
}
