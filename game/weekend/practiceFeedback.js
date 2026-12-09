/**
 * practiceFeedback.js
 * ───────────────────
 * Engineering debrief for the player's drivers after a practice session.
 *
 * Built from the setup lab (game/setup/carSetup.js, setupLab.js) and the
 * session's own laps:
 *  - balance, aero and mechanical grip: how the setup sheet sits against the
 *    car's ideal for this circuit, as the driver reports it. A driver with
 *    better feedback reports it more accurately; a weaker one adds error.
 *  - radio: the setup lab's own driver feedback messages
 *  - tyre behaviour: long-run degradation vs the field
 *  - strongest / weakest sector: best sectors vs the field's best
 *  - suggestions: the setup model's current recommendation vs the sheet
 */

import { evaluateSetup, setupToArray, driverFeedback, SETUP_PARAMS, mulberry32, hashString } from "../setup/carSetup.js";
import { ensureWeekendSetup, getRecommendation } from "../setup/setupLab.js";

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const LABEL = Object.fromEntries(SETUP_PARAMS.map((p) => [p.key, p.label]));

/**
 * @param {object} appState
 * @param {object} track
 * @param {object} driver
 * @param {object} session  compact practice result (practiceSession.js compactPractice) or live standings
 * @param {string} sessionId
 */
export function engineeringFeedback(appState, track, driver, session, sessionId = "FP") {
  const team = appState.team;
  if (!team || !driver) return null;
  const weekend = ensureWeekendSetup(appState, team, track);
  const truth = evaluateSetup(track, team, weekend.setup, { appState });
  const arr = setupToArray(weekend.setup);
  const rng = mulberry32(hashString(`fb:${appState.season?.year}:${appState.season?.round}:${sessionId}:${driver.name}`));
  const skill = clamp((driver.feedback ?? 75) / 100, 0.3, 1);
  const blur = () => (rng() - 0.5) * 2 * (1 - skill) * 0.18;
  const err = (i) => arr[i] - truth.ideal[i];

  // + = front stronger than the rear (oversteer), − = understeer
  const balance = clamp((err(0) - err(1)) * 3 + blur() * 3, -1, 1);
  const aero = clamp(err(1) * 3 + blur() * 3, -1, 1); // + draggy, − lacking downforce
  const mechErr = Math.sqrt(err(3) ** 2 + err(5) ** 2 + Math.min(0, err(2)) ** 2 * 2);
  const mechanical = Math.round(clamp(100 - (mechErr + Math.abs(blur())) * 260, 5, 100));
  const setupScore = Math.round(clamp(1 - truth.setupDelta, 0, 1) * 100);

  const rows = session?.classification || [];
  const me = rows.find((r) => r.name === driver.name);
  const field = rows.filter((r) => r.longRun?.deg != null);
  const degs = field.map((r) => r.longRun.deg).sort((a, b) => a - b);
  const medianDeg = degs.length ? degs[Math.floor(degs.length / 2)] : null;
  let tyres = null;
  if (me?.longRun?.deg != null && medianDeg != null) {
    const d = me.longRun.deg - medianDeg;
    tyres = { deg: me.longRun.deg, fieldMedian: medianDeg, verdict: d > 0.02 ? "Hard on its tyres" : d < -0.02 ? "Kind to its tyres" : "Average degradation", delta: d };
  }

  let sectors = null;
  if (me?.bestSectors?.every((v) => v != null)) {
    const fieldBest = [0, 1, 2].map((k) => Math.min(...rows.map((r) => r.bestSectors?.[k] ?? Infinity)));
    const gaps = me.bestSectors.map((v, k) => v - fieldBest[k]);
    const order = [0, 1, 2].sort((a, b) => gaps[a] - gaps[b]);
    sectors = { gaps, strongest: order[0], weakest: order[2], types: session.sectorTypes || null };
  }

  const radio = driverFeedback(arr, truth.ideal, truth.tf, driver, rng).map((m) => ({ ...m, label: m.param ? LABEL[m.param] : null }));

  // Model suggestions: biggest gaps between the sheet and the model's best guess
  let suggestions = [];
  try {
    const rec = getRecommendation(appState, team, track);
    suggestions = SETUP_PARAMS
      .map((p) => ({ key: p.key, label: p.label, current: weekend.setup[p.key], target: rec.setup[p.key], low: p.low, high: p.high }))
      .map((x) => ({ ...x, delta: x.target - x.current }))
      .filter((x) => Math.abs(x.delta) >= 4)
      .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
      .slice(0, 3)
      .map((x) => ({ ...x, text: `${x.delta > 0 ? "Increase" : "Reduce"} ${x.label.toLowerCase()} toward ${x.target} (${x.delta > 0 ? "+" : ""}${x.delta})` }));
  } catch { /* model unavailable */ }

  return {
    driver: driver.name,
    feedbackSkill: Math.round(skill * 100),
    balance,
    balanceLabel: Math.abs(balance) < 0.15 ? "Neutral" : balance > 0 ? (balance > 0.5 ? "Strong oversteer" : "Mild oversteer") : (balance < -0.5 ? "Strong understeer" : "Mild understeer"),
    aero,
    aeroLabel: Math.abs(aero) < 0.15 ? "Well balanced" : aero > 0 ? "Too much drag" : "Lacking downforce",
    mechanical,
    mechanicalLabel: mechanical >= 80 ? "Good traction and ride" : mechanical >= 55 ? "Some kerb and traction issues" : "Poor mechanical grip",
    setupScore,
    tyres,
    sectors,
    radio,
    suggestions,
    locked: Boolean(weekend.locked),
  };
}
