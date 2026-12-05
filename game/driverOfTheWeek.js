/**
 * driverOfTheWeek.js
 * ──────────────────
 * Driver of the Week: after every Grand Prix the driver who did the most
 * relative to expectations is named, and earns a temporary rating boost for
 * the NEXT race weekend only.
 *
 * Scoring (configurable, DOTW_CONFIG):
 *   A. Position gain      grid − finish, normalised by `gainScale` places
 *   B. Vs expectation     expected − finish, in units of the expected spread
 *   C. Start difficulty   how deep in the grid they started × how much of the
 *                         possible gain they actually made (so starting at the
 *                         back and staying there earns nothing)
 *   score = 100 × (0.35·A + 0.50·B + 0.15·C). Higher is better.
 *
 * Expected finish comes from the game's existing results model
 * (driverDevelopment.expectedResults, trained on real Grand Prix results):
 * the expected finish for this car's pace rank FROM this grid slot. It is
 * nudged by the driver's rating against the field. Without the learned model
 * the documented fallback is the midpoint of the grid slot and the car's
 * expected finish.
 *
 * DNF / DSQ / unclassified drivers are not eligible.
 *
 * Storage: state.driverAwards = { v, history: Award[], boosts: Boost[] }
 *   Boosts are kept apart from driver attributes. A boost targets one
 *   { season, round }; it is active only while state.season is on that round
 *   (the whole weekend: practice, qualifying, sprint, race), so it applies
 *   once, can't stack (one award per round, one target round per award) and
 *   lapses on its own when the round advances. Base ratings are never touched.
 */
import { expectedResults, computeOVR } from "./driverDevelopment.js";

export const DOTW_CONFIG = {
  weights: { gain: 0.35, expectation: 0.5, difficulty: 0.15 },
  /** Places gained that count as a full-strength gain component (1.0). */
  gainScale: 10,
  /** Expected-finish shift per OVR point above/below the field average (places). 0 disables. */
  abilityPlacesPerOvr: 0.1,
  /** Rain makes results noisier, so a given margin over expectation counts for less. */
  wetSpreadMult: 1.2,
  /** Softness of the expectation component: tanh(delta / (spread × this)). */
  expectationSoftness: 1.5,
  /** No award if the best score is below this (nobody genuinely outperformed). */
  minScore: 5,
  /** OVR points granted. Applied to every rated attribute, which moves OVR by exactly this. */
  boost: 2,
  /** How many following race weekends the boost covers. */
  durationWeekends: 1,
  historyLimit: 240,
};

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const r1 = (v) => Math.round(v * 10) / 10;
const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);

// ─── State ───────────────────────────────────────────────────────────────────

export function ensureDriverAwards(state) {
  if (!state) return null;
  const a = state.driverAwards;
  if (!a || typeof a !== "object") {
    state.driverAwards = { v: 1, history: [], boosts: [] };
  } else {
    if (!Array.isArray(a.history)) a.history = [];
    if (!Array.isArray(a.boosts)) a.boosts = [];
    a.v = a.v || 1;
  }
  return state.driverAwards;
}

const roundKey = (season, round) => num(season, 1) * 1000 + num(round, 1);

/** The weekend after `round` of `season` (rolls into round 1 of the next season). */
export function nextWeekend(state, season, round, steps = 1) {
  const total = num(state?.season?.totalRounds, 0) || (state?.season?.calendar || []).length || 24;
  let s = num(season, 1), r = num(round, 1);
  for (let i = 0; i < steps; i++) {
    r += 1;
    if (r > total) { s += 1; r = 1; }
  }
  return { season: s, round: r };
}

// ─── Scoring (pure) ──────────────────────────────────────────────────────────

/**
 * Score every driver in a Grand Prix record (game/raceHistory.js).
 * @param record      race record with driverResults (gridPos, finishPos, retired, classified, disqualified)
 * @param ratings     optional { [driverName]: overall } used for the ability adjustment
 * @param config      DOTW_CONFIG overrides
 * @returns {{ candidates: Candidate[], winner: Candidate|null, learned: boolean }}
 */
