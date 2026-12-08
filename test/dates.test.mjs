import { test } from 'node:test';
import assert from 'node:assert/strict';
import { todayLocal, addDays, monthOf, nextScheduledDate } from '../src/dates.mjs';

test('todayLocal uses the local calendar date', () => {
  assert.equal(todayLocal(new Date(2026, 11, 14, 23, 30)), '2026-12-14');
});
test('todayLocal at just after midnight is still the local day', () => {
  assert.equal(todayLocal(new Date(2026, 0, 1, 0, 5)), '2026-01-01');
});

test('addDays crosses month, year and leap-day boundaries', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2028-02-28', 1), '2028-02-29');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(addDays('2026-12-14', 0), '2026-12-14');
});
test('addDays is not shifted by daylight saving changes', () => {
  assert.equal(addDays('2026-03-07', 1), '2026-03-08');
  assert.equal(addDays('2026-03-08', 1), '2026-03-09');
  assert.equal(addDays('2026-11-01', 1), '2026-11-02');
});
test('addDays rejects text that is not a calendar date', () => {
  assert.throws(() => addDays('2026-02-30', 1), RangeError);
  assert.throws(() => addDays('12/14/2026', 1), RangeError);
});

test('monthOf', () => assert.equal(monthOf('2026-12-14'), '2026-12'));

test('biweekly', () => assert.equal(nextScheduledDate('biweekly', '2026-12-04', '2026-12-14'), '2026-12-18'));
test('biweekly skips past paydays', () => assert.equal(nextScheduledDate('biweekly', '2026-12-04', '2026-12-19'), '2027-01-01'));
test('biweekly is strictly after the given day', () => assert.equal(nextScheduledDate('biweekly', '2026-12-04', '2026-12-18'), '2027-01-01'));
test('semimonthly is the 1st and 15th', () => {
  assert.equal(nextScheduledDate('semimonthly', '2026-12-01', '2026-12-03'), '2026-12-15');
  assert.equal(nextScheduledDate('semimonthly', '2026-12-15', '2026-12-15'), '2027-01-01');
});
test('semimonthly on the 1st goes to the 15th', () => {
  assert.equal(nextScheduledDate('semimonthly', '2026-11-15', '2026-12-01'), '2026-12-15');
});
test('monthly clamps to the last day', () => assert.equal(nextScheduledDate('monthly', '2026-01-31', '2026-02-01'), '2026-02-28'));
test('monthly goes back to the original day when the month is long enough', () => {
  assert.equal(nextScheduledDate('monthly', '2026-01-31', '2026-02-28'), '2026-03-31');
});
test('monthly rolls into the next year', () => assert.equal(nextScheduledDate('monthly', '2026-12-15', '2026-12-15'), '2027-01-15'));
test('weekly', () => assert.equal(nextScheduledDate('weekly', '2026-12-11', '2026-12-14'), '2026-12-18'));
test('an unknown schedule is rejected', () => assert.throws(() => nextScheduledDate('daily', '2026-12-11', '2026-12-14'), RangeError));
