/**
 * raceIntelligence.js
 * ───────────────────
 * In-game inference for the race-intelligence models trained in Python on
 * historical F1 data (strategy_ml/race_intel/train.py).
 *
 *   degradation  seconds lost to tyre age, per compound (ridge regression)
 *   pit          chance a team boxes this lap in this situation (logistic)
 *   undercut     chance an early stop gets ahead of the car in front (logistic)
 *   overtake     chance of passing the car ahead next lap (logistic)
 *   weather      chance teams are on intermediates/wets (logistic)
 *
 * Where the models come from, in order:
 *   1. the Python service (strategy_ml/race_intel/serve.py), if configured and
 *      reachable: it can hand over freshly trained models (raceIntelService.js)
 *   2. the bundled export, data/raceIntelModel.js
 *   3. none: callers fall back to the game's original rule-based AI
 *
 * Every prediction carries its reasons (each feature's push on the log-odds)
 * and a confidence, so the pit wall can say why the AI is doing something.
 * Nothing here uses random numbers: the same race state gives the same call.
 */

import { RACE_INTEL_MODEL } from "../../data/raceIntelModel.js";
import { DRY_COMPOUNDS, clamp, expectedLapTime, chooseNextCompound, tyreLife } from "../paceModel.js";

let model = null;
let source = "none";

/** True if `m` looks like a model this code can run. */
export function isValidRaceIntelModel(m) {
  const okLogit = (s) => !s || (Array.isArray(s.features) && Array.isArray(s.coef) && s.features.length === s.coef.length && Number.isFinite(s.intercept));
  return Boolean(m && typeof m === "object" && m.version === 1 && m.pit && okLogit(m.pit) && okLogit(m.undercut) && okLogit(m.overtake) && okLogit(m.weather));
}

/** Swap in a model (e.g. one served by the Python service). Returns false if it is rejected. */
export function setRaceIntelModel(m, from = "service") {
  if (!isValidRaceIntelModel(m)) return false;
  model = m;
  source = from;
  return true;
}

/** Drop back to the bundled model (or to none). */
export function resetRaceIntelModel() {
  model = null;
  source = "none";
  if (isValidRaceIntelModel(RACE_INTEL_MODEL)) { model = RACE_INTEL_MODEL; source = "bundled"; }
}
resetRaceIntelModel();

export function getRaceIntelStatus() {
  return {
    available: Boolean(model),
    source,
    trainedAt: model?.trainedAt ?? null,
    data: model?.source ?? null,
    metrics: model ? {
      pit: model.pit?.metrics ?? null,
      undercut: model.undercut?.metrics ?? null,
      overtake: model.overtake?.metrics ?? null,
      weather: model.weather?.metrics ?? null,
      degradation: Object.fromEntries(Object.entries(model.degradation || {}).map(([k, v]) => [k, v.metrics])),
    } : null,
  };
}

/** ML strategy runs when a model is loaded and the season setting allows it (on by default). */
export function raceIntelActive(appState) {
  return Boolean(model) && appState?.season?.rules?.mlStrategy !== false;
}

// ─── Model maths ─────────────────────────────────────────────────────────────

const sigmoid = (z) => 1 / (1 + Math.exp(-z));

/**
 * Evaluate a logistic model on named inputs. Missing inputs take the
 * training mean (contribute nothing). Returns probability and contributions.
 */
function runLogistic(spec, inputs, logitOffset = 0) {
  let z = spec.intercept + logitOffset;
  const contributions = [];
  spec.features.forEach((f, i) => {
    const raw = inputs[f.name];
    const x = Number.isFinite(raw) ? raw : f.mean;
    const c = spec.coef[i] * ((x - f.mean) / (f.scale || 1));
    z += c;
    contributions.push({ feature: f.name, label: f.label, value: x, effect: c });
  });
  return { p: sigmoid(z), contributions };
}

/**
 * Confidence 0–1: how far the call is from the model's decision line, scaled
 * by how well the model separated outcomes on held-out races (AUC).
 */
