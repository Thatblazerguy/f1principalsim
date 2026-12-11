/**
 * game/awards — the awards engine
 * ───────────────────────────────
 * One engine for every award (definitions in awardDefinitions.js). It runs
 * at three moments and is idempotent at each, so a re-run, a reload or a
 * double click never duplicates a record or a reward:
 *
 *   processGrandPrixAwards(state, record)   after every Grand Prix (never sprints)
 *       Driver of the Week (existing module, unchanged scoring) and Young Driver
 *       of the Week, both from ONE scoring pass of the race; stores every
 *       classified driver's DOTW score for the monthly and season awards.
 *   processMonthlyAwards(state)             on each simulated day (seasonTimeline)
 *       on the first day of a calendar month, Driver of the Month for the month
 *       just finished (only months with a Grand Prix).
 *   processSeasonAwards(state)              after the final Grand Prix / at season end
 *       Future Star, Driver of the Year, World Drivers' Champion.
 *   applySeasonAwardRewards(state, season)  at season rollover
 *       permanent OVR and potential, Young DOTW potential milestones.
 *
 * Storage is the shared state.driverAwards (game/driverOfTheWeek.js
 * ensureDriverAwards). Every driver, player or AI, is scored and rewarded the
 * same way: the engine only ever reads race records and roster drivers.
 */
import {
  DOTW_CONFIG, ensureDriverAwards, gameDrivers, scoreGrandPrix, processDriverOfTheWeek, scoreDriverOfTheWeek,
  pruneBoosts, nextWeekend, compactAwardHistory, awardTypeOf, nowOf, raceDayOf,
} from "../driverOfTheWeek.js";
import { baseOVR, potentialRating } from "../driverRatings.js";
import { getDriverOrder } from "../../utils/championshipModel.js";
import { getSeasonDate, monthKeyOf, monthKeyOfDay, monthBounds, nextMonthKey, monthLabel } from "../../utils/seasonCalendar.js";
import { findDriver, recordPool } from "../transferMarket.js";
import { AWARDS, CEREMONY_ORDER, awardDef } from "./awardDefinitions.js";
import { raceFigures, scoreMonth, scoreDriverOfYear, scoreFutureStar, isYoungDriver, startsBeforeRace, youngReason, topReasons, SCORING_CONFIG } from "./awardScoring.js";
import { boostActive } from "./awardBoosts.js";
import { applyPermanentReward } from "./awardRewards.js";

export { AWARDS, CEREMONY_ORDER, awardDef, rewardSummary, YOUNG_RULE } from "./awardDefinitions.js";
export { isYoungDriver, startsBeforeRace, startsAtSeasonStart, COMPONENT_LABELS, SCORING_CONFIG } from "./awardScoring.js";

const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
const WEEKLY_KEEP = 80;

export const ensureAwardsState = ensureDriverAwards;

// ─── Announcements ───────────────────────────────────────────────────────────

const listeners = new Set();
/** Be told when an award needing a pop-up is made (Driver of the Month). Returns an unsubscribe function. */
export function subscribeAwards(fn) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
function announce(award) {
  for (const fn of listeners) { try { fn(award); } catch (err) { console.error("[awards] listener failed", err); } }
}

/** Awards waiting for their pop-up, oldest first. */
export function pendingAnnouncements(state) {
  const a = state?.driverAwards;
  if (!a || !Array.isArray(a.pending)) return [];
  return a.pending.map((id) => a.history.find((h) => h.id === id)).filter(Boolean);
}
export function dismissAnnouncement(state, id) {
  const a = ensureDriverAwards(state);
  a.pending = a.pending.filter((p) => p !== id);
}

// ─── Per-race DOTW scores ────────────────────────────────────────────────────

const raceKey = (season, round) => `${season}:${round}`;

/**
 * The car-relative part of a DOTW score (everything but the race result). The
 * monthly and season awards score results separately, so they read this to
 * avoid counting the finishing position twice.
 */
