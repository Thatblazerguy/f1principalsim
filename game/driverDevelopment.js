/**
 * driverDevelopment.js
 * ────────────────────
 * Driver ratings, in-season progression and team principal training.
 *
 *   OVR            weighted mean of eight attributes (DEV_ATTRIBUTES)
 *   Race growth    after every Grand Prix each driver's performance is scored
 *                  against what their car should have achieved. Good weekends
 *                  earn XP, confidence and small attribute gains in the skills
 *                  they showed; poor ones cost confidence (and so slow growth)
 *                  but never take rating away. Age decline stays at season end
 *                  (seasonRollover.progressDriver).
 *   Training       programmes bought by the player, paid up front, delivered
 *                  gradually over a number of race weekends.
 *
 * Guard rails against rating inflation:
 *   - growth scales with headroom to the driver's potential, age, work ethic
 *     and confidence; a driver at their potential stops improving
 *   - an attribute can't pass min(99, potential + 3)
 *   - per-season caps on OVR gained from racing and from training
 *   - each race is processed once (ledger keyed by season + round)
 *
 * Everything here is deterministic: no random numbers. The same results give
 * the same development.
 *
 * Race grading and the learning curve come from the results models trained on
 * 1950–2022 Grand Prix results (strategy_ml/race_intel/train_results.py),
 * read from the bundled model only so a save always develops the same way.
 * Without them the original hand-set expectations are used.
 */

import { RACE_INTEL_MODEL } from "../data/raceIntelModel.js";
import { careerAge, formGrowthFactor, headroomToCap, updateForm, markSeasonStart, baseOVR, baseOVRExact, potentialRating, ratingSummary, toRating } from "./driverRatings.js";
import { devMultiplierAt } from "./awards/awardBoosts.js";

// ─── Attributes and OVR ──────────────────────────────────────────────────────

export const DEV_ATTRIBUTES = [
  { key: "pace", label: "Race pace", short: "PAC", weight: 0.18 },
  { key: "quali", label: "Qualifying", short: "QUA", weight: 0.15 },
  { key: "tyre", label: "Tyre management", short: "TYR", weight: 0.13 },
  { key: "racecraft", label: "Racecraft", short: "RCR", weight: 0.12 },
  { key: "consistency", label: "Consistency", short: "CON", weight: 0.15 },
  { key: "wet", label: "Wet weather", short: "WET", weight: 0.09 },
  { key: "overtaking", label: "Overtaking", short: "OVT", weight: 0.1 },
  { key: "defending", label: "Defensive driving", short: "DEF", weight: 0.08 },
];
export const DEV_ATTRIBUTE_KEYS = DEV_ATTRIBUTES.map((a) => a.key);
const WEIGHT = Object.fromEntries(DEV_ATTRIBUTES.map((a) => [a.key, a.weight]));

export const ATTR_MIN = 40;
export const ATTR_MAX = 99;

/** Caps, in OVR points per season. */
export const RACE_GROWTH_SEASON_CAP = 1.5;
export const TRAINING_GROWTH_SEASON_CAP = 1.2;
/** OVR-equivalent growth from one race at the best possible multipliers. */
const BASE_RACE_GROWTH = 0.08;
const HISTORY_LIMIT = 80;
const LEDGER_LIMIT = 200;
const DEFAULT_CONFIDENCE = 60;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const r1 = (v) => Math.round(v * 10) / 10;
const r2 = (v) => Math.round(v * 100) / 100;
const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);

