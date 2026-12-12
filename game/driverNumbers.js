/**
 * driverNumbers.js
 * ────────────────
 * The career's race-number registry: one permanent number (2–99) per driver,
 * unique across the whole grid, kept in the save (state.driverNumbers) so it
 * survives every season.
 *
 * Rules
 *   - Every race and reserve driver on every team holds a number. AI drivers
 *     get one automatically; the player's drivers choose theirs. A player
 *     driver who reaches a session without one is given a provisional number,
 *     which they may still swap for one of their choosing.
 *   - A driver who leaves the grid keeps a claim on their number for
 *     RESERVE_SEASONS full seasons (status Reserved). If they come back in that
 *     time they get it back; after it, the number is free again.
 *   - Retired numbers are withdrawn for good and can never be chosen.
 *   - Number 1 belongs to the reigning World Champion, who decides at the end
 *     of the season whether to run it the following year (champion record).
 *     A champion running #1 keeps their permanent number reserved for later.
 *
 * Everything here is plain functions on the game state, so it is tested
 * outside React (driverNumbers.test.js).
 */

import { drivers as DRIVER_POOL, getSourceDriverNumber, setDriverNumberResolver } from "../data/drivers.js";
import { hashString } from "./setup/carSetup.js";

export const NUMBER_MIN = 2;
export const NUMBER_MAX = 99;
export const RESERVE_SEASONS = 2;
export const STORE_VERSION = 1;

/** Withdrawn for good. */
export const RETIRED_NUMBERS = {
  17: { driver: "Jules Bianchi", reason: "Withdrawn in honour of Jules Bianchi" },
};

/** Permanent numbers of the current grid where the raw sources disagree or show a champion's #1. */
const SEED_PERMANENT = {
  "Lando Norris": 4,
  "Max Verstappen": 3,
  "Isack Hadjar": 6,
  "Liam Lawson": 30,
  "Arvid Lindblad": 41,
  "Gabriel Bortoleto": 5,
  "Franco Colapinto": 43,
  "Andrea Kimi Antonelli": 12,
};

/** Numbers so tied to a driver's name that, as champion, they would rather keep them. */
const SIGNATURE_NUMBERS = new Set([44]);

export const STATUS = { AVAILABLE: "available", ASSIGNED: "assigned", RESERVED: "reserved", RETIRED: "retired" };

const yearOf = (state) => Number(state?.season?.year) || 1;
const allTeams = (state) => [state?.team, ...(state?.aiTeams || [])].filter(Boolean);
const inRange = (n) => Number.isInteger(n) && n >= NUMBER_MIN && n <= NUMBER_MAX;

// ─── Store ───────────────────────────────────────────────────────────────────

function blankStore() {
  return { version: STORE_VERSION, seeded: false, assignments: {}, reserved: {}, retired: {}, history: {}, numberOne: null, champion: null, decisions: [] };
}

/** The registry on the state, created (and repaired) when missing. Pure apart from that. */
export function numberStore(state) {
  let st = state.driverNumbers;
  if (!st || typeof st !== "object") st = state.driverNumbers = blankStore();
  if (!st.assignments || typeof st.assignments !== "object") st.assignments = {};
  if (!st.reserved || typeof st.reserved !== "object") st.reserved = {};
  if (!st.retired || typeof st.retired !== "object") st.retired = {};
  if (!st.history || typeof st.history !== "object") st.history = {};
  if (!Array.isArray(st.decisions)) st.decisions = [];
  for (const [n, info] of Object.entries(RETIRED_NUMBERS)) if (!st.retired[n]) st.retired[n] = { ...info, year: 0 };
  st.version = STORE_VERSION;
  return st;
}

// ─── Who needs a number ──────────────────────────────────────────────────────

/**
 * Drivers that hold a number right now: every race and reserve driver on every
 * team, plus the player's academy drivers who already chose one, plus `extra`
 * (weekend substitutes and FP1 rookies, { driver, team, isPlayer }).
 * Race drivers come first so a clash in old data is settled in their favour.
 */