function confidenceOf(spec, p, threshold = spec.threshold ?? 0.5) {
  const span = p >= threshold ? 1 - threshold : threshold;
  const certainty = clamp(Math.abs(p - threshold) / Math.max(0.05, span), 0, 1);
  const auc = spec.metrics?.auc ?? 0.7;
  const skill = clamp((auc - 0.5) * 2, 0, 1);
  return Math.round((0.35 + 0.65 * certainty) * skill * 100) / 100;
}

export const confidenceLabel = (c) => (c >= 0.66 ? "high" : c >= 0.4 ? "medium" : "low");

/** The strongest reasons behind a prediction, in plain words. */
function reasonsOf(contributions, n = 3) {
  return [...contributions]
    .filter((c) => Math.abs(c.effect) > 0.05)
    .sort((a, b) => Math.abs(b.effect) - Math.abs(a.effect))
    .slice(0, n)
    .map((c) => ({ label: c.label, effect: Math.round(c.effect * 100) / 100, direction: c.effect > 0 ? "for" : "against" }));
}

function predict(spec, inputs, { logitOffset = 0, threshold } = {}) {
  if (!spec) return null;
  const { p, contributions } = runLogistic(spec, inputs, logitOffset);
  const thr = threshold ?? spec.threshold ?? 0.5;
  const confidence = confidenceOf(spec, p, thr);
  return { p: Math.round(p * 1000) / 1000, threshold: thr, call: p >= thr, confidence, confidenceLabel: confidenceLabel(confidence), reasons: reasonsOf(contributions) };
}

// ─── Predictions ─────────────────────────────────────────────────────────────

/**
 * Seconds a set of `compound` has lost after `age` laps (vs fresh), with a
 * one-sigma band. Driver tyre skill and the game's track wear scale it.
 */
export function predictDegradation(compound, age, { trackTemp = 35, wearMult = 1, trackWear = 1 } = {}) {
  const m = model?.degradation?.[compound];
  if (!m) return null;
  const t = trackTemp - 35;
  const raw = m.a * age + m.b * age * age + m.c * age * t;
  // Physical floor: tyres don't get faster with age (real data mixes in track evolution)
  const loss = Math.max(raw, 0.01 * age) * wearMult * trackWear;
  return { loss: Math.round(loss * 100) / 100, perLap: Math.round((loss / Math.max(1, age)) * 1000) / 1000, sigma: m.sigma, typicalStint: m.typical_stint };
}

/** Map the game's 0–1 overtaking difficulty onto the real-world overtake index. */
export function overtakeIndexFor(difficulty) {
  const [lo, hi] = model?.overtakeIndexRange || [0.07, 0.19];
  return lo + (1 - clamp(difficulty ?? 0.5, 0, 1)) * (hi - lo);
}

export const pitCall = (inputs, opts) => predict(model?.pit, inputs, opts);
export const undercutOdds = (inputs) => predict(model?.undercut, inputs, { threshold: 0.5 });
export const weatherCall = (inputs) => predict(model?.weather, inputs);

/**
 * Overtake odds. The historical model knows the situation; the game's
 * driver attributes add a small, documented prior on top: each point of
 * attacker skill over defender skill is +0.04 on the log-odds.
 */
export function overtakeOdds(inputs, { attack = 85, defend = 85 } = {}) {
  return predict(model?.overtake, inputs, { logitOffset: (attack - defend) * 0.04, threshold: 0.5 });
}

// ─── Race decisions ──────────────────────────────────────────────────────────

/**
 * One AI car's strategy call for this lap.
 *
 * @param v  this car's view of the race:
 *   { tyreAge, life, compound, usedCompounds, position, field, gapAhead, gapBehind,
 *     nextStopIn (laps to the planned stop, if the car has a plan), stopsAfter (planned stops after that one),
 *     ahead: { tyreAge, life, compound, usedCompounds, pitting, justPitted, profile, paceDelta } | null,
 *     behind: { tyreAge, life, justPitted, profile, paceDelta } | null,
 *     profile, ers }
 * @param r  race: { lap, totalLaps, sc, vsc, isWet, difficulty, trackTemp }
 * @returns {{ pit, kind, mode, ers, reasons, confidence, odds }}
 */