const performanceScore = (c) => c.performance ?? Math.round((c.score - (c.breakdown?.result ?? 0)) * 10) / 10;

function storeWeeklyScores(state, record, scored) {
  const a = ensureDriverAwards(state);
  const key = raceKey(scored.season, scored.round);
  const scores = {};
  for (const c of scored.candidates) if (c.eligible && Number.isFinite(c.score)) scores[c.name] = performanceScore(c);
  a.weekly = a.weekly.filter((w) => w.key !== key);
  a.weekly.push({ key, season: scored.season, round: scored.round, day: raceDayOf(record), scores });
  if (a.weekly.length > WEEKLY_KEEP) a.weekly.splice(0, a.weekly.length - WEEKLY_KEEP);
}

/** Every classified driver's DOTW score for a race: stored when the race was run, else scored now. */
function dotwScoresFor(state, record) {
  const season = num(record.season, 1);
  const hit = state.driverAwards.weekly.find((w) => w.key === raceKey(season, record.round));
  if (hit) return hit.scores;
  const { candidates } = scoreDriverOfTheWeek(record, {});
  return Object.fromEntries(candidates.filter((c) => c.eligible).map((c) => [c.name, performanceScore(c)]));
}

const gpRecords = (state, season) => (state.raceHistory || [])
  .filter((r) => num(r.season, 1) === season && r.type !== "sprint" && (r.driverResults || []).length)
  .sort((x, y) => x.round - y.round);

// ─── Weekly: Driver of the Week + Young Driver of the Week ──────────────────

/**
 * Young Driver of the Week from an already scored Grand Prix: the highest DOTW
 * score among drivers aged 23 or under OR with fewer than 35 starts before
 * this race. Independent of Driver of the Week (one driver can win both).
 */
export function processYoungDriverOfTheWeek(state, record, scored) {
  const a = ensureDriverAwards(state);
  const def = AWARDS.ydotw;
  const { season, round, candidates, cfg } = scored;
  const id = `ydotw-s${season}-r${round}`;
  a.history = a.history.filter((h) => h.id !== id);
  a.boosts = a.boosts.filter((b) => b.awardId !== id);
  a.devBoosts = a.devBoosts.filter((b) => b.awardId !== id);

  const drivers = gameDrivers(state);
  const young = candidates.filter((c) => {
    if (!c.eligible) return false;
    const d = drivers.get(c.name);
    return d && isYoungDriver(d, startsBeforeRace(d, season, round));
  }).sort((x, y) => y.score - x.score || x.finishPos - y.finishPos); // highest score, no points gate: a young driver can shine in a backmarker
  const top = young[0];
  if (!top || !(performanceScore(top) >= cfg.minScore)) return null;

  const d = drivers.get(top.name);
  const starts = startsBeforeRace(d, season, round);
  const r = def.rewards;
  const first = nextWeekend(state, season, round, 1);
  const last = nextWeekend(state, season, round, Math.max(1, r.boostWeekends));
  const devLast = nextWeekend(state, season, round, r.devRounds);
  const award = {
    id, type: "ydotw", season, round,
    raceName: record.name || `Round ${round}`, circuit: record.circuit || null,
    driver: top.name, team: top.team,
    gridPos: top.gridPos, gridEstimated: !!top.gridEstimated, expectedPos: top.expectedPos, finishPos: top.finishPos,
    score: top.score, components: top.components, breakdown: top.breakdown, details: top.details, weights: { ...cfg.weights },
    eligibility: { age: num(d.age, null), starts, reason: youngReason(d, starts) },
    baseOvr: baseOVR(d), boost: r.ratingBoost,
    appliesTo: { season: first.season, round: first.round, lastSeason: last.season, lastRound: last.round, weekends: r.boostWeekends },
    development: { mult: r.devMult, rounds: r.devRounds, season: first.season, round: first.round, lastSeason: devLast.season, lastRound: devLast.round },
    alsoDotw: scored.winner?.name === top.name,
    runnersUp: young.slice(1, 4).map((c) => ({ name: c.name, team: c.team, gridPos: c.gridPos, expectedPos: c.expectedPos, finishPos: c.finishPos, score: c.score })),
    day: raceDayOf(record),
  };
  a.history.push(award);
  a.boosts.push({ awardId: id, type: "ydotw", label: def.name, driver: top.name, amount: r.ratingBoost, season: first.season, round: first.round, lastSeason: last.season, lastRound: last.round });
  // Growth boost for the next rounds. A second win while one is live adds an overlapping
  // window: the lookup takes the strongest, so the duration extends and the multiplier stays 1.25×.
  a.devBoosts.push({ awardId: id, type: "ydotw", label: def.name, driver: top.name, mult: r.devMult, season: first.season, round: first.round, lastSeason: devLast.season, lastRound: devLast.round });
  return award;
}

