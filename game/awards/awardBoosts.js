/**
 * awardBoosts.js
 * ──────────────
 * Lookups over the temporary effects awards grant. Leaf module: it reads the
 * stored records only, so driverOfTheWeek.js (rating boosts) and
 * driverDevelopment.js (growth multipliers) can both use it without import
 * cycles.
 *
 * Rating boosts   state.driverAwards.boosts
 *   Round window  { awardId, type, driver, amount, season, round, lastSeason, lastRound }
 *                 active while state.season is on one of those rounds (the whole
 *                 weekend: practice, qualifying, sprint, race).
 *   Day window    { awardId, type, driver, amount, window: "days", season, fromDay, toDay }
 *                 active while the season clock is on one of those days
 *                 (Driver of the Month: one calendar month).
 *
 * Growth boosts   state.driverAwards.devBoosts
 *                 { awardId, type, driver, mult, season, round, lastSeason, lastRound }
 *                 multiply race-development growth on those Grand Prix rounds.
 *
 * Nothing stacks: every lookup takes the strongest active entry, never a sum,
 * and each entry carries its own source and expiry, so one lapsing never
 * removes another.
 */
import { getRoundRaceDay } from "../../utils/seasonCalendar.js";

const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);

export const roundKey = (season, round) => num(season, 1) * 1000 + num(round, 1);

const isDayWindow = (b) => b?.window === "days";

/** Is a boost (rating or growth) live at { season, round, day }? */
export function boostActive(b, { season, round, day = null } = {}) {
  if (!b) return false;
  if (isDayWindow(b)) {
    if (num(b.season, 1) !== num(season, 1) || day == null) return false;
    const d = num(day, 0);
    return d >= num(b.fromDay, 0) && d <= num(b.toDay, -1);
  }
  const k = roundKey(season, round);
  return k >= roundKey(b.season, b.round) && k <= roundKey(b.lastSeason ?? b.season, b.lastRound ?? b.round);
}

/** Has a boost's window passed for good at { season, round, day }? */
export function boostExpired(b, { season, round, day = null } = {}) {
  if (isDayWindow(b)) {
    if (num(b.season, 1) !== num(season, 1)) return num(b.season, 1) < num(season, 1);
    return day != null && num(b.toDay, -1) < num(day, 0);
  }
  return roundKey(b.lastSeason ?? b.season, b.lastRound ?? b.round) < roundKey(season, round);
}

/**
 * The strongest rating boost a driver holds at a moment, or null. Ties go to
 * the one that runs longer (so the UI shows the most useful expiry).
 */
export function strongestBoost(boosts, name, at) {
  if (!name || !Array.isArray(boosts) || !boosts.length) return null;
  let best = null;
  for (const b of boosts) {
    if (b?.driver !== name || !boostActive(b, at)) continue;
    if (!best || num(b.amount, 0) > num(best.amount, 0) || (num(b.amount, 0) === num(best.amount, 0) && endKey(b) > endKey(best))) best = b;
  }
  return best;
}

const endKey = (b) => (isDayWindow(b) ? num(b.season, 1) * 100000 + num(b.toDay, 0) : roundKey(b.lastSeason ?? b.season, b.lastRound ?? b.round) * 100);

/** Race weekends still covered by a boost, counting the current one (0 if none). */
export function weekendsLeft(b, { season, round, day = null } = {}, totalRounds = 24) {
  if (!b) return 0;
  if (isDayWindow(b)) {
    if (num(b.season, 1) !== num(season, 1)) return 0;
    let n = 0;
    for (let r = Math.max(1, num(round, 1)); r <= totalRounds; r++) {
      const rd = getRoundRaceDay(r);
      if (rd > num(b.toDay, -1)) break;
      if (rd >= num(b.fromDay, 0) && (day == null || rd >= num(day, 0))) n += 1;
    }
    return n;
  }
  const now = roundKey(season, round);
  const from = Math.max(now, roundKey(b.season, b.round));
  const to = roundKey(b.lastSeason ?? b.season, b.lastRound ?? b.round);
  if (to < from) return 0;
  // Same season: a plain count. Across seasons: rounds left this season + rounds next season.
  if (Math.floor(from / 1000) === Math.floor(to / 1000)) return to - from + 1;
  return Math.max(0, totalRounds - (from % 1000) + 1) + (to % 1000);
}

/**
 * Race-development multiplier for a driver on a Grand Prix round: the
 * strongest active growth boost (1 when none). Never multiplied together.
 */
export function devMultiplierAt(awards, name, season, round) {
  const list = awards?.devBoosts;
  let best = null;
  if (name && Array.isArray(list)) {
    for (const b of list) {
      if (b?.driver !== name || !boostActive(b, { season, round })) continue;
      if (!best || num(b.mult, 1) > num(best.mult, 1)) best = b;
    }
  }
  return { mult: best ? Math.max(1, num(best.mult, 1)) : 1, boost: best };
}