function hash(str) {
  let h = 2166136261;
  for (const c of String(str)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

/** Attribute value with the legacy fallbacks (overtaking/defending come from racecraft). */
export function attr(driver, key) {
  if (!driver) return 70;
  const v = Number(driver[key]);
  if (Number.isFinite(v)) return v;
  if (key === "overtaking" || key === "defending") return num(driver.racecraft, num(driver.pace, 70));
  return num(driver.pace, 70);
}

/** Unrounded weighted rating: used for all gain accounting so small gains still count toward the caps. */
function rawOVR(driver) {
  if (!driver) return 0;
  return DEV_ATTRIBUTES.reduce((s, a) => s + attr(driver, a.key) * a.weight, 0);
}

/** Weighted rating to two decimals (for the progression graph and history). */
export function computeOVRExact(driver) {
  return r2(rawOVR(driver));
}

/** Overall rating shown in the game (whole number). */
export function computeOVR(driver) {
  return Math.round(computeOVRExact(driver));
}

export function potentialOf(driver) {
  const ovr = computeOVR(driver);
  const p = Number(driver?.potentialCeiling);
  return Number.isFinite(p) ? Math.max(Math.round(p), ovr) : Math.min(99, ovr + 3);
}

const attrCap = (driver) => Math.min(ATTR_MAX, potentialOf(driver) + 3);

// ─── Per-driver development record ───────────────────────────────────────────

/**
 * Give a driver the development fields this system needs. Safe on old saves:
 * overtaking and defending are derived from racecraft (plus a small,
 * name-seeded spread) the first time, so nothing changes on load beyond
 * filling the gaps. Returns the driver's `dev` record.
 */
export function ensureDriverDev(driver) {
  if (!driver) return null;
  const rc = num(driver.racecraft, num(driver.pace, 70));
  if (!Number.isFinite(Number(driver.overtaking))) {
    const h = hash(`${driver.name}:ovt`);
    const lean = (num(driver.pace, rc) - rc) * 0.25;
    driver.overtaking = r1(clamp(rc + ((h % 7) - 3) * 0.7 + lean, ATTR_MIN, ATTR_MAX));
  }
  if (!Number.isFinite(Number(driver.defending))) {
    const h = hash(`${driver.name}:def`);
    const lean = (num(driver.consistency, rc) - rc) * 0.25;
    driver.defending = r1(clamp(rc + ((h % 7) - 3) * 0.7 + lean, ATTR_MIN, ATTR_MAX));
  }
  if (!driver.dev || typeof driver.dev !== "object") {
    const age = num(driver.age, 27);
    const isF1 = (driver.category || "F1") === "F1";
    driver.dev = {
      v: 1,
      xp: 0,
      // Career starts are not tracked by older saves: estimate from age
      starts: isF1 ? Math.max(0, Math.round((age - 19.5) * 18)) : 0,
      confidence: DEFAULT_CONFIDENCE,
      history: [],
      training: null,
      trainingLog: [],
      seasonGain: {},
      lastRaceKey: null,
    };
  }
  const dev = driver.dev;
  dev.history = Array.isArray(dev.history) ? dev.history : [];
  dev.trainingLog = Array.isArray(dev.trainingLog) ? dev.trainingLog : [];
  dev.seasonGain = dev.seasonGain && typeof dev.seasonGain === "object" ? dev.seasonGain : {};
  dev.confidence = num(dev.confidence, DEFAULT_CONFIDENCE);
  dev.xp = num(dev.xp, 0);
  dev.starts = num(dev.starts, 0);
  return dev;
}

/** Experience 0–100 from career starts (about five seasons to max out). */
export function experienceOf(driver) {
  const dev = driver?.dev;
  return clamp(Math.round(num(dev?.starts, 0) / 1.2), 0, 100);
}

function seasonGain(dev, season) {
  const key = String(season);
  if (!dev.seasonGain[key]) dev.seasonGain[key] = { race: 0, training: 0 };
  return dev.seasonGain[key];
}

// ─── Results models (real F1 results, 1990–2022) ────────────────────────────

const validLinear = (m) => Boolean(m && Array.isArray(m.features) && Array.isArray(m.coef) && m.features.length === m.coef.length && Number.isFinite(m.intercept));
const RESULTS = (() => {
  const r = RACE_INTEL_MODEL?.results;
  return r && validLinear(r.expectedFinish) && validLinear(r.fromGrid) && validLinear(r.expectedGrid) ? r : null;
})();

/** Share of the field (0 first … 1 last) a linear results model predicts. */
function shareFrom(m, carRank, grid = 0) {
  const v = { car_rank: carRank, car_rank_sq: carRank * carRank, grid, grid_sq: grid * grid, car_x_grid: carRank * grid, modern: 1 };
  return clamp(m.features.reduce((s, f, i) => s + m.coef[i] * num(v[f], 0), m.intercept), 0, 1);
}

/**
 * Where a car of this rank should finish and qualify, and what a driver should
 * make of their grid slot. carRank: 0 = fastest team, 1 = slowest.
 */
export function expectedResults(carRank, field, gridPos = null, classified = field) {
  const span = Math.max(1, field - 1);
  const finSpan = Math.max(1, Math.min(field, classified) - 1); // finishes are spread over the classified cars
  if (!RESULTS) {
    const exp = clamp(carRank * (field - 1) * 0.9 + 1.5, 1, field);
    return { finish: exp, grid: exp, fromGrid: null, sdFinish: 3.4, sdGrid: 3.4, learned: false };
  }
  const scale = span / 19; // residual spreads were measured on ~20-car fields
  const grid = Number.isFinite(gridPos) && gridPos > 0 ? clamp((gridPos - 1) / span, 0, 1) : null;
  return {
    finish: 1 + shareFrom(RESULTS.expectedFinish, carRank) * finSpan,
    grid: 1 + shareFrom(RESULTS.expectedGrid, carRank) * span,
    fromGrid: grid == null ? null : 1 + shareFrom(RESULTS.fromGrid, carRank, grid) * finSpan,
    sdFinish: num(RESULTS.expectedFinish.residualSdPlaces, 3.4) * finSpan / 19,
    sdGrid: num(RESULTS.expectedGrid.residualSdPlaces, 2.9) * scale,
    sdFromGrid: num(RESULTS.fromGrid.residualSdPlaces, 3.3) * finSpan / 19,
    learned: true,
  };
}

/**
 * Learning-curve multiplier on growth from career starts. Real drivers find
 * about half a percent of lap time on their teammates over their first ~60
 * starts, most of it in the first ten; the factor follows the improvement
 * still to come (1 = settled, up to 1.5 for a debutant).
 */
export function experienceGrowthFactor(starts) {
  const e = RESULTS?.experience;
  if (!e || !Array.isArray(e.bins) || !Array.isArray(e.improvementToComePct)) return 1;
  const s = Math.max(0, num(starts, 0));
  const { bins, improvementToComePct: left } = e;
  const total = left[0] || 0;
  if (!(total > 0)) return 1;
  let v = left[left.length - 1];
  for (let i = 0; i < bins.length - 1; i++) {
    if (s < bins[i + 1]) { v = left[i] + (left[i + 1] - left[i]) * (s - bins[i]) / (bins[i + 1] - bins[i]); break; }
  }
  return 1 + 0.5 * clamp(v / total, 0, 1);
}

export function resultsModelInfo() {
  if (!RESULTS) return null;
  return { ...RESULTS.source, maeFinish: RESULTS.expectedFinish.metrics?.maePlaces, maeFromGrid: RESULTS.fromGrid.metrics?.maePlaces };
}

/** Age multiplier on growth: young drivers learn fastest, veterans barely move. */
export function ageGrowthFactor(age) {
  const a = num(age, 27);
  if (a <= 21) return RESULTS ? 1.1 : 1.25; // the learning curve covers a rookie's fast early gains
  if (a <= 24) return 1.0;
  if (a <= 27) return 0.75;
  if (a <= 30) return 0.4;
  if (a <= 33) return 0.3;
  return 0.15;
}

/**
 * How readily this driver turns work into rating, 0–~1.4, with its parts for
 * the UI. Headroom to potential dominates: at the ceiling growth is zero.
 */
export function growthFactor(driver) {
  const dev = ensureDriverDev(driver);
  const room = Math.max(0, potentialOf(driver) - rawOVR(driver));
  // Career age: early developers and late bloomers read the curve differently
  const ageF = ageGrowthFactor(careerAge(driver));
  const roomF = clamp(room / 8, 0, 1);
  const traits = driver.hiddenTraits || {};
  const workF = clamp(((num(traits.workEthic, 75) + num(traits.professionalism, 75)) / 2) / 75, 0.8, 1.2);
  const confF = 0.85 + clamp(dev.confidence, 0, 100) / 100 * 0.3;
  const expF = experienceGrowthFactor(dev.starts);
  // Form (game/driverRatings.js): a driver on a run learns faster
  const formF = formGrowthFactor(driver);
  return { total: ageF * expF * roomF * workF * confF * formF, ageF, expF, roomF, workF, confF, formF, room: r1(room) };
}

/**
 * Add `points` of OVR-equivalent growth spread over attributes by `weights`
 * (relative). Respects the attribute cap. Returns { gained (OVR), changes }.
 */
function applyGrowth(driver, points, weights) {
  // Base OVR never passes 95 (driverRatings.UNIT_CAP)
  points = Math.min(points, headroomToCap(driver));
  if (!(points > 0)) return { gained: 0, changes: {} };
  const keys = Object.keys(weights).filter((k) => weights[k] > 0);
  const totalW = keys.reduce((s, k) => s + weights[k], 0);
  if (!totalW) return { gained: 0, changes: {} };
  const cap = attrCap(driver);
  const before = rawOVR(driver);
  const changes = {};
  for (const k of keys) {
    // Share of the OVR gain this attribute carries, converted to attribute points
    const share = (points * weights[k]) / totalW;
    const attrPoints = share / WEIGHT[k];
    const cur = attr(driver, k);
    // Round down so a growth step never delivers more than its budget (keeps the caps exact)
    const next = Math.max(cur, Math.floor(clamp(cur + attrPoints, ATTR_MIN, Math.max(cur, cap)) * 100) / 100);
    if (next !== cur) {
      changes[k] = r2(next - cur);
      driver[k] = next;
    }
  }
  return { gained: rawOVR(driver) - before, changes };
}

function pushHistory(dev, entry) {
  dev.history.push(entry);
  if (dev.history.length > HISTORY_LIMIT) dev.history.splice(0, dev.history.length - HISTORY_LIMIT);
}

// ─── Race performance ────────────────────────────────────────────────────────

const isDriverFault = (reason) => /collision|accident|crash|spun|spin|error|damage/i.test(String(reason || ""));

/**
 * Score one driver's race against expectations. Pure: reads the race record
 * (game/raceHistory.js) and the simulator's finisher entry when there is one.
 * Every component is roughly in [-1, 1]; `overall` is their blend and
 * `rating` the 1–10 grade shown to the player.
 */
export function evaluateRacePerformance(record, driverName, finisher = null) {
  const results = record?.driverResults || [];
  const me = results.find((r) => r.name === driverName);
  if (!me) return null;
  const field = results.length || 20;
  const classified = results.filter((r) => !(r.retired && !r.classified)).length || field;

  // What the car should achieve: rank of the team's car pace in the field
  const teams = [...(record.teamResults || [])].sort((a, b) => num(b.carPerformance, 80) - num(a.carPerformance, 80));
  const teamRank = Math.max(0, teams.findIndex((t) => t.team === me.team));
  const carRank = teams.length > 1 ? teamRank / (teams.length - 1) : 0.5;
  const exp = expectedResults(carRank, field, me.gridPos, classified);
  const expected = clamp(exp.finish, 1, classified);
  const expectedGrid = clamp(exp.grid, 1, field);

  const dnf = me.retired && !me.classified;
  const faultDnf = dnf && (isDriverFault(finisher?.dnfReason) || num(finisher?.mistakes, 0) >= 2);
  // Scores in units of the real-world spread: ±1 ≈ 1.8 standard deviations
  const raceScore = dnf ? (faultDnf ? -0.7 : 0) : clamp((expected - me.finishPos) / (1.8 * exp.sdFinish), -1, 1);
  const qualiScore = Number.isFinite(me.gridPos) && me.gridPos > 0 ? clamp((expectedGrid - me.gridPos) / (1.8 * exp.sdGrid), -1, 1) : 0;
  // What they made of their grid slot (race craft), when it is known
  const driveScore = !dnf && exp.fromGrid != null ? clamp((exp.fromGrid - me.finishPos) / (1.8 * exp.sdFromGrid), -1, 1) : 0;

  const mate = results.find((r) => r.team === me.team && r.name !== driverName);
  let mateScore = 0;
  if (mate) {
    if (!dnf && (mate.retired && !mate.classified)) mateScore = 0.2;
    else if (!dnf) mateScore = me.finishPos < mate.finishPos ? 0.5 : -0.4;
    if (Number.isFinite(me.gridPos) && Number.isFinite(mate.gridPos)) mateScore += me.gridPos < mate.gridPos ? 0.15 : -0.1;
  }

  const win = !dnf && me.finishPos === 1;
  const podium = !dnf && me.finishPos <= 3;
  const points = num(me.points, 0) > 0;
  const overtakes = num(finisher?.overtakes, 0);
  const mistakes = num(finisher?.mistakes, 0);
  const overtakeScore = clamp(overtakes / 5 + Math.max(0, driveScore) * 0.3, 0, 1);
  const lost = Number.isFinite(me.gridPos) && !dnf ? Math.max(0, me.finishPos - me.gridPos) : 0;
  const defenceScore = dnf ? 0 : clamp(0.4 - lost * 0.15, -0.6, 0.4);
  const consistencyScore = faultDnf ? -0.8 : finisher ? (mistakes === 0 ? 0.3 : -0.25 * mistakes) : 0;
  const wet = record.weather === "wet";
  const stops = num(finisher?.stops, NaN);
  const tyreScore = Number.isFinite(stops) && !dnf ? (stops <= 1 && raceScore >= 0 ? 0.4 : stops >= 3 ? -0.2 : 0.1) : 0;

  const bonus = (win ? 0.45 : podium ? 0.25 : points ? 0.05 : 0);
  const overall = clamp(raceScore * 0.45 + qualiScore * 0.2 + mateScore * 0.2 + consistencyScore * 0.1 + overtakeScore * 0.05 + bonus, -1, 1.2);

  const notes = [];
  if (win) notes.push("Race win");
  else if (podium) notes.push("Podium");
  if (!dnf && raceScore >= 0.5) notes.push(`P${me.finishPos} beat the car's expected P${Math.round(expected)}`);
  if (!dnf && raceScore <= -0.5) notes.push(`P${me.finishPos}, below the car's expected P${Math.round(expected)}`);
  if (qualiScore >= 0.5) notes.push(`Qualified P${me.gridPos} (car's expected P${Math.round(expectedGrid)})`);
  if (driveScore >= 0.5 && exp.fromGrid != null) notes.push(`Made up ground from P${me.gridPos}: expected P${Math.round(exp.fromGrid)}`);
  if (overtakes >= 3) notes.push(`${overtakes} overtakes`);
  if (faultDnf) notes.push("Retired after a driver error");
  else if (dnf) notes.push("Mechanical retirement (no blame)");
  if (mate && mateScore >= 0.5) notes.push("Beat teammate");
  if (wet && raceScore > 0.3) notes.push("Strong in the wet");

  return {
    expected: r1(expected), expectedGrid: r1(expectedGrid), expectedFromGrid: exp.fromGrid != null ? r1(exp.fromGrid) : null,
    learned: exp.learned, driveScore: r2(driveScore), finishPos: me.finishPos, gridPos: me.gridPos ?? null,
    dnf, faultDnf, win, podium, points, overtakes, mistakes, wet,
    raceScore: r2(raceScore), qualiScore: r2(qualiScore), mateScore: r2(mateScore),
    overtakeScore: r2(overtakeScore), defenceScore: r2(defenceScore),
    consistencyScore: r2(consistencyScore), tyreScore: r2(tyreScore),
    overall: r2(overall),
    rating: r1(clamp(6 + overall * 3.2, 1, 10)),
    notes,
  };
}

/** Which attributes a race's performance develops (relative weights). */
function growthWeights(perf) {
  const pos = (v) => Math.max(0, v);
  return {
    pace: 1 + pos(perf.raceScore) * 2,
    quali: 1 + pos(perf.qualiScore) * 2,
    tyre: 0.8 + pos(perf.tyreScore) * 2,
    racecraft: 0.8 + (perf.overtakeScore + pos(perf.defenceScore)) / 2 * 2,
    consistency: 0.8 + pos(perf.consistencyScore) * 2,
    wet: perf.wet ? 1 + pos(perf.raceScore) * 3 : 0.2,
    overtaking: 0.6 + perf.overtakeScore * 2.5,
    defending: 0.6 + pos(perf.defenceScore) * 2.5,
  };
}

/**
 * Development from one race for one driver. Mutates the driver.
 * @returns history entry
 */
export function applyRaceDevelopment(driver, perf, { season, round, raceName, raceKey, finished = true, growthMult = 1, growthSource = null } = {}) {
  const dev = ensureDriverDev(driver);
  const g = growthFactor(driver);
  const sg = seasonGain(dev, season);
  const ovrBefore = rawOVR(driver);

  // Experience and XP
  dev.starts += 1;
  const xp = Math.round(8 + Math.max(0, perf.overall) * 14 + (perf.win ? 6 : perf.podium ? 3 : 0));
  dev.xp += xp;

  // Confidence: moves with results, drifts back toward neutral
  const confBefore = dev.confidence;
  dev.confidence = r1(clamp(dev.confidence + perf.overall * 6 + (DEFAULT_CONFIDENCE - dev.confidence) * 0.05, 25, 95));

  // Growth: only for decent races, and only up to the season cap.
  // Experience helps race management skills more than raw speed.
  const performanceF = perf.overall < -0.25 ? 0 : clamp(0.5 + perf.overall + 0.25, 0, 1.6);
  // Real drivers learn from every start early in a career, good result or not
  // (the learning curve in the results models): that part needs no result.
  const learningF = Math.max(0, num(g.expF, 1) - 1);
  const fromLearning = learningF > performanceF;
  let budget = !finished ? 0 : BASE_RACE_GROWTH * g.total * Math.max(performanceF, learningF);
  // Award growth boost (Young Driver of the Week, Future Star): scales this race's
  // growth only, before the season cap, so it can never lift the cap itself
  const mult = Math.max(1, num(growthMult, 1));
  budget *= mult;
  budget = Math.max(0, Math.min(budget, RACE_GROWTH_SEASON_CAP - sg.race));
  const weights = growthWeights(perf);
  const expF = experienceOf(driver) / 100;
  weights.tyre *= 1 + expF * 0.5;
  weights.consistency *= 1 + expF * 0.5;
  weights.pace *= 1 - expF * 0.3;
  const { gained, changes } = applyGrowth(driver, budget, weights);
  sg.race = sg.race + gained;

  const entry = {
    kind: "race",
    key: raceKey,
    season,
    round,
    race: raceName,
    ovr: computeOVRExact(driver),
    delta: r2(rawOVR(driver) - ovrBefore),
    rating: perf.rating,
    xp,
    confidence: dev.confidence,
    confidenceDelta: r1(dev.confidence - confBefore),
    changes,
    notes: perf.notes,
    finishPos: perf.dnf ? null : perf.finishPos,
    // Kept for the season-end potential review (driverRatings.seasonPerformance)
    perf: { overall: perf.overall, raceScore: perf.raceScore, mateScore: perf.mateScore, win: perf.win, podium: perf.podium, faultDnf: perf.faultDnf },
    capped: budget > 0 && sg.race >= RACE_GROWTH_SEASON_CAP - 0.001,
  };
  if (mult > 1) {
    entry.growthMult = mult;
    entry.growthSource = growthSource;
    entry.notes = [...entry.notes, `${mult}× development (${growthSource || "award"})`];
  }
  if (perf.overall < -0.25) entry.notes = [...entry.notes, fromLearning && gained >= 0.005 ? "Tough race, but still learning from the starts" : "Confidence knocked: development slowed"];
  pushHistory(dev, entry);
  dev.lastRaceKey = raceKey;
  return entry;
}

// ─── Training programmes ─────────────────────────────────────────────────────

/**
 * `gain` is the attribute points the programme delivers to a driver with full
 * growth factor; `races` is how many race weekends it runs; `cost` in $M.
 */
export const TRAINING_PROGRAMMES = [
  { id: "race-pace", name: "Race pace and data analysis", focus: { pace: 1 }, cost: 1.6, races: 4, gain: 1.6,
    description: "Long-run simulator work and onboard data reviews with the performance engineers." },
  { id: "quali-sim", name: "Qualifying simulator programme", focus: { quali: 1 }, cost: 1.3, races: 3, gain: 1.6,
    description: "Low-fuel, new-tyre runs to sharpen one-lap commitment and tyre preparation." },
  { id: "tyre-clinic", name: "Tyre management clinic", focus: { tyre: 1 }, cost: 1.1, races: 3, gain: 1.8,
    description: "Sessions with the tyre supplier's engineers on managing temperatures and wear." },
  { id: "racecraft", name: "Wheel-to-wheel racecraft", focus: { racecraft: 0.5, overtaking: 0.25, defending: 0.25 }, cost: 1.5, races: 4, gain: 2.0,
    description: "Coaching on positioning, battle awareness and reading the car ahead." },
  { id: "overtaking", name: "Attacking and overtaking", focus: { overtaking: 1 }, cost: 1.2, races: 3, gain: 1.8,
    description: "Braking-zone commitment, DRS timing and setting up moves a corner early." },
  { id: "defending", name: "Defensive driving", focus: { defending: 1 }, cost: 1.0, races: 3, gain: 1.8,
    description: "Covering lines, managing battery deployment and keeping it legal under pressure." },
  { id: "consistency", name: "Performance psychology", focus: { consistency: 1 }, cost: 1.2, races: 4, gain: 1.6, confidence: 4,
    description: "Sports psychology and routine work to cut errors and build confidence." },
  { id: "wet-days", name: "Wet-weather test days", focus: { wet: 1 }, cost: 1.8, races: 2, gain: 1.6,
    description: "Private running on a wetted circuit and rain-setup simulator work." },
];

export const TRAINING_INTENSITY = {
  light: { label: "Light", costMult: 0.6, gainMult: 0.6, confidencePerRace: 0.5, moralePerRace: 0 },
  standard: { label: "Standard", costMult: 1, gainMult: 1, confidencePerRace: 0, moralePerRace: 0 },
  intensive: { label: "Intensive", costMult: 1.6, gainMult: 1.4, confidencePerRace: -0.8, moralePerRace: -1 },
};

export const getProgramme = (id) => TRAINING_PROGRAMMES.find((p) => p.id === id) || null;

/** Simulator facility level (1–5) speeds up training a little. */
function facilityFactor(appState) {
  const lvl = num(appState?.finance?.facilities?.simulator?.level, 1);
  return 1 + (clamp(lvl, 1, 5) - 1) * 0.05;
}

/** Training ignores the race-performance gate but still respects age and headroom (veterans get a floor). */
function trainingFactor(driver, appState) {
  const g = growthFactor(driver);
  const ageF = Math.max(0.35, g.ageF);
  return { total: ageF * g.roomF * g.workF * g.confF * facilityFactor(appState), ...g, ageF };
}

/**
 * What a programme would cost and deliver for this driver right now.
 * Used by the UI before the player commits.
 */
export function quoteTraining(driver, programmeId, intensity = "standard", appState = null) {
  const prog = getProgramme(programmeId);
  const int = TRAINING_INTENSITY[intensity] || TRAINING_INTENSITY.standard;
  if (!prog) return null;
  ensureDriverDev(driver);
  const f = trainingFactor(driver, appState);
  const cost = r1(prog.cost * int.costMult);
  const attrPoints = prog.gain * int.gainMult * f.total;
  const ovrGain = Object.entries(prog.focus).reduce((s, [k, w]) => s + attrPoints * w * WEIGHT[k], 0);
  const season = num(appState?.season?.year, 1);
  const left = Math.max(0, TRAINING_GROWTH_SEASON_CAP - seasonGain(driver.dev, season).training);
  const perAttr = Object.fromEntries(Object.entries(prog.focus).map(([k, w]) => [k, r1(attrPoints * w)]));
  return {
    programme: prog,
    intensity,
    cost,
    races: prog.races,
    expectedAttrGain: perAttr,
    expectedOvrGain: r2(Math.min(ovrGain, left)),
    seasonCapLeft: r2(left),
    factor: r2(f.total),
    limitedBy: f.roomF <= 0 ? "potential" : f.ageF < 0.5 ? "age" : left <= 0.05 ? "season cap" : null,
  };
}

/**
 * Start a programme: pays the cost from the team budget. One programme per
 * driver at a time. Returns { ok, reason? }.
 */
export function startTraining(appState, driver, programmeId, intensity = "standard") {
  const team = appState?.team;
  if (!team || !driver) return { ok: false, reason: "No team or driver." };
  const roster = [...(team.drivers || []), ...(team.reserveDriver ? [team.reserveDriver] : [])];
  if (!roster.includes(driver)) return { ok: false, reason: "Only your own drivers can be trained." };
  const dev = ensureDriverDev(driver);
  if (dev.training) return { ok: false, reason: `${driver.name} is already on a programme.` };
  const quote = quoteTraining(driver, programmeId, intensity, appState);
  if (!quote) return { ok: false, reason: "Unknown programme." };
  if (num(team.budget, 0) < quote.cost) return { ok: false, reason: `Needs $${quote.cost}M; the team has $${r1(num(team.budget, 0))}M.` };

  team.budget = r1(num(team.budget, 0) - quote.cost);
  const season = num(appState.season?.year, 1);
  const round = num(appState.season?.round, 1);
  dev.training = {
    id: quote.programme.id,
    intensity,
    cost: quote.cost,
    startSeason: season,
    startRound: round,
    racesTotal: quote.races,
    racesDone: 0,
    delivered: {},
    deliveredOvr: 0,
    lastRaceKey: null,
  };
  if (!Array.isArray(appState.notifications)) appState.notifications = [];
  appState.notifications.unshift({
    day: appState.season?.currentDay,
    message: `${driver.name} started ${quote.programme.name} (${TRAINING_INTENSITY[intensity].label.toLowerCase()}, $${quote.cost}M, ${quote.races} races).`,
  });
  return { ok: true, quote };
}

/** Stop a programme early. Money already spent is not refunded; gains so far are kept. */
export function cancelTraining(appState, driver) {
  const dev = ensureDriverDev(driver);
  if (!dev?.training) return { ok: false, reason: "No programme running." };
  const t = dev.training;
  dev.trainingLog.unshift({ ...t, status: "cancelled", endSeason: num(appState?.season?.year, 1), endRound: num(appState?.season?.round, 1) });
  dev.trainingLog.splice(20);
  dev.training = null;
  return { ok: true };
}

/** One race weekend of an active programme. Returns a summary or null. */
export function advanceTraining(driver, { season, round, raceKey, appState = null } = {}) {
  const dev = ensureDriverDev(driver);
  const t = dev.training;
  if (!t || t.lastRaceKey === raceKey) return null;
  const prog = getProgramme(t.id);
  if (!prog) { dev.training = null; return null; }
  const int = TRAINING_INTENSITY[t.intensity] || TRAINING_INTENSITY.standard;

  const sg = seasonGain(dev, season);
  const f = trainingFactor(driver, appState);
  const perRaceAttr = (prog.gain * int.gainMult * f.total) / prog.races;
  const weights = {};
  let ovrPoints = 0;
  for (const [k, w] of Object.entries(prog.focus)) {
    weights[k] = w * perRaceAttr * WEIGHT[k];
    ovrPoints += weights[k];
  }
  ovrPoints = Math.max(0, Math.min(ovrPoints, TRAINING_GROWTH_SEASON_CAP - sg.training));
  const before = rawOVR(driver);
  const { gained, changes } = applyGrowth(driver, ovrPoints, weights);
  sg.training = sg.training + gained;
  for (const [k, v] of Object.entries(changes)) t.delivered[k] = r2((t.delivered[k] || 0) + v);
  t.deliveredOvr = t.deliveredOvr + gained;
  t.racesDone += 1;
  t.lastRaceKey = raceKey;

  dev.confidence = r1(clamp(dev.confidence + int.confidencePerRace + (prog.confidence || 0) / prog.races, 25, 95));
  if (int.moralePerRace && Number.isFinite(driver.morale)) driver.morale = clamp(driver.morale + int.moralePerRace, 0, 100);

  const summary = { programme: prog.name, changes, gained: r2(gained), delta: r2(rawOVR(driver) - before), done: t.racesDone >= t.racesTotal };
  if (summary.done) {
    dev.trainingLog.unshift({ ...t, status: "completed", endSeason: season, endRound: round });
    dev.trainingLog.splice(20);
    dev.training = null;
  }
  return summary;
}

// ─── Race hook ───────────────────────────────────────────────────────────────

/** Every driver in the game on a team roster (race + reserve, player + AI). */
function rosterDrivers(appState) {
  const teams = [appState?.team, ...(appState?.aiTeams || [])].filter(Boolean);
  const out = [];
  for (const t of teams) for (const d of [...(t.drivers || []), ...(t.reserveDriver ? [t.reserveDriver] : [])]) if (d) out.push(d);
  return out;
}

export const raceKeyOf = (season, round) => `${season}:${round}`;

/**
 * Run development for a completed Grand Prix. Call once after
 * recordRaceHistory; calling again for the same race does nothing.
 *
 * @param appState  game state
 * @param record    the race record just stored in state.raceHistory
 * @param finishers simulator finishers (for overtakes, mistakes, stops, DNF reasons) — optional
 * @returns {{ processed: boolean, entries: Array }}
 */
export function processRaceDevelopment(appState, record, finishers = null) {
  if (!appState || !record || record.type === "sprint") return { processed: false, entries: [] };
  const season = num(record.season, num(appState.season?.year, 1));
  const round = record.round;
  const key = raceKeyOf(season, round);

  if (!appState.driverDevelopment || typeof appState.driverDevelopment !== "object") appState.driverDevelopment = { processed: [] };
  const ledger = appState.driverDevelopment;
  if (!Array.isArray(ledger.processed)) ledger.processed = [];
  if (ledger.processed.includes(key)) return { processed: false, entries: [] };

  const byName = new Map((finishers || []).map((f) => [f.driver?.name, f]));
  const playerRoster = new Set(appState.team ? [...(appState.team.drivers || []), appState.team.reserveDriver].filter(Boolean) : []);
  const entries = [];

  for (const driver of rosterDrivers(appState)) {
    const dev = ensureDriverDev(driver);
    if (dev.lastRaceKey === key) continue; // already developed for this race
    const perf = evaluateRacePerformance(record, driver.name, byName.get(driver.name) || null);
    let entry = null;
    markSeasonStart(driver, season);
    if (perf) {
      // Award growth boosts (game/awards): the strongest active one, AI and player alike
      const boost = devMultiplierAt(appState.driverAwards, driver.name, season, round);
      entry = applyRaceDevelopment(driver, perf, { season, round, raceName: record.name, raceKey: key, growthMult: boost.mult, growthSource: boost.boost?.label || boost.boost?.type || null });
      const form = updateForm(driver, perf, key);
      if (form) { entry.form = form.tier; entry.formChanged = form.changed; }
    }
    // Training runs for the player's drivers whether or not they raced (reserves train too)
    if (playerRoster.has(driver)) {
      const tr = advanceTraining(driver, { season, round, raceKey: key, appState });
      if (tr) {
        if (!entry) {
          entry = { kind: "training", key, season, round, race: record.name, ovr: computeOVRExact(driver), delta: 0, changes: {}, notes: [] };
          pushHistory(dev, entry);
        }
        entry.training = tr;
        entry.ovr = computeOVRExact(driver);
        entry.delta = r2(entry.delta + tr.delta);
        for (const [k, v] of Object.entries(tr.changes)) entry.changes[k] = r2((entry.changes[k] || 0) + v);
        entry.notes = [...entry.notes, tr.done ? `${tr.programme} complete` : `${tr.programme}`];
        dev.lastRaceKey = key;
      }
    }
    if (entry) entries.push({ driver: driver.name, team: playerRoster.has(driver) ? "player" : "ai", ...entry });
  }

  ledger.processed.push(key);
  if (ledger.processed.length > LEDGER_LIMIT) ledger.processed.splice(0, ledger.processed.length - LEDGER_LIMIT);
  ledger.lastProcessed = key;
  // Keep the player's latest results for the post-race report / sync
  ledger.lastEntries = entries.filter((e) => e.team === "player");
  return { processed: true, entries };
}

/**
 * Season-end bookkeeping, called by the rollover after the age curve has
 * been applied: records a history point so the progression graph shows the
 * offseason change, and pulls confidence halfway back to neutral.
 */
export function recordSeasonEndDevelopment(appState, season) {
  for (const driver of rosterDrivers(appState)) {
    const dev = ensureDriverDev(driver);
    const key = `${season}:end`;
    if (dev.history.some((h) => h.key === key)) continue;
    const last = dev.history[dev.history.length - 1];
    const ovr = computeOVRExact(driver);
    pushHistory(dev, { kind: "season", key, season, round: "end", race: `Season ${season} offseason`, ovr, delta: last ? r2(ovr - last.ovr) : 0, changes: {}, notes: ["Age and season review"] });
    dev.confidence = r1(dev.confidence + (DEFAULT_CONFIDENCE - dev.confidence) * 0.5);
  }
}

/** Did this driver's in-season system already reward results this season? (halves the season-end results bonus) */
export function hadInSeasonDevelopment(driver, season) {
  return Boolean(driver?.dev?.seasonGain?.[String(season)]);
}

// ─── Read models for the UI ──────────────────────────────────────────────────

/** Everything the development screen needs for one driver. */
export function getDriverDevelopmentView(driver, appState = null) {
  const dev = ensureDriverDev(driver);
  const season = num(appState?.season?.year, 1);
  const sg = dev.seasonGain[String(season)] || { race: 0, training: 0 };
  const g = growthFactor(driver);
  const races = dev.history.filter((h) => h.kind === "race");
  const recent = races.slice(-5);
  // Display values on the rating scale (game/driverRatings.js)
  return {
    ovr: baseOVR(driver),
    ovrExact: baseOVRExact(driver),
    potential: potentialRating(driver),
    rating: ratingSummary(driver),
    attributes: DEV_ATTRIBUTES.map((a) => ({ ...a, value: r1(toRating(attr(driver, a.key))), cap: Math.round(toRating(attrCap(driver))) })),
    experience: experienceOf(driver),
    starts: dev.starts,
    xp: dev.xp,
    confidence: dev.confidence,
    growth: g,
    season: { year: season, race: sg.race, training: sg.training, raceCap: RACE_GROWTH_SEASON_CAP, trainingCap: TRAINING_GROWTH_SEASON_CAP },
    formRating: recent.length ? r1(recent.reduce((s, h) => s + num(h.rating, 6), 0) / recent.length) : null,
    // History OVRs are stored in attribute units; shown on the rating scale
    history: dev.history.map((h) => (Number.isFinite(h.ovr) ? { ...h, ovr: r2(toRating(h.ovr)), delta: r2(num(h.delta, 0) * (35 / 38)) } : h)),
    training: dev.training ? { ...dev.training, programme: getProgramme(dev.training.id) } : null,
    trainingLog: dev.trainingLog,
  };
}
