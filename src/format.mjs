// Turning typed money into exact integer cents, and cents into text. No floats anywhere.

import { addDays } from './dates.mjs';

const MAX_DOLLARS = 999999999;
const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const HINT = 'Enter an amount like 12.50.';

/**
 * "12.5" → 1250, "$1,200" → 120000. Anything that is not an exact amount of dollars and
 * cents (more than two decimals, negatives, letters, odd commas) throws a RangeError.
 */
export function parseMoneyInput(text) {
  if (typeof text !== 'string') throw new RangeError(HINT);
  const m = /^\$?((?:\d{1,3}(?:,\d{3})+)|\d*)(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!m) throw new RangeError(text.includes('.') && /\.\d{3,}/.test(text) ? 'Use at most two decimals, like 12.50.' : HINT);
  const whole = m[1].replaceAll(',', '');
  const fraction = m[2] ?? '';
  if (whole === '' && fraction === '') throw new RangeError(HINT);
  const dollars = whole === '' ? 0 : Number(whole);
  if (dollars > MAX_DOLLARS) throw new RangeError('That amount is too large.');
  return dollars * 100 + Number(fraction.padEnd(2, '0') || '0');
}

/** 144522 → "$1,445.22", -3000 → "-$30.00". */
export function formatMoney(cents) {
  if (!Number.isInteger(cents)) throw new RangeError('Money must be a whole number of cents.');
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const dollars = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}$${dollars}.${String(abs % 100).padStart(2, '0')}`;
}

/** "2026-12-18" → "December 18, 2026". */
export function formatDate(date) {
  addDays(date, 0); // throws a RangeError unless this is a real calendar date
  const [year, month, day] = date.split('-');
  return `${MONTH_NAMES[Number(month) - 1]} ${Number(day)}, ${year}`;
}

/** "2026-11" → "November 2026". */
export function formatMonth(month) {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) throw new RangeError(`Not a YYYY-MM month: ${month}`);
  return `${MONTH_NAMES[Number(m[2]) - 1]} ${m[1]}`;
}
