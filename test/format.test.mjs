import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMoneyInput, formatMoney, formatMonth, formatDate } from '../src/format.mjs';

test('parseMoneyInput', () => {
  assert.equal(parseMoneyInput('12.5'), 1250);
  assert.equal(parseMoneyInput('$1,200'), 120000);
  assert.throws(() => parseMoneyInput('12.345'), RangeError);
  assert.throws(() => parseMoneyInput('abc'), RangeError);
});

test('parseMoneyInput gives exact cents for the usual ways to type money', () => {
  assert.equal(parseMoneyInput('12'), 1200);
  assert.equal(parseMoneyInput('12.50'), 1250);
  assert.equal(parseMoneyInput('0.07'), 7);
  assert.equal(parseMoneyInput('.99'), 99);
  assert.equal(parseMoneyInput('  $4.25 '), 425);
  assert.equal(parseMoneyInput('1,445.22'), 144522);
  assert.equal(parseMoneyInput('0'), 0);
});

test('parseMoneyInput never goes through a float', () => {
  // 0.1 + 0.2 style traps: 19.99 * 100 is 1998.9999999999998 as a float
  assert.equal(parseMoneyInput('19.99'), 1999);
  assert.equal(parseMoneyInput('1.15'), 115);
  assert.equal(parseMoneyInput('8.2'), 820);
  assert.equal(Number.isInteger(parseMoneyInput('1234567.89')), true);
});

test('parseMoneyInput rejects what it cannot turn into exact cents, with a plain message', () => {
  for (const bad of ['', '   ', '-3', '$-3', '12.', '1e3', '12,34', '1,2000', '$', '.', '1 000', '12.345', 'twelve', '12 dollars', '1000000000', '٣']) {
    assert.throws(() => parseMoneyInput(bad), (error) => error instanceof RangeError && error.message.length > 0, JSON.stringify(bad));
  }
  assert.throws(() => parseMoneyInput(null), RangeError);
  assert.throws(() => parseMoneyInput(12.5), RangeError);
});

test('formatMoney', () => {
  assert.equal(formatMoney(144522), '$1,445.22');
  assert.equal(formatMoney(-3000), '-$30.00');
});

test('formatMoney edge cases', () => {
  assert.equal(formatMoney(0), '$0.00');
  assert.equal(formatMoney(5), '$0.05');
  assert.equal(formatMoney(-5), '-$0.05');
  assert.equal(formatMoney(100000000), '$1,000,000.00');
  assert.equal(formatMoney(99), '$0.99');
  assert.throws(() => formatMoney(12.5), RangeError);
});

test('formatDate', () => {
  assert.equal(formatDate('2026-12-18'), 'December 18, 2026');
  assert.equal(formatDate('2027-01-01'), 'January 1, 2027');
  assert.throws(() => formatDate('2026-02-30'), RangeError);
  assert.throws(() => formatDate('soon'), RangeError);
});

test('formatMonth', () => {
  assert.equal(formatMonth('2026-11'), 'November 2026');
  assert.equal(formatMonth('2027-01'), 'January 2027');
  assert.throws(() => formatMonth('2026-13'), RangeError);
  assert.throws(() => formatMonth('November'), RangeError);
});
