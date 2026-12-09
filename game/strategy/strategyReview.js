/**
 * strategyReview.js
 * ─────────────────
 * Predicted vs actual for the player's race strategy.
 *
 *   buildPrediction()   snapshot taken when a plan is locked: what the
 *                       generator / what-if simulation and the pace model
 *                       said would happen (finish distribution, pit laps,
 *                       per-lap clean-air times, degradation per compound).
 *   reviewStrategy()    after the race, compares that snapshot with the
 *                       classification: finish, pit laps, stint lengths,
 *                       degradation, and where time was gained or lost
 *                       (clean laps, pit laps, safety-car laps).
 *   updateCalibration() running record of how good the predictions have
 *                       been. It is a measurement, not retraining: nothing
 *                       here changes a model. It is shown next to the
 *                       generator so the player can judge its track record.
 *
 * Pure: no game state, no randomness.
 */

import { projectPlan as projectLaps } from "../../utils/strategyModel.js";
import { expectedLapTime, tyreLife } from "../paceModel.js";

const round = (v, d = 2) => (Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d + 0 : null); // + 0 turns -0 into 0
const inRange = (range, lap) => Boolean(range && range.length === 2 && lap >= range[0] && lap <= range[1]);

/** Least-squares slope of y against x (null with fewer than 3 points). */
function slope(xs, ys) {
  const n = xs.length;
  if (n < 3) return null;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let sxy = 0;
  let sxx = 0;
  for (let i = 0; i < n; i++) { sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) ** 2; }
  return sxx > 0 ? sxy / sxx : null;
}

/** Expected lap-time slope (s per lap of tyre age, fuel burn included) per compound for this car. */
function expectedSlopes(profile, compounds, totalLaps) {
  const out = {};
  compounds.forEach((c) => {
    const n = Math.max(5, Math.min(15, Math.floor(tyreLife(profile, c))));
    const start = Math.max(2, Math.round(totalLaps * 0.3));
    const xs = [];
    const ys = [];
    for (let i = 1; i <= n; i++) { xs.push(i); ys.push(expectedLapTime(profile, { compound: c, tyreAge: i, lap: start + i, totalLaps })); }
    out[c] = round(slope(xs, ys), 4);
  });
  return out;
}

/**
 * @param o.driverName, o.label (what the race reads), o.plan, o.profile (pace profile),
 *        o.totalLaps, o.isWet, o.strategy (generated strategy or what-if result, optional),
 *        o.source ('generated' | 'edited'), o.meta ({ season, round, circuit })
 */
export function buildPrediction({ driverName, label, plan, profile, totalLaps, isWet = false, strategy = null, source = "edited", meta = {} }) {
  const proj = projectLaps(profile, plan, totalLaps);
  const sim = strategy?.sim || null;
  return {
    version: 1,
    driver: driverName,
    label,
    conditions: isWet ? "wet" : "dry",
    source,
    strategy: strategy?.letter ? { letter: strategy.letter, name: strategy.name, type: strategy.type } : null,
    plan: { compounds: plan.compounds.slice(), pitLaps: plan.pitLaps.slice(), ...(plan.scWindow ? { scWindow: plan.scWindow } : {}) },
    predicted: {
      meanFinish: sim ? round(sim.meanFinish, 2) : null,
      p10: sim?.p10 ?? null,
      p90: sim?.p90 ?? null,
      pPoints: sim ? round(sim.pPoints, 3) : null,
      rollouts: sim?.rollouts ?? 0,
      gridPos: sim?.gridPos ?? null,
      cleanAirTime: round(proj.total, 1),
      pitLoss: strategy?.pitLoss != null ? round(strategy.pitLoss, 1) : null,
      wearLoss: strategy?.wearLoss != null ? round(strategy.wearLoss, 1) : null,
      lapTimes: proj.laps.map((l) => round(l.lapTime, 2)),
      slopes: expectedSlopes(profile, [...new Set(plan.compounds)], totalLaps),
    },
    meta: { ...meta, lockedAt: new Date().toISOString() },
  };
}

/** Pit laps from a classification entry's stints. */
const actualPitLaps = (f) => (f?.stints || []).slice(1).map((s) => s.startLap - 1);

/**
 * @param prediction  from buildPrediction
 * @param finishers   race classification (finish order, retired cars last)
 * @param ctx         { scLaps, vscLaps, isWet, grid } (replayData ranges)
 * @returns review, or null when the driver isn't in the classification
 */