export function numberedEntries(state, extra = []) {
  const out = [];
  const seen = new Set();
  const add = (driver, team, isPlayer, role) => {
    if (!driver?.name || seen.has(driver.name)) return;
    seen.add(driver.name);
    out.push({ driver, team: team?.name || null, isPlayer, role });
  };
  const teams = allTeams(state);
  teams.forEach((t) => (t.drivers || []).forEach((d) => add(d, t, t === state.team, "race")));
  teams.forEach((t) => add(t.reserveDriver, t, t === state.team, "reserve"));
  const st = state.driverNumbers;
  (state.academy?.prospects || []).forEach((d) => { if (st?.assignments?.[d?.name]) add(d, state.team, true, "academy"); });
  extra.forEach((e) => add(e.driver, e.team ? { name: e.team } : null, Boolean(e.isPlayer), e.role || "substitute"));
  return out;
}

/** The player's drivers who may choose a number (race, reserve and academy). */
export function playerNumberCandidates(state) {
  const t = state?.team;
  if (!t) return [];
  const list = [...(t.drivers || []), t.reserveDriver, ...(state.academy?.prospects || [])].filter(Boolean);
  return list.filter((d, i) => list.findIndex((x) => x.name === d.name) === i);
}

// ─── Lookups ─────────────────────────────────────────────────────────────────

export function isNumberFree(st, n) {
  if (!inRange(n)) return false;
  if (st.retired[n] || st.reserved[n]) return false;
  return !Object.values(st.assignments).some((a) => a.number === n);
}

export function availableNumbers(st) {
  const out = [];
  for (let n = NUMBER_MIN; n <= NUMBER_MAX; n++) if (isNumberFree(st, n)) out.push(n);
  return out;
}

/** Permanent number of a driver (null if none). */
export function permanentNumberOf(state, name) {
  return state?.driverNumbers?.assignments?.[name]?.number ?? null;
}

/** The number on the car this season: 1 for a champion who claimed it, else the permanent number. */
export function raceNumberOf(state, name) {
  const st = state?.driverNumbers;
  if (!st || !name) return null;
  if (st.numberOne?.driver === name && st.numberOne.season === yearOf(state)) return 1;
  return st.assignments?.[name]?.number ?? null;
}

function teamOfDriver(state, name) {
  for (const t of allTeams(state)) {
    if ((t.drivers || []).some((d) => d?.name === name)) return { team: t, role: "race" };
    if (t.reserveDriver?.name === name) return { team: t, role: "reserve" };
  }
  if ((state.academy?.prospects || []).some((d) => d?.name === name)) return { team: state.team, role: "academy" };
  return null;
}

/**
 * Status of one number for the Driver Numbers screen.
 * @returns {{ number, status, driver, team, role, previous, reason, provisional, until, championHold }}
 */
export function numberInfo(state, n) {
  const st = numberStore(state);
  const prev = (st.history[n] || []).filter((h) => h.to != null);
  const previous = prev.length ? prev[prev.length - 1] : null;
  const base = { number: n, status: STATUS.AVAILABLE, driver: null, team: null, role: null, previous, reason: null, provisional: false, until: null, championHold: false };
  if (st.retired[n]) return { ...base, status: STATUS.RETIRED, driver: st.retired[n].driver, reason: st.retired[n].reason };
  if (st.reserved[n]) {
    const r = st.reserved[n];
    return { ...base, status: STATUS.RESERVED, driver: r.driver, reason: r.reason, until: r.until };
  }
  const holder = Object.entries(st.assignments).find(([, a]) => a.number === n);
  if (holder) {
    const [name, a] = holder;
    const where = teamOfDriver(state, name);
    const championHold = st.numberOne?.driver === name && st.numberOne.season === yearOf(state);
    return { ...base, status: championHold ? STATUS.RESERVED : STATUS.ASSIGNED, driver: name, team: where?.team?.name || a.team || null, role: where?.role || null, provisional: Boolean(a.provisional), championHold, reason: championHold ? "Champion's permanent number, kept while they race as #1" : null };
  }
  return base;
}

// ─── Assigning ───────────────────────────────────────────────────────────────

function pushHistory(st, n, driver, from) {
  const list = st.history[n] || (st.history[n] = []);
  const open = list.find((h) => h.driver === driver && h.to == null);
  if (!open) list.push({ driver, from, to: null });
}

function closeHistory(st, n, driver, to) {
  const open = (st.history[n] || []).find((h) => h.driver === driver && h.to == null);
  if (open) open.to = to;
}

