// Calendar days as "YYYY-MM-DD" strings (delivery days have no time of day). All maths in UTC
// so a day never shifts with the viewer's time zone.

export const toUTC = (day) => new Date(`${day}T00:00:00Z`);
export const dayOf = (date) => date.toISOString().slice(0, 10);
export const addDays = (day, n) => dayOf(new Date(toUTC(day).getTime() + n * 86_400_000));
export const weekday = (day) => toUTC(day).getUTCDay(); // 0 = Sunday

// today on this device
export function localToday() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function formatDay(day, opts = { weekday: "short", month: "short", day: "numeric" }) {
  if (!day) return "";
  return toUTC(String(day).slice(0, 10)).toLocaleDateString("en-CA", { timeZone: "UTC", ...opts });
}

// "08:00" -> "8:00 AM"; anything else (a window like "8-10") is shown as typed
export function formatTime(time) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(time || "");
  if (!m) return time || "";
  const h = Number(m[1]);
  return `${((h + 11) % 12) + 1}:${m[2]} ${h < 12 ? "AM" : "PM"}`;
}

export const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const WEEKDAYS_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

// The 6-week grid (Monday first) that shows a month
export function monthGrid(year, month) {
  const first = `${year}-${String(month).padStart(2, "0")}-01`;
  const start = addDays(first, -((weekday(first) + 6) % 7));
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}
