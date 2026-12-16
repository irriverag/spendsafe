import { test } from 'node:test';
import assert from 'node:assert/strict';
import { todayLocal, addDays, monthOf, nextScheduledDate, dueDatesBetween } from '../src/dates.mjs';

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

test('dueDatesBetween weekly and biweekly step from the start date', () => {
  assert.deepEqual(dueDatesBetween('weekly', '2026-12-03', '2026-12-01', '2026-12-24'), ['2026-12-03', '2026-12-10', '2026-12-17', '2026-12-24']);
  assert.deepEqual(dueDatesBetween('biweekly', '2026-12-04', '2026-12-05', '2027-01-15'), ['2026-12-18', '2027-01-01', '2027-01-15']);
});
test('dueDatesBetween semimonthly is the 1st and 15th on or after the start', () => {
  assert.deepEqual(dueDatesBetween('semimonthly', '2026-12-10', '2026-12-01', '2027-01-31'), ['2026-12-15', '2027-01-01', '2027-01-15']);
});
test('dueDatesBetween monthly clamps without drifting', () => {
  assert.deepEqual(dueDatesBetween('monthly', '2026-01-31', '2026-01-01', '2026-04-30'), ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
  assert.deepEqual(dueDatesBetween('monthly', '2027-12-30', '2028-02-01', '2028-03-31'), ['2028-02-29', '2028-03-30']);
});
test('dueDatesBetween never returns a date before the start, and is empty for an empty range', () => {
  assert.deepEqual(dueDatesBetween('monthly', '2027-01-10', '2026-12-01', '2027-01-09'), []);
  assert.deepEqual(dueDatesBetween('weekly', '2026-12-03', '2026-12-20', '2026-12-19'), []);
  assert.deepEqual(dueDatesBetween('monthly', '2026-12-10', '2026-12-10', '2026-12-10'), ['2026-12-10']);
});
test('dueDatesBetween rejects unknown schedules and impossible dates', () => {
  assert.throws(() => dueDatesBetween('yearly', '2026-12-01', '2026-12-01', '2026-12-31'), RangeError);
  assert.throws(() => dueDatesBetween('monthly', '2026-02-30', '2026-03-01', '2026-03-31'), RangeError);
});

test('dueDatesBetween weekly crosses the new year', () => {
  assert.deepEqual(dueDatesBetween('weekly', '2026-12-24', '2026-12-20', '2027-01-14'), ['2026-12-24', '2026-12-31', '2027-01-07', '2027-01-14']);
});
test('dueDatesBetween includes a due date on from and on through', () => {
  assert.deepEqual(dueDatesBetween('weekly', '2026-12-03', '2026-12-10', '2026-12-17'), ['2026-12-10', '2026-12-17']);
  assert.deepEqual(dueDatesBetween('monthly', '2026-12-31', '2026-12-01', '2026-12-31'), ['2026-12-31']);
});
test('dueDatesBetween jumps over a long gap since the start', () => {
  assert.deepEqual(dueDatesBetween('weekly', '2026-01-01', '2026-12-20', '2026-12-31'), ['2026-12-24', '2026-12-31']);
  assert.deepEqual(dueDatesBetween('biweekly', '2026-12-04', '2027-03-01', '2027-03-31'), ['2027-03-12', '2027-03-26']);
  assert.deepEqual(dueDatesBetween('monthly', '2026-01-31', '2030-02-01', '2030-02-28'), ['2030-02-28']);
});
test('dueDatesBetween monthly from the 29th and 30th, in leap and common years', () => {
  assert.deepEqual(dueDatesBetween('monthly', '2028-02-29', '2028-02-01', '2028-05-31'), ['2028-02-29', '2028-03-29', '2028-04-29', '2028-05-29']);
  assert.deepEqual(dueDatesBetween('monthly', '2028-02-29', '2029-02-01', '2029-03-31'), ['2029-02-28', '2029-03-29']);
  assert.deepEqual(dueDatesBetween('monthly', '2027-01-29', '2027-01-01', '2027-03-31'), ['2027-01-29', '2027-02-28', '2027-03-29']);
  assert.deepEqual(dueDatesBetween('monthly', '2027-01-30', '2027-01-01', '2027-03-31'), ['2027-01-30', '2027-02-28', '2027-03-30']);
});
test('dueDatesBetween monthly skips a due day before from and rolls into the next year', () => {
  assert.deepEqual(dueDatesBetween('monthly', '2026-11-15', '2026-12-20', '2027-02-14'), ['2027-01-15']);
});
test('dueDatesBetween semimonthly with a start on the 1st, 15th or 16th', () => {
  assert.deepEqual(dueDatesBetween('semimonthly', '2026-12-15', '2026-12-01', '2027-01-01'), ['2026-12-15', '2027-01-01']);
  assert.deepEqual(dueDatesBetween('semimonthly', '2026-12-16', '2026-12-01', '2027-01-20'), ['2027-01-01', '2027-01-15']);
  assert.deepEqual(dueDatesBetween('semimonthly', '2027-02-01', '2027-01-01', '2027-02-28'), ['2027-02-01', '2027-02-15']);
});
test('dueDatesBetween semimonthly respects from and through inside a month', () => {
  assert.deepEqual(dueDatesBetween('semimonthly', '2026-12-01', '2027-01-02', '2027-01-15'), ['2027-01-15']);
  assert.deepEqual(dueDatesBetween('semimonthly', '2026-12-01', '2027-01-02', '2027-01-14'), []);
});
test('dueDatesBetween over back-to-back ranges gives each date once', () => {
  const whole = dueDatesBetween('monthly', '2026-01-31', '2026-01-01', '2026-04-30');
  const parts = [
    ...dueDatesBetween('monthly', '2026-01-31', '2026-01-01', '2026-02-28'),
    ...dueDatesBetween('monthly', '2026-01-31', '2026-03-01', '2026-04-30'),
  ];
  assert.deepEqual(parts, whole);
  assert.deepEqual(dueDatesBetween('monthly', '2026-01-31', '2026-01-01', '2026-04-30'), whole);
});
test('dueDatesBetween checks every argument even when the range is empty', () => {
  assert.throws(() => dueDatesBetween('yearly', '2026-12-01', '2026-12-20', '2026-12-19'), RangeError);
  assert.throws(() => dueDatesBetween('weekly', '2026-02-30', '2026-12-20', '2026-12-19'), RangeError);
  assert.throws(() => dueDatesBetween('weekly', '2026-12-01', '2026-02-30', '2026-12-31'), RangeError);
  assert.throws(() => dueDatesBetween('weekly', '2026-12-01', '2026-12-01', '2026-02-30'), RangeError);
  assert.throws(() => dueDatesBetween('weekly', '12/14/2026', '2026-12-01', '2026-12-31'), RangeError);
});
test('dueDatesBetween rejects names inherited from Object', () => {
  assert.throws(() => dueDatesBetween('constructor', '2026-12-01', '2026-12-01', '2026-12-31'), RangeError);
  assert.throws(() => dueDatesBetween('toString', '2026-12-01', '2026-12-01', '2026-12-31'), RangeError);
});
