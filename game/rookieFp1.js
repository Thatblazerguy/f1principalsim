/**
 * rookieFp1.js
 * ────────────
 * Mandatory rookie running in first practice. Every team must hand each of its
 * two race seats to a rookie (a driver with no more than two Grand Prix
 * starts) for at least REQUIRED_PER_SEAT FP1 sessions per season: four rookie
 * outings per team, at least two per seat, counted per seat.
 *
 *   plans        state.rookieFp1.seasons[year].plans[round][team] = [{ seat, rookie }]
 *                The player plans theirs (setPlayerRookie); AI teams are
 *                planned when their weekend opens (planAiRookies), spreading
 *                outings over the season and never leaving it too late.
 *   appearances  recorded when FP1 is completed (recordFp1Appearances), once
 *                per season/round/team/seat, so nothing counts twice.
 *   lineup       fp1Teams() swaps the rookie into the car for FP1 only. Race
 *                lineups, contracts and every other session are untouched.
 *   enforcement  once a seat can no longer put an outing off (outings still
 *                owed ≥ FP1 sessions left), FP1 cannot start or be skipped
 *                without a rookie in that car. Outings still owed at the end
 *                of the season cost a fine (assessSeasonCompliance).
 */

import { grandPrixStarts, withDrivers, raceSeatDrivers, MIN_SUPERLICENCE_AGE } from "./driverAvailability.js";
import { drivers as DRIVER_POOL } from "../data/drivers.js";
import { computeOVR } from "./driverDevelopment.js";
import { findDriverAnywhere } from "./driverNumbers.js";
import { hashString } from "./setup/carSetup.js";

export const REQUIRED_PER_SEAT = 2;
export const SEATS = 2;
export const MAX_ROOKIE_STARTS = 2;
/** $M per outing still owed at season end. */
export const MISSED_OUTING_FINE = 1.5;

const yearOf = (state) => Number(state?.season?.year) || 1;
const rating = (d) => { try { return computeOVR(d); } catch { return Number(d?.pace) || 0; } };
const allTeams = (state) => [state?.team, ...(state?.aiTeams || [])].filter(Boolean);

export function rookieStore(state, year = yearOf(state)) {
  let st = state.rookieFp1;
  if (!st || typeof st !== "object") st = state.rookieFp1 = { seasons: {} };
  if (!st.seasons || typeof st.seasons !== "object") st.seasons = {};
  let y = st.seasons[year];
  if (!y) y = st.seasons[year] = { appearances: [], plans: {}, fines: [], assessed: false };
  if (!Array.isArray(y.appearances)) y.appearances = [];
  if (!y.plans || typeof y.plans !== "object") y.plans = {};
  if (!Array.isArray(y.fines)) y.fines = [];
  return y;
}

/** A rookie: no more than two Grand Prix starts, and not one of the team's race drivers this weekend. */
export function isRookie(state, driver) {
  if (!driver?.name) return false;
  return grandPrixStarts(state, driver.name) <= MAX_ROOKIE_STARTS;
}

function calendarOf(state) {
  return state?.season?.calendar || [];
}

function isSprint(state, roundNo) {
  const r = calendarOf(state).find((x) => x.round === roundNo);
  return Boolean(r?.sprint) && state?.season?.rules?.sprints !== false;
}

/** FP1 sessions left in the season from `fromRound` (inclusive). */
export function fp1SessionsLeft(state, fromRound) {
  return calendarOf(state).filter((r) => r.round >= fromRound).length;
}

/**
 * Per-seat compliance for one team and season.
 * @returns {{ seats: Array<{ seat, done, required, owed, outings }>, done, required, owed, complete }}
 */
export function complianceFor(state, teamName, year = yearOf(state)) {
  const y = rookieStore(state, year);
  const mine = y.appearances.filter((a) => a.team === teamName);
  const seats = Array.from({ length: SEATS }, (_, seat) => {
    const outings = mine.filter((a) => a.seat === seat).sort((a, b) => a.round - b.round);
    const done = outings.length;
    return { seat, done, required: REQUIRED_PER_SEAT, owed: Math.max(0, REQUIRED_PER_SEAT - done), outings };
  });
  const done = seats.reduce((s, x) => s + Math.min(x.done, REQUIRED_PER_SEAT), 0);
  const required = SEATS * REQUIRED_PER_SEAT;
  return { seats, done, required, owed: required - done, complete: done >= required };
}