export function decideAiRace(v, r) {
  if (!model?.pit) return null;
  const lapsLeft = r.totalLaps - r.lap;
  const lifeFrac = v.tyreAge / Math.max(1, v.life);
  const dryUsed = new Set((v.usedCompounds || []).filter((c) => DRY_COMPOUNDS.includes(c)));
  const needsCompound = !r.isWet && dryUsed.size < 2;
  const canReachEnd = v.tyreAge + lapsLeft <= v.life * 1.05;
  const stopNeeded = needsCompound || !canReachEnd;
  const p = v.profile || {};
  const tyreSkill = p.tyreSkill ?? 85;
  const wrongTyre = r.isWet ? !["Intermediate", "Wet"].includes(v.compound) : ["Intermediate", "Wet"].includes(v.compound);
  const out = { pit: false, kind: null, mode: "Balanced", ers: "Balanced", reasons: [], confidence: null, odds: {} };

  // ── 1. Hard rules stay rules (the model never overrides the rulebook) ──
  if (lapsLeft > 2) {
    if (needsCompound && lapsLeft < 12 && v.tyreAge > 6) return { ...out, pit: true, kind: "rule", reasons: [{ label: "second compound still owed", direction: "for" }] };
    if (wrongTyre) return { ...out, pit: true, kind: "weather", reasons: [{ label: "wrong tyre for conditions", direction: "for" }] };
    if (v.tyreAge > v.life * 1.25 && !canReachEnd) return { ...out, pit: true, kind: "worn", reasons: [{ label: "tyres past the cliff", direction: "for" }] };
  }

  // ── 2. Learned pit call ──
  if (lapsLeft > 2 && stopNeeded) {
    const call = pitCall({
      life_frac: lifeFrac,
      over_life: Math.max(0, lifeFrac - 1),
      laps_left_frac: lapsLeft / r.totalLaps,
      position_norm: (v.position - 1) / Math.max(1, v.field - 1),
      gap_ahead_c: clamp(v.gapAhead ?? 30, 0, 30),
      gap_behind_c: clamp(v.gapBehind ?? 30, 0, 30),
      sc: r.sc ? 1 : 0,
      vsc: r.vsc ? 1 : 0,
      needs_compound: needsCompound ? 1 : 0,
      can_reach_end: canReachEnd ? 1 : 0,
      rain: r.isWet ? 1 : 0,
      wrong_tyre: 0,
      soft: v.compound === "Soft" ? 1 : 0,
      medium: v.compound === "Medium" ? 1 : 0,
      ahead_pitted: v.ahead?.justPitted ? 1 : 0,
    }, {
      // Good tyre managers are trusted to run longer; poor ones are brought in sooner
      threshold: clamp((model.pit.threshold ?? 0.3) + (tyreSkill - 85) * 0.004, 0.1, 0.8),
    });
    out.odds.pit = call;
    if (call?.call && v.tyreAge >= 4) {
      return { ...out, pit: true, kind: r.sc || r.vsc ? "safety-car" : "model", reasons: call.reasons, confidence: call.confidence };
    }

    // ── 3. Undercut the car ahead ──
    // Only to bring forward a stop we are about to make anyway (never an extra
    // one), and only against a rival who still has to stop too.
    const a = v.ahead;
    const stopIsNear = v.nextStopIn != null ? v.nextStopIn <= 6 : lifeFrac > 0.7;
    const aheadOwesStop = a ? owesStop(a, lapsLeft, r.isWet) : false;
    if (a && !a.pitting && aheadOwesStop && stopIsNear && (v.gapAhead ?? 99) < 3.5 && lapsLeft > 8 && !r.sc && !r.vsc) {
      const u = undercutOdds({
        gap: v.gapAhead,
        tyre_age_delta: (a.tyreAge ?? v.tyreAge) - v.tyreAge,
        ahead_life_frac: (a.tyreAge ?? 0) / Math.max(1, a.life ?? v.life),
        life_frac: lifeFrac,
        overtake_index: overtakeIndexFor(r.difficulty),
        laps_left_frac: lapsLeft / r.totalLaps,
      });
      out.odds.undercut = u;
      // The odds were learned from real races; check them against this game's
      // own tyre physics before committing: over the next 3 laps, does a fresh
      // set gain more than the gap?
      const gain = a.profile && p.baseTime ? undercutGain(v, a, r, lapsLeft) : null;
      out.odds.undercutGain = gain;
      // ...and the stop must not cost an extra one later: on the last planned
      // stop, the next set has to reach the flag
      const next = p.baseTime ? chooseNextCompound(p, lapsLeft, v.usedCompounds || [], { lap: r.lap, totalLaps: r.totalLaps }) : null;
      const lastStop = v.stopsAfter == null || v.stopsAfter === 0;
      const reachesFlag = !next || !lastStop || tyreLife(p, next) * 1.1 >= lapsLeft;
      if (u && u.p >= 0.6 && reachesFlag && (gain == null || gain > (v.gapAhead ?? 0) + 0.5)) {
        return { ...out, pit: true, kind: "undercut", reasons: [...u.reasons, ...(gain != null ? [{ label: `fresh tyres worth ${gain.toFixed(1)}s over 3 laps`, direction: "for" }] : [])], confidence: u.confidence };
      }
    }

    // ── 4. Cover an undercut from the car behind ──
    const b = v.behind;
    if (b?.justPitted && stopIsNear && (v.gapBehind ?? 99) < 3.0 && lapsLeft > 6) {
      return { ...out, pit: true, kind: "cover", reasons: [{ label: "car behind just pitted", direction: "for" }] };
    }
    // Overcut: the car ahead just stopped and our tyres still have life — stay out and push
    if (a?.justPitted && lifeFrac < 0.85) {
      out.kind = "overcut";
      out.reasons = [{ label: "car ahead just pitted, tyres still good", direction: "against" }];
    }
  }

  // ── 5. Pace management ──
  const attack = p.overtaking != null ? (p.racecraft + p.overtaking) / 2 : p.racecraft ?? 85;
  const consistency = p.consistency ?? 85;
  if (v.ahead && (v.gapAhead ?? 99) < 1.2 && !v.ahead.pitting && !r.sc && !r.vsc) {
    const ap = v.ahead.profile || {};
    const defend = ap.defending != null ? (ap.racecraft + ap.defending) / 2 : ap.racecraft ?? 85;
    const o = overtakeOdds({
      gap_ahead: v.gapAhead,
      pace_delta: clamp(v.ahead.paceDelta ?? 0, -3, 3),
      tyre_age_delta: (v.ahead.tyreAge ?? v.tyreAge) - v.tyreAge,
      softness_delta: softness(v.compound) - softness(v.ahead.compound),
      drs: (v.gapAhead ?? 9) < 1.0 ? 1 : 0,
      overtake_index: overtakeIndexFor(r.difficulty),
      rain: r.isWet ? 1 : 0,
    }, { attack, defend });
    out.odds.overtake = o;
    if (o && o.p >= 0.3 && (v.ers ?? 100) > 30) {
      out.mode = o.p >= 0.45 && consistency >= 80 ? "Attack" : "Push";
      out.ers = "Overtake";
    } else if (o && o.p < 0.12) {
      // No realistic chance: don't cook the tyres in dirty air, wait for the stops
      out.mode = "Balanced";
      out.ers = (v.ers ?? 100) < 60 ? "Harvest" : "Balanced";
    } else {
      out.mode = "Push";
      out.ers = (v.ers ?? 100) > 40 ? "Deploy" : "Balanced";
    }
  } else if (v.behind && (v.gapBehind ?? 99) < 0.9 && !r.sc && !r.vsc) {
    const bp = v.behind.profile || {};
    const myDefend = p.defending != null ? (p.racecraft + p.defending) / 2 : p.racecraft ?? 85;
    const theirAttack = bp.overtaking != null ? (bp.racecraft + bp.overtaking) / 2 : bp.racecraft ?? 85;
    const threat = overtakeOdds({
      gap_ahead: v.gapBehind,
      pace_delta: clamp(-(v.behind.paceDelta ?? 0), -3, 3),
      tyre_age_delta: v.tyreAge - (v.behind.tyreAge ?? v.tyreAge),
      softness_delta: softness(v.behind.compound) - softness(v.compound),
      drs: (v.gapBehind ?? 9) < 1.0 ? 1 : 0,
      overtake_index: overtakeIndexFor(r.difficulty),
      rain: r.isWet ? 1 : 0,
    }, { attack: theirAttack, defend: myDefend });
    out.odds.threat = threat;
    if (threat && threat.p >= 0.15) {
      out.mode = "Defend";
      out.ers = (v.ers ?? 100) > 25 ? "Deploy" : "Balanced";
    }
  } else if (!stopNeeded && v.tyreAge + lapsLeft > v.life * 0.95) {
    // Final stint and the tyres are marginal to the flag: nurse them
    out.mode = "Conserve";
    out.ers = (v.ers ?? 100) < 40 ? "Harvest" : "Balanced";
  } else if ((v.ers ?? 100) < 20) {
    out.ers = "Harvest";
  }
  return out;
}