function setAssignment(st, name, n, { year, source, team = null, provisional = false }) {
  const prev = st.assignments[name];
  if (prev && prev.number !== n) closeHistory(st, prev.number, name, year);
  st.assignments[name] = { number: n, since: prev?.number === n ? prev.since : year, source, team, provisional };
  pushHistory(st, n, name, year);
}

/** An AI (or provisional) pick: the driver's known number if free, else a stable pick from what is left. */
export function pickNumberFor(st, name, { preferred = null, year = 1 } = {}) {
  if (inRange(preferred) && isNumberFree(st, preferred)) return preferred;
  const free = availableNumbers(st);
  if (!free.length) return null;
  return free[hashString(`${name}:${year}`) % free.length];
}

/**
 * The player picks a permanent number for one of their drivers. Allowed for a
 * driver with no number yet or a provisional one, and only for a free number.
 * @returns {{ ok: boolean, error?: string }}
 */
export function assignPlayerNumber(state, driverName, n) {
  const st = numberStore(state);
  const number = Number(n);
  if (!playerNumberCandidates(state).some((d) => d.name === driverName)) return { ok: false, error: "Only your own drivers can be given a number here." };
  const current = st.assignments[driverName];
  if (current && !current.provisional) return { ok: false, error: `${driverName} already races with #${current.number}. Permanent numbers stay with the driver.` };
  if (number === 1) return { ok: false, error: "Number 1 is reserved for the World Champion." };
  if (!inRange(number)) return { ok: false, error: `Race numbers run from ${NUMBER_MIN} to ${NUMBER_MAX}.` };
  if (st.retired[number]) return { ok: false, error: `#${number} is retired.` };
  if (st.reserved[number]) return { ok: false, error: `#${number} is reserved for ${st.reserved[number].driver}.` };
  if (!isNumberFree(st, number)) return { ok: false, error: `#${number} is already taken.` };
  setAssignment(st, driverName, number, { year: yearOf(state), source: "player", team: state.team?.name || null, provisional: false });
  return { ok: true };
}

// ─── Seeding and sync ────────────────────────────────────────────────────────

function seedPreferred(driver) {
  const fixed = SEED_PERMANENT[driver.name];
  if (fixed) return fixed;
  const src = getSourceDriverNumber(driver);
  return inRange(src) ? src : null;
}

/**
 * First run on a save: give the grid the numbers it already shows, without
 * duplicates. On a brand-new career a driver whose source number is 1 is the
 * reigning champion and starts the season on #1.
 */
function seedRegistry(state, st) {
  const year = yearOf(state);
  for (const e of numberedEntries(state)) {
    const pref = seedPreferred(e.driver);
    if (pref && isNumberFree(st, pref)) setAssignment(st, e.driver.name, pref, { year, source: "seed", team: e.team });
    if (year === 1 && !st.numberOne && getSourceDriverNumber(e.driver) === 1 && e.role === "race") {
      st.numberOne = { driver: e.driver.name, season: year, team: e.team };
    }
  }
  st.seeded = true;
}

/**
 * Bring the registry in line with the rosters. Safe to call any time (load,
 * season start, opening the numbers screen, weekend start):
 *   - reservations that ran out free their number
 *   - drivers who left the grid have their number reserved
 *   - returning drivers reclaim a reserved number
 *   - AI drivers without a number get one; the player's drivers get a
 *     provisional one only when `autoPlayer` is set (a session is starting)
 *   - a duplicate in old data is settled in favour of the earlier entry
 * @param {object} state
 * @param {{ extra?: Array, autoPlayer?: boolean }} [opts]
 * @returns {{ changed: boolean, assigned: Array<{driver, number}>, reserved: Array<{driver, number}>, released: number[] }}
 */