/**
 * Every award due after a Grand Prix. Call once the race is in raceHistory and
 * race development has run, while state.season.round is still the round just
 * raced. Re-running the same race replaces its awards.
 */
export function processGrandPrixAwards(state, record) {
  if (!state || !record || record.type === "sprint") return { dotw: null, ydotw: null };
  ensureDriverAwards(state);
  const scored = scoreGrandPrix(state, record, DOTW_CONFIG);
  const dotw = processDriverOfTheWeek(state, record, DOTW_CONFIG, scored);
  storeWeeklyScores(state, record, scored);
  const ydotw = processYoungDriverOfTheWeek(state, record, scored);
  pruneBoosts(state);
  compactAwardHistory(state.driverAwards);
  return { dotw, ydotw };
}

// ─── Monthly: Driver of the Month ───────────────────────────────────────────

/**
 * Award Driver of the Month for every finished calendar month of the current
 * season that had a Grand Prix and has no award yet. A month is finished once
 * the season clock has moved into a later month (the announcement is made on
 * the first day of the next month); `final` treats every month as finished
 * (season end, so the last racing month still gets its award).
 * @returns the awards made by this call
 */
export function processMonthlyAwards(state, { final = false } = {}) {
  if (!state?.season) return [];
  const a = ensureDriverAwards(state);
  const season = num(state.season.year, 1);
  const today = num(state.season.currentDay, 1);
  const current = monthKeyOfDay(season, today);
  const since = a.monthlySince;

  const byMonth = new Map();
  for (const rec of gpRecords(state, season)) {
    const key = monthKeyOfDay(season, raceDayOf(rec));
    if (!byMonth.has(key)) byMonth.set(key, []);
    byMonth.get(key).push(rec);
  }

  const made = [];
  for (const [key, recs] of [...byMonth.entries()].sort(([x], [y]) => (x < y ? -1 : 1))) {
    if (!final && key >= current) continue;
    const id = `dotm-s${season}-${key}`;
    if (a.history.some((h) => h.id === id) || a.skipped.includes(id)) continue;
    const bounds = monthBounds(season, key);
    // Months that ended before this save had the awards system are never awarded after the fact
    if (season < num(since.season, 1) || (season === num(since.season, 1) && bounds.toDay < num(since.day, 1))) { a.skipped.push(id); continue; }

    const perRace = recs.map((rec) => raceFigures(rec, dotwScoresFor(state, rec)));
    const { candidates, minStarts } = scoreMonth(perRace);
    const top = candidates[0];
    if (!top || !(top.score > 0)) { a.skipped.push(id); continue; }

    const def = AWARDS.dotm;
    const announceKey = nextMonthKey(key);
    const win = monthBounds(season, announceKey);
    const d = gameDrivers(state).get(top.name);
    const award = {
      id, type: "dotm", season, month: key, monthLabel: monthLabel(key),
      announcedMonth: announceKey, announcedLabel: monthLabel(announceKey), day: win.fromDay,
      driver: top.name, team: top.team,
      score: top.score, breakdown: top.breakdown, components: top.components, penalty: top.penalty,
      weights: { ...SCORING_CONFIG.month.weights },
      stats: top.stats, races: top.races.map((r) => ({ ...r, name: recs.find((x) => x.round === r.round)?.name || `Round ${r.round}` })),
      rounds: recs.map((r) => r.round), minStarts,
      reasons: topReasons(top, SCORING_CONFIG.month.weights),
      baseOvr: d ? baseOVR(d) : null, boost: def.rewards.ratingBoost,
      appliesTo: { window: "days", season, fromDay: win.fromDay, toDay: win.toDay, month: announceKey },
      runnersUp: candidates.slice(1, 4).map((c) => ({ name: c.name, team: c.team, score: c.score, avgFinish: c.avgFinish })),
    };
    a.history.push(award);
    a.boosts.push({ awardId: id, type: "dotm", label: def.name, driver: top.name, amount: def.rewards.ratingBoost, window: "days", season, fromDay: win.fromDay, toDay: win.toDay });
    if (!a.pending.includes(id)) a.pending.push(id);
    made.push(award);
    announce(award);
  }
  if (made.length) pruneBoosts(state);
  return made;
}

