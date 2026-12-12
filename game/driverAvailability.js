/**
 * driverAvailability.js
 * ─────────────────────
 * Weekend driver availability: now and then a race driver cannot attend a
 * Grand Prix weekend (a family emergency or personal circumstances) and the
 * team nominates a one-weekend replacement.
 *
 *   rollWeekendAvailability()  once per round, when the track opens and before
 *                              any session has run. AI teams pick their
 *                              replacement at once; the player's event waits
 *                              for nominateSubstitute().
 *   applyWeekendSubstitutes()  the weekend's team list with the replacements in
 *                              the cars. Every session (practice, qualifying,
 *                              sprint, race) runs from that list, so results,
 *                              points and constructor points go to whoever drove.
 *
 * Nothing here touches rosters or contracts: the absent driver is still on the
 * team and is back in the car at the next round, because events belong to one
 * season and round. Saved in state.driverAvailability.
 */

import { drivers as DRIVER_POOL } from "../data/drivers.js";
import { computeOVR } from "./driverDevelopment.js";
import { findDriverAnywhere } from "./driverNumbers.js";

/** Chance, per race driver per weekend, of missing it. */
export const ABSENCE_CHANCE = 0.006;
export const MIN_SUPERLICENCE_AGE = 18;

export const ABSENCE_REASONS = {
  family: {
    id: "family", label: "Family emergency",
    message: (d) => `${d} has had a family emergency and is unable to attend this race weekend.`,
  },
  personal: {
    id: "personal", label: "Personal circumstances",
    message: (d) => `${d} is unavailable this weekend for personal reasons.`,
  },
};

const yearOf = (state) => Number(state?.season?.year) || 1;
const allTeams = (state) => [state?.team, ...(state?.aiTeams || [])].filter(Boolean);
const keyOf = (season, round) => `${season}:${round}`;
const ovr = (d) => { try { return computeOVR(d); } catch { return Number(d?.pace) || 0; } };

export function availabilityStore(state) {
  let st = state.driverAvailability;
  if (!st || typeof st !== "object") st = state.driverAvailability = { rolled: {}, events: [] };
  if (!st.rolled || typeof st.rolled !== "object") st.rolled = {};
  if (!Array.isArray(st.events)) st.events = [];
  return st;
}

/** The race drivers of a team for this weekend (the player's active pair). */
export function raceSeatDrivers(state, team) {
  if (!team) return [];
  if (team === state.team) {
    const active = (team.activeDrivers || []).map((n) => (team.drivers || []).find((d) => d.name === n)).filter(Boolean);
    return (active.length ? active : team.drivers || []).slice(0, 2);
  }
  return (team.drivers || []).slice(0, 2);
}

function rosteredNames(state) {
  const names = new Set();
  for (const t of allTeams(state)) {
    (t.drivers || []).forEach((d) => d?.name && names.add(d.name));
    if (t.reserveDriver?.name) names.add(t.reserveDriver.name);
  }
  (state.academy?.prospects || []).forEach((d) => d?.name && names.add(d.name));
  (state.academy?.loanedOut || []).forEach((d) => d?.name && names.add(d.name));
  return names;
}

/** Real-world F1 starts before the career began, where the data doesn't make it obvious. */
const PRIOR_STARTS = {
  "Yuki Tsunoda": 110, "Mick Schumacher": 43, "Antonio Giovinazzi": 62, "Jack Doohan": 6, "Zhou Guanyu": 68,
  "Daniel Ricciardo": 257, "Kevin Magnussen": 185, "Nyck de Vries": 19, "Logan Sargeant": 36,
  "Rafael Camara": 4, "Ryo Hirakawa": 1, "Felipe Drugovich": 0, "Theo Pourchaire": 0, "Leo Fornaroli": 0,
};
const WORD_NUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