export function reviewStrategy(prediction, finishers, ctx = {}) {
  const name = prediction?.driver;
  const idx = (finishers || []).findIndex((f) => (f.driver?.name || f.driver) === name);
  if (idx < 0) return null;
  const f = finishers[idx];
  const retired = Boolean(f.retired);
  const classified = finishers.filter((x) => !x.retired);
  const finish = retired ? null : classified.indexOf(f) + 1;
  const pred = prediction.predicted;
  const lapTimes = f.lapTimes || [];
  const N = pred.lapTimes.length;
  const actualConditions = ctx.isWet == null ? prediction.conditions : ctx.isWet ? "wet" : "dry";
  const conditionsMatch = actualConditions === prediction.conditions;

  // ── Pit stops ──
  const plannedPits = prediction.plan.pitLaps;
  const pits = actualPitLaps(f);
  const actualCompounds = (f.stints || []).map((s) => s.compound);
  const pitDiffs = plannedPits.map((l, i) => (pits[i] != null ? pits[i] - l : null));
  const followed = conditionsMatch
    && pits.length === plannedPits.length
    && actualCompounds.join() === prediction.plan.compounds.join()
    && pitDiffs.every((d) => d != null && Math.abs(d) <= 1);

  // ── Lap time: where the race differed from the clean-air projection ──
  const pitSet = new Set([...plannedPits, ...pits].flatMap((l) => [l, l + 1]));
  const buckets = { clean: 0, pit: 0, neutral: 0, start: 0 };
  const counts = { clean: 0, pit: 0, neutral: 0, start: 0 };
  const lapsDone = Math.min(lapTimes.length, N);
  for (let i = 0; i < lapsDone; i++) {
    const lap = i + 1;
    const d = lapTimes[i] - pred.lapTimes[i];
    if (!Number.isFinite(d)) continue;
    const k = lap === 1 ? "start" : inRange(ctx.scLaps, lap) || inRange(ctx.vscLaps, lap) ? "neutral" : pitSet.has(lap) ? "pit" : "clean";
    buckets[k] += d;
    counts[k]++;
  }
  const predictedTime = pred.lapTimes.slice(0, lapsDone).reduce((a, b) => a + b, 0);
  const actualTime = lapTimes.slice(0, lapsDone).reduce((a, b) => a + b, 0);

  // ── Degradation per actual stint (clean laps only, out-lap dropped) ──
  const stints = (f.stints || []).map((st) => {
    const end = st.endLap ?? lapTimes.length;
    const xs = [];
    const ys = [];
    for (let lap = st.startLap + 1; lap <= end; lap++) {
      const t = lapTimes[lap - 1];
      if (!Number.isFinite(t) || pitSet.has(lap) || inRange(ctx.scLaps, lap) || inRange(ctx.vscLaps, lap) || lap === 1) continue;
      xs.push(lap - st.startLap + 1);
      ys.push(t);
    }
    const actual = slope(xs, ys);
    const expected = pred.slopes?.[st.compound] ?? null;
    return {
      compound: st.compound,
      start: st.startLap,
      end,
      laps: end - st.startLap + 1,
      cleanLaps: xs.length,
      degActual: round(actual, 3),
      degPredicted: expected,
      degDelta: actual != null && expected != null ? round(actual - expected, 3) : null,
    };
  });

  // ── Effectiveness ──
  const gridPos = ctx.grid ? ctx.grid.findIndex((e) => (e?.driver?.name || e?.driver) === name) + 1 || null : f.gridPos ?? null;
  const error = finish != null && pred.meanFinish != null ? round(finish - pred.meanFinish, 2) : null;
  const inside = finish != null && pred.p10 != null ? finish >= Math.floor(pred.p10) && finish <= Math.ceil(pred.p90) : null;
  const verdict = finish == null ? "dnf"
    : error == null ? "no-prediction"
    : error <= -1 ? "beat"
    : error >= 1 ? "below"
    : "met";

  return {
    driver: name,
    label: prediction.label,
    strategy: prediction.strategy,
    source: prediction.source,
    conditions: { planned: prediction.conditions, actual: actualConditions, match: conditionsMatch },
    finish: { predicted: pred.meanFinish, range: pred.p10 != null ? [pred.p10, pred.p90] : null, actual: finish, error, inside, retired, dnfReason: f.dnfReason || null, gridPos, gained: gridPos && finish ? gridPos - finish : null },
    pits: { planned: plannedPits, actual: pits, diffs: pitDiffs, plannedCompounds: prediction.plan.compounds, actualCompounds, followed },
    time: {
      laps: lapsDone,
      predicted: round(predictedTime, 1),
      actual: round(actualTime, 1),
      delta: round(actualTime - predictedTime, 1),
      byKind: Object.fromEntries(Object.keys(buckets).map((k) => [k, { delta: round(buckets[k], 1), laps: counts[k] }])),
    },
    stints,
    verdict,
  };
}

/** One row of the running calibration record per reviewed race (most recent 40 kept). */
export function updateCalibration(cal, review, meta = {}) {
  const prev = cal && Array.isArray(cal.history) ? cal : { history: [] };
  if (!review) return prev;
  const row = {
    season: meta.season ?? null,
    round: meta.round ?? null,
    driver: review.driver,
    source: review.source,
    error: review.finish.error,
    inside: review.finish.inside,
    followed: review.pits.followed,
    conditionsMatch: review.conditions.match,
    degDelta: Object.fromEntries(review.stints.filter((s) => s.degDelta != null && s.cleanLaps >= 5).map((s) => [s.compound, s.degDelta])),
  };
  const history = [...prev.history.filter((h) => !(h.season === row.season && h.round === row.round && h.driver === row.driver)), row].slice(-40);
  return { history, summary: summariseCalibration(history), updatedAt: new Date().toISOString() };
}

/**
 * Track record of the predictions. `bias` is shrunk toward 0 with 5
 * pseudo-races, so a couple of surprising results don't read as a trend.
 */
export function summariseCalibration(history) {
  const usable = (history || []).filter((h) => h.error != null && h.conditionsMatch !== false);
  const n = usable.length;
  if (!n) return { races: 0, bias: null, meanAbsError: null, insideShare: null, followedShare: null, deg: {} };
  const sum = usable.reduce((a, h) => a + h.error, 0);
  const deg = {};
  usable.forEach((h) => Object.entries(h.degDelta || {}).forEach(([c, d]) => { (deg[c] ||= []).push(d); }));
  return {
    races: n,
    bias: round(sum / (n + 5), 2),
    meanAbsError: round(usable.reduce((a, h) => a + Math.abs(h.error), 0) / n, 2),
    insideShare: round(usable.filter((h) => h.inside).length / n, 2),
    followedShare: round(usable.filter((h) => h.followed).length / n, 2),
    deg: Object.fromEntries(Object.entries(deg).map(([c, arr]) => [c, { n: arr.length, delta: round(arr.reduce((a, b) => a + b, 0) / (arr.length + 3), 3) }])),
  };
}
