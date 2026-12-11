/**
 * seasonCalendar.js
 * ─────────────────
 * The season clock's date arithmetic, with no game imports so any module
 * (seasonTimeline, the awards engine, boost lookups) can use it.
 *
 *   Day 1 of season N is 1 March of 2025 + N. Grand Prix round R is raced on
 *   day 1 + (R − 1) × 14. All dates are UTC.
 */

export const BASE_SEASON_YEAR = 2026;
export const BASE_SEASON_START_MONTH = 2; // March (0-indexed)
export const BASE_SEASON_START_DAY = 1;
export const RACE_INTERVAL_DAYS = 14;

const DAY_MS = 86400000;

export function getRoundRaceDay(round) {
  return 1 + (Math.max(1, Number(round) || 1) - 1) * RACE_INTERVAL_DAYS;
}

function seasonStart(seasonYear = 1) {
  return Date.UTC(BASE_SEASON_YEAR + ((Number(seasonYear) || 1) - 1), BASE_SEASON_START_MONTH, BASE_SEASON_START_DAY);
}

export function getSeasonDate(seasonYear = 1, day = 1) {
  const date = new Date(seasonStart(seasonYear));
  date.setUTCDate(date.getUTCDate() + Math.max(0, day - 1));
  return date;
}

/** Season day number (1 = season start) of a UTC calendar date. */
export function seasonDayOf(seasonYear, date) {
  return Math.round((date.getTime() - seasonStart(seasonYear)) / DAY_MS) + 1;
}

/** "YYYY-MM" for a date. Sorts lexically in calendar order. */
export function monthKeyOf(date) {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** Calendar month key of a season day. */
export const monthKeyOfDay = (seasonYear, day) => monthKeyOf(getSeasonDate(seasonYear, day));

/** The month after a "YYYY-MM" key. */
export function nextMonthKey(key) {
  const [y, m] = String(key).split("-").map(Number);
  return m >= 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}

/** First and last season day of a calendar month (may fall outside the season's racing days). */
export function monthBounds(seasonYear, key) {
  const [y, m] = String(key).split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const last = new Date(Date.UTC(y, m, 0));
  return { fromDay: seasonDayOf(seasonYear, first), toDay: seasonDayOf(seasonYear, last) };
}

/** "June 2026" for a month key. */
export function monthLabel(key) {
  const [y, m] = String(key).split("-").map(Number);
  if (!y || !m) return String(key);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}