export function scoreDriverOfTheWeek(record, ratings = {}, config = DOTW_CONFIG) {
  const cfg = { ...DOTW_CONFIG, ...config, weights: { ...DOTW_CONFIG.weights, ...(config?.weights || {}) } };
  const results = record?.driverResults || [];
  if (!results.length || record?.type === "sprint") return { candidates: [], winner: null, learned: false };

  const field = results.length;
  const classified = results.filter((r) => !(r.retired && !r.classified) && !r.disqualified).length || field;
  const teams = [...(record.teamResults || [])].sort((a, b) => num(b.carPerformance, 80) - num(a.carPerformance, 80));
  const rated = results.map((r) => num(ratings[r.name], NaN)).filter(Number.isFinite);
  const meanOvr = rated.length ? rated.reduce((s, v) => s + v, 0) / rated.length : null;
  const wet = record.weather === "wet";
  let learned = false;

  const scored = results.map((r) => {
    const base = { name: r.name, team: r.team, gridPos: Number.isFinite(r.gridPos) && r.gridPos > 0 ? r.gridPos : null, finishPos: r.finishPos };
    if (r.disqualified) return { ...base, eligible: false, status: "DSQ", score: null };
    if (r.retired) return { ...base, eligible: false, status: r.classified ? "DNF (classified)" : "DNF", score: null };

    const teamRank = Math.max(0, teams.findIndex((t) => t.team === r.team));
    const carRank = teams.length > 1 ? teamRank / (teams.length - 1) : 0.5;
    const exp = expectedResults(carRank, field, base.gridPos, classified);
    learned = learned || !!exp.learned;
    const grid = base.gridPos ?? Math.round(clamp(exp.grid, 1, field));
    const gridEstimated = base.gridPos == null;

    let expected = exp.fromGrid != null ? exp.fromGrid : (grid + exp.finish) / 2;
    const ovr = num(ratings[r.name], NaN);
    if (meanOvr != null && Number.isFinite(ovr) && cfg.abilityPlacesPerOvr) expected -= (ovr - meanOvr) * cfg.abilityPlacesPerOvr;
    const spread = num(exp.sdFromGrid, num(exp.sdFinish, 3.4)) * (wet ? cfg.wetSpreadMult : 1);
    return { ...base, grid, gridEstimated, rawExpected: expected, spread, eligible: true };
  });

  // The results model is trained on real races, so its raw numbers carry average
  // attrition (front-runners "expected" to slip, backmarkers to gain). Convert
  // them to an expected finishing ORDER across the classified field so that
  // finishing where everyone was predicted to scores zero for the whole grid.
  const live = scored.filter((c) => c.eligible).sort((a, b) => a.rawExpected - b.rawExpected);
  live.forEach((c, i) => { c.expectedRank = i + 1; });
  // Compare like with like: the order among the same eligible drivers (a DSQ'd car ahead doesn't count against anyone)
  [...live].sort((a, b) => a.finishPos - b.finishPos).forEach((c, i) => { c.finishRank = i + 1; });

  const candidates = scored.map((c) => {
    if (!c.eligible) return c;
    const { grid, gridEstimated, spread } = c;
    const expected = c.expectedRank;
    const finish = c.finishPos;

    const gain = clamp((grid - finish) / cfg.gainScale, -1, 1);
    const expectation = Math.tanh((expected - c.finishRank) / (spread * cfg.expectationSoftness));
    const depth = field > 1 ? (grid - 1) / (field - 1) : 0;
    const progress = grid > 1 ? clamp((grid - finish) / (grid - 1), 0, 1) : 0;
    const difficulty = depth * progress;

    const w = cfg.weights;
    const score = 100 * (w.gain * gain + w.expectation * expectation + w.difficulty * difficulty);
    return {
      name: c.name, team: c.team, finishPos: finish, gridPos: grid, gridEstimated, eligible: true, status: "Classified",
      expectedPos: r1(expected), score: r1(score),
      components: { gain: r1(gain * 100) / 100, expectation: r1(expectation * 100) / 100, difficulty: r1(difficulty * 100) / 100 },
    };
  });

  const ranked = candidates
    .filter((c) => c.eligible)
    .sort((a, b) => b.score - a.score || b.components.expectation - a.components.expectation || a.finishPos - b.finishPos);
  const top = ranked[0];
  const winner = top && top.score >= cfg.minScore ? top : null;
  return { candidates: [...ranked, ...candidates.filter((c) => !c.eligible)], winner, learned };
}

// ─── Awards and boosts ───────────────────────────────────────────────────────

/** Every driver object in the game (player, AI, academy), by name. */
function allDrivers(state) {
  const teams = [state?.team, ...(state?.aiTeams || [])].filter(Boolean);
  const out = new Map();
  for (const t of teams) {
    for (const d of [...(t.drivers || []), t.reserveDriver].filter(Boolean)) out.set(d.name, d);
  }
  return out;
}

/** Remove boosts whose target weekend has passed. */
export function pruneBoosts(state) {
  const a = ensureDriverAwards(state);
  const now = roundKey(state?.season?.year, state?.season?.round);
  a.boosts = a.boosts.filter((b) => roundKey(b.lastSeason ?? b.season, b.lastRound ?? b.round) >= now);
  return a.boosts;
}

/**
 * Score a finished Grand Prix and record the award. Idempotent: processing the
 * same season + round again replaces the earlier award and its boost.
 * Call while state.season.round is still the round just raced.
 */