/** Seconds a stop now gains on the car ahead over the next 3 laps (fresh set vs their old one). */
function undercutGain(v, a, r, lapsLeft) {
  const args = { totalLaps: r.totalLaps };
  const next = chooseNextCompound(v.profile, lapsLeft, v.usedCompounds || [], { lap: r.lap, totalLaps: r.totalLaps });
  let gain = 0;
  for (let j = 1; j <= 3; j++) {
    const theirs = expectedLapTime(a.profile, { ...args, compound: a.compound, tyreAge: (a.tyreAge ?? 0) + j, lap: r.lap + j });
    const ours = expectedLapTime(v.profile, { ...args, compound: next, tyreAge: j - 1, lap: r.lap + j });
    gain += theirs - ours;
  }
  return gain;
}

/** Does this rival still have a stop to make? */
function owesStop(c, lapsLeft, isWet) {
  const used = new Set((c.usedCompounds || []).filter((x) => DRY_COMPOUNDS.includes(x)));
  if (!isWet && c.usedCompounds && used.size < 2) return true;
  return (c.tyreAge ?? 0) + lapsLeft > (c.life ?? 30) * 1.05;
}

function softness(c) {
  return c === "Soft" ? 2 : c === "Medium" ? 1 : 0;
}

/**
 * Pre-race brief, computed locally (the Python service returns the same
 * shape from serve.py). Predicted tyre behaviour per dry compound and the
 * weather call, adjusted for one driver's tyre management.
 */
export function localRaceBrief({ track, driver = null, isWet = false, trackTemp = 35 } = {}) {
  if (!model) return null;
  const tyre = driver?.tyre ?? 85;
  const wearMult = clamp(1 + (85 - tyre) * 0.012, 0.7, 1.35);
  const trackWear = track?.tyreWear ?? 1;
  const compounds = DRY_COMPOUNDS.map((c) => {
    const m = model.degradation?.[c];
    if (!m) return null;
    const stint = Math.max(6, Math.round((m.typical_stint || 20) / (wearMult * trackWear)));
    const at10 = predictDegradation(c, 10, { trackTemp, wearMult, trackWear });
    return { compound: c, lossAfter10: at10?.loss ?? null, perLap: at10?.perLap ?? null, stintLaps: stint, sigma: m.sigma };
  }).filter(Boolean);
  const weather = weatherCall({ rain: isWet ? 1 : 0, humidity: isWet ? 85 : 50, track_temp: trackTemp, air_temp: trackTemp - 10 });
  return { source, compounds, weather };
}