export function syncDriverNumbers(state, { extra = [], autoPlayer = false } = {}) {
  const st = numberStore(state);
  const year = yearOf(state);
  const out = { changed: false, assigned: [], reserved: [], released: [] };
  if (!st.seeded) { seedRegistry(state, st); out.changed = true; }

  // 1. Reservations that ran out
  for (const [n, r] of Object.entries(st.reserved)) {
    if (Number(r.until) < year) {
      delete st.reserved[n];
      closeHistory(st, Number(n), r.driver, r.lastSeason ?? year - 1);
      out.released.push(Number(n));
      out.changed = true;
    }
  }

  const entries = numberedEntries(state, extra);
  const active = new Set(entries.map((e) => e.driver.name));

  // 2. Drivers no longer on the grid: their number is reserved for them
  for (const [name, a] of Object.entries(st.assignments)) {
    if (active.has(name)) continue;
    delete st.assignments[name];
    if (!st.retired[a.number]) {
      st.reserved[a.number] = { driver: name, since: year, lastSeason: year, until: year + RESERVE_SEASONS, reason: `Reserved for ${name} until the end of season ${year + RESERVE_SEASONS}` };
      out.reserved.push({ driver: name, number: a.number });
    }
    out.changed = true;
  }

  // 3. Duplicates (old data) — first entry keeps the number
  const owner = new Map();
  for (const e of entries) {
    const a = st.assignments[e.driver.name];
    if (!a) continue;
    if (owner.has(a.number) || st.retired[a.number] || !inRange(a.number)) { delete st.assignments[e.driver.name]; out.changed = true; continue; }
    owner.set(a.number, e.driver.name);
    if (e.team && a.team !== e.team) { a.team = e.team; out.changed = true; }
  }

  // 4. Drivers without a number
  for (const e of entries) {
    const name = e.driver.name;
    if (st.assignments[name]) continue;
    const mine = Object.entries(st.reserved).find(([, r]) => r.driver === name);
    if (mine) {
      const n = Number(mine[0]);
      delete st.reserved[n];
      setAssignment(st, name, n, { year, source: "returned", team: e.team });
      out.assigned.push({ driver: name, number: n });
      out.changed = true;
      continue;
    }
    if (e.isPlayer && !autoPlayer) continue; // the player chooses
    const n = pickNumberFor(st, name, { preferred: e.isPlayer ? null : seedPreferred(e.driver), year });
    if (n == null) continue;
    setAssignment(st, name, n, { year, source: e.isPlayer ? "auto" : "ai", team: e.team, provisional: Boolean(e.isPlayer) });
    out.assigned.push({ driver: name, number: n });
    out.changed = true;
  }

  // 5. A #1 from an earlier season lapses
  if (st.numberOne && st.numberOne.season < year) { st.numberOne = null; out.changed = true; }
  return out;
}

/** Create, seed and sync the registry, and point every number display at it. */
export function ensureDriverNumbers(state, opts = {}) {
  numberStore(state);
  const res = syncDriverNumbers(state, opts);
  setDriverNumberResolver((name) => raceNumberOf(state, name));
  return res;
}

/** Drivers of the player still waiting to choose a number. */
export function playerDriversWithoutNumber(state) {
  const st = numberStore(state);
  const t = state?.team;
  if (!t) return [];
  return [...(t.drivers || []), t.reserveDriver].filter(Boolean).filter((d) => !st.assignments[d.name] || st.assignments[d.name].provisional);
}

// ─── World Champion: number 1 ────────────────────────────────────────────────

const championTeam = (state, name) => teamOfDriver(state, name)?.team || null;

/**
 * An AI champion's choice. A champion defending the title keeps #1; one with a
 * signature number (or many seasons on it) keeps that; most others claim #1.
 */
export function aiChampionDecision(state, name, season) {
  const st = numberStore(state);
  const a = st.assignments[name];
  if (st.numberOne?.driver === name && st.numberOne.season === season) {
    return { decision: "claim", reason: "Defending champion: stays on #1." };
  }
  if (a && SIGNATURE_NUMBERS.has(a.number)) {
    return { decision: "keep", reason: `#${a.number} is part of the driver's identity. Keeps it.` };
  }
  if (a && season - (a.since || season) >= 6) {
    return { decision: "keep", reason: `Has raced as #${a.number} for ${season - a.since + 1} seasons. Keeps it.` };
  }
  const roll = hashString(`${name}:champion:${season}`) % 100;
  return roll < 72
    ? { decision: "claim", reason: "Takes the champion's number for the new season." }
    : { decision: "keep", reason: a ? `Prefers to stay on #${a.number}.` : "Prefers to keep a personal number." };
}

