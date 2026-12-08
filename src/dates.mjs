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