/** F1 starts a driver brought into the career. */
export function priorF1Starts(driver) {
  if (!driver?.name) return 0;
  if (Number.isFinite(driver.priorF1Starts)) return driver.priorF1Starts;
  if (PRIOR_STARTS[driver.name] != null) return PRIOR_STARTS[driver.name];
  const m = /(\d+|one|two|three|four|five|six|seven|eight|nine|ten) F1 starts?/i.exec(driver.affiliationNote || "");
  if (m) return Number(m[1]) || WORD_NUM[m[1].toLowerCase()] || 0;
  // Drivers on the F1 grid in the starting data are established racers
  return driver.category === "F1" ? 50 : 0;
}

/** Grand Prix starts: brought in, plus the save's race history (sprints don't count). */
export function grandPrixStarts(state, name) {
  const known = findDriverAnywhere(state, name);
  let n = priorF1Starts(known || { name });
  for (const r of state?.raceHistory || []) {
    if (r?.type === "sprint") continue;
    if ((r?.driverResults || []).some((x) => x.name === name)) n += 1;
  }
  return n;
}

/**
 * Drivers a team can call on for a weekend.
 *   player: reserve driver, academy drivers old enough for a superlicence,
 *           then free agents as a one-off call-up
 *   AI:     reserve driver, then free agents (their own juniors first)
 * @param {{ exclude?: Set<string>, filter?: (d) => boolean }} opts
 * @returns {Array<{ driver, source: 'reserve'|'academy'|'free', ovr: number }>}
 */
export function replacementPool(state, team, { exclude = new Set(), filter = null } = {}) {
  if (!team) return [];
  const isPlayer = team === state.team;
  const taken = rosteredNames(state);
  const ok = (d) => d?.name && !exclude.has(d.name) && (!filter || filter(d)) && (d.age == null || d.age >= MIN_SUPERLICENCE_AGE);
  const out = [];
  const seen = new Set();
  const push = (driver, source) => {
    if (!ok(driver) || seen.has(driver.name)) return;
    seen.add(driver.name);
    out.push({ driver, source, ovr: Math.round(ovr(driver)) });
  };
  push(team.reserveDriver, "reserve");
  if (isPlayer) (state.academy?.prospects || []).slice().sort((a, b) => ovr(b) - ovr(a)).forEach((d) => push(d, "academy"));
  DRIVER_POOL
    .filter((d) => !taken.has(d.name) && (d.category === "F2" || d.category === "FREE"))
    .sort((a, b) => ((b.parentTeam === team.name) - (a.parentTeam === team.name)) || ovr(b) - ovr(a))
    .forEach((d) => push(d, "free"));
  return out;
}

/** Events for one round (all teams). */
export function eventsForRound(state, round, season = yearOf(state)) {
  const st = state?.driverAvailability;
  if (!st) return [];
  return (st.events || []).filter((e) => e.season === season && e.round === round);
}

/** The player's event this round still waiting for a nomination. */
export function pendingPlayerAbsence(state, round) {
  return eventsForRound(state, round).find((e) => e.isPlayer && e.status === "pending") || null;
}

function usedThisRound(state, round, exceptId = null) {
  const names = new Set();
  for (const e of eventsForRound(state, round)) {
    if (e.id === exceptId) continue;
    names.add(e.driver);
    if (e.substitute) names.add(e.substitute);
  }
  return names;
}

/**
 * Roll this round's absences once. Call when the weekend opens, before any
 * session. `sessionsStarted` (a resumed weekend from an older save) records
 * the round as rolled without events.
 * @returns {Array} events for the round
 */