/**
 * Open the champion's decision for the season that has just ended. Run when
 * the championship is final (offseason). An AI champion decides at once; the
 * player's champion waits for decideChampionNumber(). Idempotent per season.
 * @param {object} state
 * @param {string|null} championName drivers' champion (final classification P1)
 */
export function openChampionDecision(state, championName) {
  const st = numberStore(state);
  const season = yearOf(state);
  if (!championName) return st.champion;
  if (st.champion?.season === season) return st.champion;
  const team = championTeam(state, championName);
  const isPlayer = Boolean(state.team && team === state.team);
  const rec = {
    season, driver: championName, team: team?.name || null, isPlayer,
    permanentNumber: st.assignments[championName]?.number ?? null,
    decision: null, decidedBy: null, reason: null, seen: false,
  };
  if (!isPlayer) {
    const ai = aiChampionDecision(state, championName, season);
    Object.assign(rec, { decision: ai.decision, decidedBy: "ai", reason: ai.reason });
    st.decisions.push({ season, driver: championName, team: rec.team, decision: ai.decision, decidedBy: "ai", reason: ai.reason });
  }
  st.champion = rec;
  return rec;
}

/** The champion decision still to show (player: until decided; AI: once). */
export function pendingChampionDecision(state) {
  const st = state?.driverNumbers;
  const c = st?.champion;
  if (!c || c.season !== yearOf(state)) return null;
  if (c.isPlayer) return c.decision ? null : c;
  return c.seen ? null : c;
}

/** The player's World Champion chooses. Only once. */
export function decideChampionNumber(state, decision) {
  const st = numberStore(state);
  const c = st.champion;
  if (!c || c.season !== yearOf(state)) return { ok: false, error: "There is no champion decision to make." };
  if (!c.isPlayer) return { ok: false, error: "Only your own champion's decision can be made here." };
  if (c.decision) return { ok: false, error: "The decision has already been made." };
  if (decision !== "claim" && decision !== "keep") return { ok: false, error: "Unknown choice." };
  c.decision = decision;
  c.decidedBy = "player";
  c.reason = decision === "claim" ? "Claimed the champion's number." : `Kept ${c.permanentNumber ? `#${c.permanentNumber}` : "their own number"}.`;
  c.seen = true;
  st.decisions.push({ season: c.season, driver: c.driver, team: c.team, decision, decidedBy: "player", reason: c.reason });
  return { ok: true };
}

export function markChampionSeen(state) {
  const c = state?.driverNumbers?.champion;
  if (c && c.decision) c.seen = true;
}

/**
 * New season: the previous champion runs #1 if they claimed it and are still
 * on the grid. Their permanent number stays theirs (kept, not taken). A player
 * decision never made counts as keeping the number.
 * Call after state.season.year has moved on and rosters are final.
 */
export function applyChampionNumber(state) {
  const st = numberStore(state);
  const year = yearOf(state);
  const c = st.champion;
  if (!c || c.season !== year - 1) { if (st.numberOne && st.numberOne.season !== year) st.numberOne = null; return st.numberOne; }
  if (!c.decision) {
    c.decision = "keep"; c.decidedBy = c.isPlayer ? "default" : "ai"; c.reason = "No choice made: kept their own number.";
    st.decisions.push({ season: c.season, driver: c.driver, team: c.team, decision: "keep", decidedBy: c.decidedBy, reason: c.reason });
  }
  const stillRacing = allTeams(state).some((t) => (t.drivers || []).some((d) => d?.name === c.driver));
  st.numberOne = c.decision === "claim" && stillRacing ? { driver: c.driver, season: year, team: championTeam(state, c.driver)?.name || c.team } : null;
  return st.numberOne;
}

/** Every number 2–99 with its status, for the grid. */
export function numberBoard(state) {
  const rows = [];
  for (let n = NUMBER_MIN; n <= NUMBER_MAX; n++) rows.push(numberInfo(state, n));
  return rows;
}

/** Look up a driver object by name anywhere the game keeps drivers. */
export function findDriverAnywhere(state, name) {
  for (const t of allTeams(state)) {
    const d = [...(t.drivers || []), t.reserveDriver].find((x) => x?.name === name);
    if (d) return d;
  }
  return (state.academy?.prospects || []).find((d) => d?.name === name) || DRIVER_POOL.find((d) => d.name === name) || null;
}