/** Engine supplier, normalised ("Ferrari*" → "ferrari"); null for a custom or unknown unit. */
export function engineOf(team) {
  const pu = String(team?.powerUnit || "").toLowerCase().replace(/[^a-z]/g, "");
  return pu && pu !== "custom" ? pu : null;
}

/** Other teams running the same power unit (the only teams a rookie may be loaned from). */
export function enginePartners(state, team) {
  const pu = engineOf(team);
  if (!pu) return [];
  return allTeams(state).filter((t) => t !== team && t.name !== team.name && engineOf(t) === pu);
}

export const ROOKIE_GROUPS = {
  contracted: { label: "Contracted", detail: "Under contract to the team" },
  academy: { label: "Youth academy", detail: "Signed from your academy for the session" },
  loan: { label: "Engine partner loan", detail: "Borrowed from a team with the same power unit" },
};

/**
 * Who owns each driver right now: race seat, reserve seat or the player's
 * academy. A driver held by one team can't run for another unless loaned.
 */
function holders(state) {
  const race = new Map();
  const reserve = new Map();
  for (const t of allTeams(state)) {
    (t.drivers || []).forEach((d) => d?.name && race.set(d.name, t.name));
    if (t.reserveDriver?.name) reserve.set(t.reserveDriver.name, t.name);
  }
  const academy = new Set([...(state.academy?.prospects || []), ...(state.academy?.loanedOut || [])].map((d) => d?.name).filter(Boolean));
  return { race, reserve, academy };
}

/** Rookies already booked for this round's FP1 by teams other than `teamName`. */
function bookedElsewhere(state, round, teamName) {
  const plans = round ? rookieStore(state).plans?.[round] || {} : {};
  const out = new Set();
  for (const [t, list] of Object.entries(plans)) if (t !== teamName) (list || []).forEach((p) => out.add(p.rookie));
  return out;
}

/**
 * Rookies a team may put in a car for FP1. Three sources only:
 *   contracted  the team's reserve, and juniors tied to the team who hold no other seat
 *   academy     the player's youth academy (18+, superlicence age)
 *   loan        the reserve or juniors of a team running the same power unit
 * Race drivers (anyone's), rookies booked by another team at `round`, and
 * names in `exclude` are left out.
 * @returns {Array<{ driver, source, group, from, ovr }>}
 */
export function eligibleRookies(state, team, { exclude = new Set(), round = null } = {}) {
  if (!team) return [];
  const isPlayer = team === state.team || team.name === state.team?.name;
  const { race, reserve, academy } = holders(state);
  const booked = bookedElsewhere(state, round, team.name);
  const out = [];
  const seen = new Set();
  const push = (driver, source, group, from) => {
    if (!driver?.name || seen.has(driver.name) || exclude.has(driver.name) || booked.has(driver.name) || race.has(driver.name)) return;
    if (driver.age != null && driver.age < MIN_SUPERLICENCE_AGE) return;
    if (!isRookie(state, driver)) return;
    seen.add(driver.name);
    out.push({ driver, source, group, from, ovr: Math.round(rating(driver)) });
  };
  // Juniors tied to a team (data/affiliatedDrivers.js) who aren't held by anyone else
  const juniorsOf = (t) => DRIVER_POOL.filter((d) => d.parentTeam === t.name && !reserve.has(d.name) && !academy.has(d.name));
  const byRating = (a, b) => rating(b) - rating(a);

  push(team.reserveDriver, "reserve", "contracted", team.name);
  juniorsOf(team).sort(byRating).forEach((d) => push(d, "junior", "contracted", team.name));
  if (isPlayer) [...(state.academy?.prospects || []), ...(state.academy?.loanedOut || [])].sort(byRating).forEach((d) => push(d, "academy", "academy", team.name));
  for (const p of enginePartners(state, team)) {
    // AI teams never borrow the player's drivers without asking
    if (!isPlayer && (p === state.team || p.name === state.team?.name)) continue;
    push(p.reserveDriver, "reserve", "loan", p.name);
    juniorsOf(p).sort(byRating).forEach((d) => push(d, "junior", "loan", p.name));
  }
  return out;
}