// ─── Season end: Future Star, Driver of the Year, World Champion ────────────

const totalRoundsOf = (state) => num(state?.season?.totalRounds, 0) || (state?.season?.calendar || []).length || 24;
export const isSeasonComplete = (state) => num(state?.season?.round, 1) > totalRoundsOf(state);

/** Average car rank (1 = fastest) each team raced with over a set of records. */
function carRanks(records) {
  const sum = new Map(), n = new Map();
  for (const rec of records) {
    const teams = [...(rec.teamResults || [])].sort((x, y) => num(y.carPerformance, 80) - num(x.carPerformance, 80));
    teams.forEach((t, i) => { sum.set(t.team, (sum.get(t.team) || 0) + i + 1); n.set(t.team, (n.get(t.team) || 0) + 1); });
  }
  return new Map([...sum.entries()].map(([t, s]) => [t, Math.round((s / n.get(t)) * 10) / 10]));
}

const countBy = (list) => list.reduce((m, h) => ((m[h.driver] = (m[h.driver] || 0) + 1), m), {});
const ord = (n) => `P${n}`;
const ordinal = (n) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] || "th"}`;

function seasonWhy(type, c, carRank) {
  const s = c.stats || {};
  const lines = [];
  if (type === "wdc") {
    lines.push(`${s.points} points${s.wins ? `, ${s.wins} win${s.wins === 1 ? "" : "s"}` : ""}${s.podiums ? `, ${s.podiums} podium${s.podiums === 1 ? "" : "s"}` : ""} from ${s.starts} starts.`);
  }
  // Two cars per team: a car ranked N should put its better driver around P(2N − 1)
  if (carRank != null && s.position != null && s.position <= Math.round(carRank * 2) - 3) lines.push(`${ord(s.position)} in the championship with the ${ordinal(Math.round(carRank))}-fastest car on average.`);
  if (s.avgFinish != null && s.avgGrid != null && s.avgFinish < s.avgGrid - 0.5) lines.push(`Gained ground on Sundays: average start ${ord(s.avgGrid)}, average finish ${ord(s.avgFinish)}.`);
  if (s.ovrGain > 0.4) lines.push(`Improved by ${s.ovrGain} OVR during the season.`);
  if (s.dotwWins) lines.push(`${s.dotwWins} Driver of the Week award${s.dotwWins === 1 ? "" : "s"}.`);
  if (s.ydotwWins) lines.push(`${s.ydotwWins} Young Driver of the Week award${s.ydotwWins === 1 ? "" : "s"}.`);
  return lines.slice(0, 3);
}

function seasonAwardRecord(state, type, c, season, ctx) {
  const def = AWARDS[type];
  const d = gameDrivers(state).get(c.name);
  const weights = type === "futurestar" ? SCORING_CONFIG.futurestar.weights : SCORING_CONFIG.doty.weights;
  const carRank = ctx.carRanks.get(c.team) ?? null;
  return {
    id: `${type}-s${season}`, type, season,
    driver: c.name, team: c.team,
    score: c.score, breakdown: c.breakdown, components: c.components, penalty: c.penalty, weights: { ...weights },
    stats: { ...c.stats, carRank },
    eligibility: c.eligibility || null,
    reasons: topReasons(c, weights),
    why: seasonWhy(type, c, carRank),
    baseOvr: d ? baseOVR(d) : null, potential: d ? potentialRating(d) : null,
    rewards: { ...def.rewards },
    runnersUp: (ctx.ranked || []).filter((x) => x.name !== c.name).slice(0, 3).map((x) => ({ name: x.name, team: x.team, score: x.score, position: x.position ?? x.stats?.position ?? null })),
    day: num(state.season?.currentDay, null),
  };
}

/**
 * Evaluate the season-end awards once the final Grand Prix is done. Runs once
 * per season: later calls return the stored result. `force` recomputes, but
 * only while none of that season's permanent rewards has been applied.
 * @returns {{ season, awards: Award[] (ceremony order), processed: boolean } | null}
 */
export function processSeasonAwards(state, { force = false } = {}) {
  if (!state?.season || !isSeasonComplete(state)) return null;
  const a = ensureDriverAwards(state);
  const season = num(state.season.year, 1);
  const prior = a.seasons[season];
  const applied = Object.values(a.rewards).some((r) => r.season === season && /^(wdc|doty|futurestar)-/.test(r.id));
  if (prior?.processed && (!force || applied)) return { season, awards: seasonAwards(state, season), processed: false };

  // The last racing month closes with the season
  processMonthlyAwards(state, { final: true });

  const records = gpRecords(state, season);
  if (!records.length) return null;
  const ids = CEREMONY_ORDER.map((t) => `${t}-s${season}`);
  a.history = a.history.filter((h) => !ids.includes(h.id));
  a.devBoosts = a.devBoosts.filter((b) => !ids.includes(b.awardId));

  const perRace = records.map((rec) => raceFigures(rec, dotwScoresFor(state, rec)));
  const order = getDriverOrder(state).map((d) => d.name);
  const seasonHist = a.history.filter((h) => h.season === season);
  const dotwWins = countBy(seasonHist.filter((h) => awardTypeOf(h) === "dotw"));
  const ydotwWins = countBy(seasonHist.filter((h) => awardTypeOf(h) === "ydotw"));
  const ctxBase = { order, carRanks: carRanks(records) };

  const doty = scoreDriverOfYear(perRace, { order, dotwWins });
  const fs = scoreFutureStar(perRace, { drivers: gameDrivers(state), season, order, ydotwWins });
  const made = [];

  const fsTop = fs.candidates[0];
  if (fsTop && fsTop.score > 0) {
    const rec = seasonAwardRecord(state, "futurestar", fsTop, season, { ...ctxBase, ranked: fs.candidates });
    const r = AWARDS.futurestar.rewards;
    rec.development = { mult: r.devMult, rounds: r.devRounds, season: season + 1, round: 1, lastSeason: season + 1, lastRound: r.devRounds };
    a.devBoosts.push({ awardId: rec.id, type: "futurestar", label: AWARDS.futurestar.name, driver: rec.driver, mult: r.devMult, season: season + 1, round: 1, lastSeason: season + 1, lastRound: r.devRounds });
    made.push(rec);
  }
  const dotyTop = doty.candidates[0];
  if (dotyTop && dotyTop.score > 0) made.push(seasonAwardRecord(state, "doty", dotyTop, season, { ...ctxBase, ranked: doty.candidates }));

  const champ = getDriverOrder(state)[0];
  if (champ && num(champ.points, 0) > 0) {
    const c = doty.candidates.find((x) => x.name === champ.name)
      || { name: champ.name, team: champ.team, score: null, breakdown: {}, components: {}, stats: { points: champ.points, position: 1 } };
    const rec = seasonAwardRecord(state, "wdc", c, season, { ...ctxBase, ranked: [] });
    rec.score = null; // the title is the criterion
    rec.alsoDoty = dotyTop?.name === champ.name;
    rec.runnersUp = getDriverOrder(state).slice(1, 4).map((x, i) => ({ name: x.name, team: x.team, points: x.points, position: i + 2 }));
    made.push(rec);
  }
  a.history.push(...made);
  a.seasons[season] = { processed: true, ids: made.map((m) => m.id), ceremonySeen: Boolean(prior?.ceremonySeen), day: num(state.season.currentDay, null) };
  return { season, awards: seasonAwards(state, season), processed: true };
}

/** A season's end-of-season awards in ceremony order. */
export function seasonAwards(state, season) {
  const list = (state?.driverAwards?.history || []).filter((h) => h.season === season && CEREMONY_ORDER.includes(h.type));
  return CEREMONY_ORDER.map((t) => list.find((h) => h.type === t)).filter(Boolean);
}

export function ceremonyPending(state, season) {
  const s = state?.driverAwards?.seasons?.[season];
  return Boolean(s?.processed && !s.ceremonySeen && s.ids?.length);
}
export function markCeremonySeen(state, season) {
  const a = ensureDriverAwards(state);
  if (a.seasons[season]) a.seasons[season].ceremonySeen = true;
}

// ─── Season rollover: permanent rewards ─────────────────────────────────────

function locate(state, name) {
  const roster = gameDrivers(state).get(name);
  if (roster) return { driver: roster, free: false };
  const f = state.transferMarket ? findDriver(state, name) : null;
  return f?.driver ? { driver: f.driver, free: f.role === "free" } : null;
}

/**
 * Apply the permanent rewards of a finished season (and any earlier ones still
 * waiting because the driver could not be found): Future Star, Driver of the
 * Year and World Champion OVR + potential, and +1 potential for every three
 * Young Driver of the Week awards a driver won that season. Each reward is in
 * the ledger once applied, so this is safe to call any number of times.
 * Call after the age curve and before the season counter advances.
 * @returns the rewards applied by this call
 */
export function applySeasonAwardRewards(state, season = num(state?.season?.year, 1)) {
  const a = ensureDriverAwards(state);
  processSeasonAwards(state);
  const applied = [];
  const give = (driverName, reward) => {
    if (a.rewards[reward.id]) return;
    const loc = locate(state, driverName);
    if (!loc) return; // stays pending; retried at the next rollover
    const entry = applyPermanentReward(state, loc.driver, reward);
    if (loc.free) recordPool(state, loc.driver);
    applied.push(entry);
  };

  for (const h of a.history) {
    if (!["wdc", "doty", "futurestar"].includes(h.type) || num(h.season, 0) > season) continue;
    const def = AWARDS[h.type];
    give(h.driver, { id: h.id, awardId: h.id, type: h.type, season: h.season, label: `${def.name} S${h.season}`, ovr: def.rewards.ovr, potential: def.rewards.potential });
  }

  const ms = AWARDS.ydotw.rewards.milestone;
  const seasons = new Set(a.history.filter((h) => awardTypeOf(h) === "ydotw" && num(h.season, 0) <= season).map((h) => h.season));
  for (const s of seasons) {
    const counts = countBy(a.history.filter((h) => awardTypeOf(h) === "ydotw" && h.season === s));
    for (const [name, n] of Object.entries(counts)) {
      const steps = Math.floor(n / ms.every);
      if (steps > 0) give(name, { id: `ydotw-milestone-s${s}-${name}`, type: "ydotw-milestone", season: s, label: `${n} Young Driver of the Week awards S${s}`, potential: steps * ms.potential });
    }
  }
  for (const h of a.history) {
    const entry = a.rewards[h.id];
    if (entry && !h.rewardApplied) h.rewardApplied = { ovr: entry.ovr.applied, potential: entry.potential.applied };
  }
  return applied;
}

// ─── Read models ─────────────────────────────────────────────────────────────

/** Is the award's effect live right now (rating boost, growth boost, or reigning season title)? */
export function isAwardActive(state, award) {
  if (!award) return false;
  const now = nowOf(state);
  const a = state?.driverAwards;
  if ((a?.boosts || []).some((b) => b.awardId === award.id && boostActive(b, now))) return true;
  if ((a?.devBoosts || []).some((b) => b.awardId === award.id && boostActive(b, now))) return true;
  return false;
}

/** A season title stays the driver's headline card through the following season. */
function isReigning(state, award) {
  if (awardDef(award.type)?.category !== "season") return false;
  const year = num(state?.season?.year, 1);
  return award.season === year || award.season === year - 1;
}

/** Every award a driver has earned, newest first (all types). */
export function driverAwardList(state, name) {
  return (state?.driverAwards?.history || [])
    .filter((h) => h.driver === name)
    .sort((x, y) => num(y.season, 0) - num(x.season, 0) || num(y.day, 0) - num(x.day, 0) || num(awardDef(awardTypeOf(y))?.prestige, 0) - num(awardDef(awardTypeOf(x))?.prestige, 0));
}

/**
 * The edition a driver's main card shows: the most prestigious award that is
 * currently relevant (a live temporary boost, or a season title from this or
 * last season). Older editions stay in the collection.
 */
export function featuredAward(state, name) {
  let best = null;
  for (const h of driverAwardList(state, name)) {
    const relevant = isReigning(state, h) || (awardDef(awardTypeOf(h))?.category !== "season" && (state?.driverAwards?.boosts || []).some((b) => b.awardId === h.id && boostActive(b, nowOf(state))));
    if (!relevant) continue;
    if (!best || num(awardDef(awardTypeOf(h))?.prestige, 0) > num(awardDef(awardTypeOf(best))?.prestige, 0)) best = h;
  }
  return best;
}

/** Short "when" label for any award: "S1 R5 Monaco GP", "S1 · June 2026", "Season 1". */
export function awardWhen(award) {
  if (!award) return "";
  const t = awardTypeOf(award);
  if (t === "dotm") return `S${award.season} · ${award.monthLabel || award.month}`;
  if (awardDef(t)?.category === "season") return `Season ${award.season}`;
  return `S${award.season} R${award.round}${award.raceName ? ` · ${award.raceName}` : ""}`;
}

/** What the award gave, as a short line, using the stored record (applied amounts when known). */
export function awardRewardLine(award) {
  const t = awardTypeOf(award);
  const def = awardDef(t);
  if (!def) return "";
  const r = def.rewards;
  const parts = [];
  if (r.ratingBoost) parts.push(`+${award.boost ?? r.ratingBoost} OVR ${t === "dotm" ? `in ${award.announcedLabel || "the next month"}` : "next weekend"}`);
  if (r.ovr) parts.push(`+${award.rewardApplied?.ovr ?? r.ovr} OVR`);
  if (r.potential) parts.push(`+${award.rewardApplied?.potential ?? r.potential} potential`);
  if (r.devMult) parts.push(`${r.devMult}× growth, ${r.devRounds} GPs`);
  return parts.join(" · ");
}

/** The calendar month a season day falls in, for screens ("June 2026"). */
export const monthOfDay = (season, day) => monthLabel(monthKeyOf(getSeasonDate(season, day)));