export function rollWeekendAvailability(state, round, { rng = Math.random, sessionsStarted = false } = {}) {
  const st = availabilityStore(state);
  const season = yearOf(state);
  const key = keyOf(season, round);
  if (st.rolled[key]) return eventsForRound(state, round, season);
  st.rolled[key] = true;
  if (sessionsStarted) return [];

  for (const team of allTeams(state)) {
    const seats = raceSeatDrivers(state, team);
    for (let seat = 0; seat < seats.length; seat++) {
      if (rng() >= ABSENCE_CHANCE) continue;
      const driver = seats[seat];
      const reason = rng() < 0.7 ? "family" : "personal";
      const isPlayer = team === state.team;
      const exclude = new Set([...seats.map((d) => d.name), ...usedThisRound(state, round)]);
      const pool = replacementPool(state, team, { exclude });
      const pick = pool[0]?.driver?.name || null;
      st.events.push({
        id: `${key}:${team.name}:${seat}`, season, round, team: team.name, isPlayer, seat,
        driver: driver.name, reason,
        substitute: isPlayer ? null : pick,
        suggested: pick,
        status: isPlayer ? "pending" : (pick ? "confirmed" : "unfilled"),
        decidedBy: isPlayer ? null : "ai",
      });
      break; // one absence per team per weekend
    }
  }
  return eventsForRound(state, round, season);
}

/** Names the player may nominate for an event (validated list). */
export function substituteOptions(state, event) {
  const team = allTeams(state).find((t) => t.name === event?.team);
  if (!team) return [];
  const seats = raceSeatDrivers(state, team).map((d) => d.name);
  const exclude = new Set([...seats, ...usedThisRound(state, event.round, event.id)]);
  return replacementPool(state, team, { exclude });
}

/** The player nominates the replacement. */
export function nominateSubstitute(state, eventId, driverName) {
  const st = availabilityStore(state);
  const e = st.events.find((x) => x.id === eventId);
  if (!e) return { ok: false, error: "That absence no longer exists." };
  if (!e.isPlayer) return { ok: false, error: "Only your own team's replacement can be chosen." };
  if (e.status !== "pending") return { ok: false, error: "A replacement has already been nominated." };
  const option = substituteOptions(state, e).find((o) => o.driver.name === driverName);
  if (!option) return { ok: false, error: `${driverName} is not eligible to stand in this weekend.` };
  e.substitute = driverName;
  e.source = option.source;
  e.status = "confirmed";
  e.decidedBy = "player";
  return { ok: true, event: e };
}

/**
 * Seat changes for the round: { teamName → [{ seat, out, in }] }. A pending
 * player event uses the suggestion so the weekend can be previewed; sessions
 * stay locked until it is confirmed.
 */
export function substitutionsForRound(state, round) {
  const map = {};
  for (const e of eventsForRound(state, round)) {
    const name = e.substitute || (e.status === "pending" ? e.suggested : null);
    if (!name) continue;
    (map[e.team] || (map[e.team] = [])).push({ seat: e.seat, out: e.driver, in: name, eventId: e.id, pending: e.status === "pending" });
  }
  return map;
}

/** Copy of a team with a different driver list (prototype and flags kept). */
export function withDrivers(team, drivers) {
  return Object.assign(Object.create(Object.getPrototypeOf(team)), team, { drivers });
}

/**
 * The weekend's teams with replacements in the cars.
 * @param {object} state
 * @param {number} round  round number
 * @param {Array} teams   the weekend's teams (player first, its active pair)
 */
export function applyWeekendSubstitutes(state, round, teams) {
  const subs = substitutionsForRound(state, round);
  if (!Object.keys(subs).length) return teams;
  return teams.map((t) => {
    const changes = subs[t.name];
    if (!changes) return t;
    const drivers = (t.drivers || []).map((d) => {
      const c = changes.find((x) => x.out === d.name);
      if (!c) return d;
      return findDriverAnywhere(state, c.in) || d;
    });
    return withDrivers(t, drivers);
  });
}

/** Who stands in for whom this round, for labels: name → { for, reason, team }. */
export function substituteLabels(state, round) {
  const out = {};
  for (const e of eventsForRound(state, round)) {
    const name = e.substitute || (e.status === "pending" ? e.suggested : null);
    if (name) out[name] = { for: e.driver, reason: e.reason, team: e.team, kind: "emergency" };
  }
  return out;
}