/** Short label for a rookie option: "Reserve", "Academy", "Loan · Haas". */
export function rookieSourceLabel(o) {
  if (!o) return "";
  if (o.group === "loan") return `Loan · ${o.from}`;
  if (o.group === "academy") return "Academy";
  return o.source === "reserve" ? "Reserve" : "Junior";
}

export function planFor(state, round, teamName, year = yearOf(state)) {
  return rookieStore(state, year).plans?.[round]?.[teamName] || [];
}

/** Seats the player must fill with a rookie at this round's FP1 (can't be put off any longer). */
export function forcedSeats(state, teamName, round) {
  const left = fp1SessionsLeft(state, round);
  return complianceFor(state, teamName).seats.filter((s) => s.owed > 0 && s.owed >= left).map((s) => s.seat);
}

/** Has FP1 of this round started (plans are then locked)? */
export function fp1Locked(state, round) {
  const wp = state?.weekendProgress;
  return Boolean(wp && wp.round === round && wp.sessions?.FP1?.status);
}

/**
 * The player sets (or clears with null) the rookie for one seat at a round's FP1.
 * @returns {{ ok: boolean, error?: string }}
 */
export function setPlayerRookie(state, round, seat, rookieName, weekendDrivers = null) {
  const team = state.team;
  if (!team) return { ok: false, error: "No team." };
  if (fp1Locked(state, round)) return { ok: false, error: "FP1 has already started at this round." };
  if (round < (state.season?.round || 1)) return { ok: false, error: "That round has already been run." };
  if (!Number.isInteger(seat) || seat < 0 || seat >= SEATS) return { ok: false, error: "Unknown seat." };
  const y = rookieStore(state);
  const plans = y.plans[round] || (y.plans[round] = {});
  let list = (plans[team.name] || []).filter((p) => p.seat !== seat);
  if (rookieName) {
    const seats = (weekendDrivers || raceSeatDrivers(state, team)).map((d) => d.name);
    const other = list.map((p) => p.rookie);
    const ok = eligibleRookies(state, team, { exclude: new Set([...seats, ...other]), round }).some((o) => o.driver.name === rookieName);
    if (!ok) return { ok: false, error: `${rookieName} is not an eligible rookie for this FP1.` };
    list = [...list, { seat, rookie: rookieName }];
  }
  plans[team.name] = list;
  if (!list.length) delete plans[team.name];
  return { ok: true };
}

/**
 * Plan AI rookie outings for a round. Deterministic and idempotent: a team
 * already planned for the round is left alone. Outings are spread across the
 * season (sprint weekends avoided while there is time) and forced once a
 * seat can't wait any longer.
 * @param {Array} teams the weekend's teams (after emergency substitutes)
 */
export function planAiRookies(state, round, teams) {
  const year = yearOf(state);
  const y = rookieStore(state, year);
  const plans = y.plans[round] || (y.plans[round] = {});
  const left = fp1SessionsLeft(state, round);
  const sprint = isSprint(state, round);
  const usedNames = new Set(teams.flatMap((t) => (t.drivers || []).map((d) => d.name)));
  Object.values(plans).forEach((list) => list.forEach((p) => usedNames.add(p.rookie)));

  for (const team of teams) {
    if (team.isPlayerTeam || team === state.team || team.name === state.team?.name) continue;
    if (plans[team.name]) continue;
    const comp = complianceFor(state, team.name, year);
    if (comp.complete) continue;
    const owedSeats = comp.seats.filter((s) => s.owed > 0);
    const forced = owedSeats.filter((s) => s.owed >= left);
    const owed = owedSeats.reduce((s, x) => s + x.owed, 0);
    const roll = (hashString(`${year}:${round}:${team.name}:rookie`) % 1000) / 1000;
    const keen = !sprint && roll < Math.min(1, (owed / Math.max(1, left)) * 1.6);
    if (!forced.length && !keen) continue;
    const seats = forced.length ? forced : [owedSeats.sort((a, b) => b.owed - a.owed || ((a.seat + round) % 2) - ((b.seat + round) % 2))[0]];
    const list = [];
    for (const s of seats) {
      const pool = eligibleRookies(state, team, { exclude: usedNames, round });
      if (!pool.length) break;
      // Own juniors first, an engine partner's only when the team has none;
      // rotate so more than one junior gets mileage
      const own = pool.filter((o) => o.group !== "loan");
      const from = own.length ? own : pool;
      const pick = from[(round + s.seat) % Math.min(from.length, 3)].driver.name;
      usedNames.add(pick);
      list.push({ seat: s.seat, rookie: pick });
    }
    if (list.length) plans[team.name] = list;
  }
  return plans;
}

