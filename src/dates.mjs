// Local calendar dates as 'YYYY-MM-DD' strings and months as 'YYYY-MM'.
// All date math runs on Date.UTC values built from the string parts, so
// daylight saving time and the machine's time zone can never shift a day.

const DAY_MS = 86400000;
const SCHEDULE_STEP_DAYS = { weekly: 7, biweekly: 14 };

const pad = (n) => String(n).padStart(2, '0');

function parse(date) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) throw new RangeError(`Not a YYYY-MM-DD date: ${date}`);
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    throw new RangeError(`Not a real calendar date: ${date}`);
  }
  return { year, month, day, ms: check.getTime() };
}

const format = (year, month, day) => `${String(year).padStart(4, '0')}-${pad(month)}-${pad(day)}`;
const formatMs = (ms) => {
  const d = new Date(ms);
  return format(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
};
const daysInMonth = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/** Today's date on the wall clock of this machine (not UTC). */
export function todayLocal(now = new Date()) {
  return format(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

export function addDays(date, n) {
  return formatMs(parse(date).ms + n * DAY_MS);
}

export function monthOf(date) {
  parse(date);
  return date.slice(0, 7);
}

/**
 * The first payday strictly after `after`.
 * weekly / biweekly count in 7 or 14 days from lastPaid; semimonthly is the 1st and 15th;
 * monthly is the same day of the month as lastPaid, clamped to the month's last day.
 */
export function nextScheduledDate(schedule, lastPaid, after) {
  const last = parse(lastPaid);
  const from = parse(after);

  if (schedule in SCHEDULE_STEP_DAYS) {
    const step = SCHEDULE_STEP_DAYS[schedule];
    const days = Math.round((from.ms - last.ms) / DAY_MS);
    const k = days < 0 ? 0 : Math.floor(days / step) + 1;
    return formatMs(last.ms + k * step * DAY_MS);
  }

  if (schedule === 'semimonthly') {
    if (from.day < 15) return format(from.year, from.month, 15);
    const next = new Date(Date.UTC(from.year, from.month, 1));
    return format(next.getUTCFullYear(), next.getUTCMonth() + 1, 1);
  }

  if (schedule === 'monthly') {
    const monthsSinceLast = (from.year - last.year) * 12 + (from.month - last.month);
    for (let i = Math.max(0, monthsSinceLast); ; i++) {
      const index = last.month - 1 + i;
      const year = last.year + Math.floor(index / 12);
      const month = (index % 12) + 1;
      const candidate = format(year, month, Math.min(last.day, daysInMonth(year, month)));
      if (candidate > after) return candidate;
    }
  }

  throw new RangeError(`Unknown schedule: ${schedule}`);
}

const SCHEDULES = ['weekly', 'biweekly', 'semimonthly', 'monthly'];

/**
 * Every due date d of a schedule with d >= startDate and from <= d <= through
 * (both ends included), oldest first. [] when through < from.
 * weekly / biweekly step 7 or 14 days from startDate; semimonthly is the 1st and 15th;
 * monthly is startDate's day of the month, clamped to each month's last day and always
 * measured from startDate, so a 31st start goes Jan 31, Feb 28, Mar 31.
 */
export function dueDatesBetween(schedule, startDate, from, through) {
  const start = parse(startDate);
  parse(from);
  const end = parse(through);
  if (!SCHEDULES.includes(schedule)) throw new RangeError(`Unknown schedule: ${schedule}`);

  const out = [];
  const lowest = startDate > from ? startDate : from;
  if (lowest > through) return out;
  const low = parse(lowest);

  if (schedule === 'weekly' || schedule === 'biweekly') {
    const step = SCHEDULE_STEP_DAYS[schedule];
    const days = Math.round((low.ms - start.ms) / DAY_MS);
    for (let k = Math.ceil(days / step); ; k++) {
      const ms = start.ms + k * step * DAY_MS;
      if (ms > end.ms) return out;
      out.push(formatMs(ms));
    }
  }

  if (schedule === 'semimonthly') {
    for (let index = low.month - 1; ; index++) {
      const year = low.year + Math.floor(index / 12);
      const month = (index % 12) + 1;
      for (const day of [1, 15]) {
        const candidate = format(year, month, day);
        if (candidate > through) return out;
        if (candidate >= lowest) out.push(candidate);
      }
    }
  }

  // monthly
  const monthsToLow = (low.year - start.year) * 12 + (low.month - start.month);
  for (let k = Math.max(0, monthsToLow); ; k++) {
    const index = start.month - 1 + k;
    const year = start.year + Math.floor(index / 12);
    const month = (index % 12) + 1;
    const candidate = format(year, month, Math.min(start.day, daysInMonth(year, month)));
    if (candidate > through) return out;
    if (candidate >= lowest) out.push(candidate);
  }
}
