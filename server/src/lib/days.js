// Calendar days as "YYYY-MM-DD" strings. Delivery dates are plain days (no time of day, no
// time zone); Postgres DATE columns come back from Prisma as midnight UTC, so all maths here
// is done in UTC to keep a day a day.

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MS_PER_DAY = 86_400_000;

function isDay(value) {
  if (typeof value !== "string" || !DAY_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

const toDate = (day) => new Date(`${day}T00:00:00Z`); // for writing to a DATE column
const fromDate = (date) => (date ? new Date(date).toISOString().slice(0, 10) : null);

function addDays(day, n) {
  return new Date(toDate(day).getTime() + n * MS_PER_DAY).toISOString().slice(0, 10);
}

function diffDays(a, b) {
  return Math.round((toDate(b).getTime() - toDate(a).getTime()) / MS_PER_DAY);
}

const weekday = (day) => toDate(day).getUTCDay(); // 0 = Sunday
const daysInMonth = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate(); // month 1-12

// Today in the company's time zone (the server runs in UTC)
function todayIn(timeZone) {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: timeZone || "America/Toronto", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function validTimeZone(tz) {
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

// Monday of the week a day falls in
function weekStart(day) {
  return addDays(day, -((weekday(day) + 6) % 7));
}

// Does a fixed order deliver on this day? (ignores skips, start and end)
function matchesPattern(rule, day) {
  if (rule.frequency === "MONTHLY") {
    const [y, m, d] = day.split("-").map(Number);
    const target = Math.min(rule.monthDay || 1, daysInMonth(y, m));
    return d === target;
  }
  if (!(rule.weekdays || []).includes(weekday(day))) return false;
  const interval = Math.max(1, rule.intervalWeeks || 1);
  if (interval === 1) return true;
  const weeks = diffDays(weekStart(fromDate(rule.startDate) || day), weekStart(day)) / 7;
  return weeks >= 0 && weeks % interval === 0;
}

// The delivery days of a fixed order between two days (inclusive), skipped days left out
function occurrences(rule, from, to, { includeSkipped = false } = {}) {
  const start = fromDate(rule.startDate);
  const end = fromDate(rule.endDate);
  let day = start && start > from ? start : from;
  const last = end && end < to ? end : to;
  const skips = new Set(rule.skipDates || []);
  const out = [];
  for (let guard = 0; day <= last && guard < 800; guard++, day = addDays(day, 1)) {
    if (!matchesPattern(rule, day)) continue;
    if (!includeSkipped && skips.has(day)) continue;
    out.push(day);
  }
  return out;
}

module.exports = { isDay, toDate, fromDate, addDays, diffDays, weekday, todayIn, validTimeZone, occurrences, matchesPattern };