/**
 * The weekend's teams for FP1: each planned rookie replaces the driver in that
 * seat for this session only.
 */
export function fp1Teams(state, round, teams) {
  const plans = rookieStore(state).plans?.[round] || {};
  return teams.map((t) => {
    const list = plans[t.name];
    if (!list?.length) return t;
    const drivers = (t.drivers || []).map((d, seat) => {
      const p = list.find((x) => x.seat === seat);
      return p ? findDriverAnywhere(state, p.rookie) || d : d;
    });
    return withDrivers(t, drivers);
  });
}

/** Rookie → { for, seat, team } for FP1 labels. */
export function rookieLabels(state, round, teams) {
  const plans = rookieStore(state).plans?.[round] || {};
  const out = {};
  for (const t of teams) for (const p of plans[t.name] || []) out[p.rookie] = { for: t.drivers?.[p.seat]?.name || null, seat: p.seat, team: t.name, kind: "rookie" };
  return out;
}

/**
 * Record the rookie outings of a completed FP1. Each season/round/team/seat
 * counts once. `onlyAi` when the player skipped FP1 (the other teams still ran).
 * @param {Array} baseTeams the weekend's teams BEFORE the rookie swap (who the rookie replaced)
 * @returns {Array} appearances added
 */
export function recordFp1Appearances(state, round, baseTeams, { onlyAi = false } = {}) {
  const year = yearOf(state);
  const y = rookieStore(state, year);
  const plans = y.plans?.[round] || {};
  const added = [];
  for (const t of baseTeams) {
    const isPlayer = Boolean(t.isPlayerTeam) || t.name === state.team?.name;
    if (onlyAi && isPlayer) continue;
    for (const p of plans[t.name] || []) {
      const key = `${year}:${round}:${t.name}:${p.seat}`;
      if (y.appearances.some((a) => a.key === key)) continue;
      const a = { key, season: year, round, team: t.name, seat: p.seat, rookie: p.rookie, replaced: t.drivers?.[p.seat]?.name || null, isPlayer };
      y.appearances.push(a);
      added.push(a);
    }
  }
  return added;
}

/**
 * Season end: fine every team for outings still owed. Once per season.
 * @returns {Array<{ team, owed, fine }>}
 */
export function assessSeasonCompliance(state, year = yearOf(state)) {
  const y = rookieStore(state, year);
  if (y.assessed) return y.fines;
  for (const t of allTeams(state)) {
    const c = complianceFor(state, t.name, year);
    if (c.complete) continue;
    const fine = Math.round(c.owed * MISSED_OUTING_FINE * 10) / 10;
    t.budget = Math.round(((Number(t.budget) || 0) - fine) * 10) / 10;
    y.fines.push({ team: t.name, owed: c.owed, fine, isPlayer: t === state.team });
  }
  y.assessed = true;
  return y.fines;
}

/** Can the player start (or skip) this FP1? Lists seats still needing a rookie. */
export function playerFp1Check(state, round) {
  const team = state.team;
  if (!team) return { ok: true, missing: [] };
  const planned = new Set(planFor(state, round, team.name).map((p) => p.seat));
  const missing = forcedSeats(state, team.name, round).filter((s) => !planned.has(s));
  if (!missing.length) return { ok: true, missing };
  // No rookie available at all: the outing can't be run; it's fined at season end instead
  const seats = raceSeatDrivers(state, team).map((d) => d.name);
  const anyRookie = eligibleRookies(state, team, { exclude: new Set(seats), round }).length > 0;
  return { ok: !anyRookie, missing, noRookies: !anyRookie };
}