export function processDriverOfTheWeek(state, record, config = DOTW_CONFIG) {
  if (!state || !record || record.type === "sprint") return null;
  const cfg = { ...DOTW_CONFIG, ...config };
  const a = ensureDriverAwards(state);
  const season = num(record.season, num(state.season?.year, 1));
  const round = num(record.round, num(state.season?.round, 1));
  const id = `dotw-s${season}-r${round}`;

  // Ratings as they raced (base + any boost active this weekend)
  const drivers = allDrivers(state);
  const ratings = {};
  for (const r of record.driverResults || []) {
    const d = drivers.get(r.name);
    if (d) ratings[r.name] = computeOVR(d) + boostAmountAt(state, r.name, season, round);
  }

  const { candidates, winner, learned } = scoreDriverOfTheWeek(record, ratings, cfg);
  a.history = a.history.filter((h) => h.id !== id);
  a.boosts = a.boosts.filter((b) => b.awardId !== id);
  pruneBoosts(state);
  if (!winner) return null;

  const first = nextWeekend(state, season, round, 1);
  const last = nextWeekend(state, season, round, Math.max(1, cfg.durationWeekends));
  const d = drivers.get(winner.name);
  const award = {
    id, season, round,
    raceName: record.name || `Round ${round}`,
    circuit: record.circuit || null,
    driver: winner.name,
    team: winner.team,
    gridPos: winner.gridPos,
    gridEstimated: !!winner.gridEstimated,
    expectedPos: winner.expectedPos,
    finishPos: winner.finishPos,
    score: winner.score,
    components: winner.components,
    baseOvr: d ? computeOVR(d) : null,
    boost: cfg.boost,
    appliesTo: { season: first.season, round: first.round, lastSeason: last.season, lastRound: last.round, weekends: Math.max(1, cfg.durationWeekends) },
    learnedModel: learned,
    runnersUp: candidates.filter((c) => c.eligible && c.name !== winner.name).slice(0, 3)
      .map((c) => ({ name: c.name, team: c.team, gridPos: c.gridPos, expectedPos: c.expectedPos, finishPos: c.finishPos, score: c.score })),
    day: state.season?.currentDay ?? null,
  };
  a.history.push(award);
  if (a.history.length > cfg.historyLimit) a.history.splice(0, a.history.length - cfg.historyLimit);

  a.boosts.push({
    awardId: id, driver: winner.name, amount: cfg.boost,
    season: first.season, round: first.round,
    lastSeason: last.season, lastRound: last.round,
  });
  return award;
}

function boostAt(state, name, season, round) {
  const boosts = state?.driverAwards?.boosts;
  if (!name || !Array.isArray(boosts) || !boosts.length) return null;
  const k = roundKey(season, round);
  // One award per round and one target window per award, so at most one boost can
  // match; take the largest defensively rather than summing (no stacking).
  let best = null;
  for (const b of boosts) {
    if (b.driver !== name) continue;
    const from = roundKey(b.season, b.round);
    const to = roundKey(b.lastSeason ?? b.season, b.lastRound ?? b.round);
    if (k >= from && k <= to && (!best || b.amount > best.amount)) best = b;
  }
  return best;
}
const boostAmountAt = (state, name, season, round) => num(boostAt(state, name, season, round)?.amount, 0);

/** The boost active for this driver on the current weekend, with its award, or null. */
export function getActiveBoost(state, name) {
  const b = boostAt(state, name, state?.season?.year, state?.season?.round);
  if (!b) return null;
  const award = state.driverAwards.history.find((h) => h.id === b.awardId) || null;
  const left = Math.max(1, roundKey(b.lastSeason ?? b.season, b.lastRound ?? b.round) - roundKey(state.season.year, state.season.round) + 1);
  return { amount: num(b.amount, 0), award, weekendsLeft: Math.min(left, award?.appliesTo?.weekends ?? left) };
}

/**
 * Attribute points to add for the current weekend. Used by the race
 * simulation (paceModel, qualifying, practice). 0 when no boost applies.
 */
export function driverBoost(state, name) {
  return boostAmountAt(state, name, state?.season?.year, state?.season?.round);
}

/** { base, boost, effective } overall for display. */
export function effectiveOverall(state, driver) {
  const base = computeOVR(driver);
  const boost = driverBoost(state, driver?.name);
  return { base, boost, effective: base + boost };
}

export function awardHistory(state, { season = null, driver = null } = {}) {
  const list = state?.driverAwards?.history || [];
  return list
    .filter((h) => (season == null || h.season === season) && (driver == null || h.driver === driver))
    .sort((a, b) => roundKey(b.season, b.round) - roundKey(a.season, a.round));
}

export function awardFor(state, season, round) {
  return (state?.driverAwards?.history || []).find((h) => h.season === season && h.round === round) || null;
}
