/**
 * raceStrategy.js
 * ───────────────
 * The pre-race strategy system in one place: what the Race Strategy Room
 * shows and edits, and the rules the quick race (game/raceSimulator.js)
 * follows when it runs a confirmed plan.
 *
 *   forecast        race-day weather with honest uncertainty (and the hidden
 *                   realisation the race will actually run)
 *   plans           per driver: tyre stints, pit laps with flexible windows,
 *                   safety-car policy, race management (pace, tyres, fuel, risk)
 *                   and the wet-weather call
 *   estimates       expected race time of a plan from the shared pace model,
 *                   priced for pit loss, traffic, safety-car odds and weather
 *   recommendations the best plans found by searching compound sequences and
 *                   optimising every stop lap with that estimate
 *   race decisions  how a car on a plan reacts in the race: undercut, cover,
 *                   overcut, worn tyres, safety cars and changing weather
 *
 * Nothing here has its own lap-time maths: every lap, tyre life and pit loss
 * comes from game/paceModel.js, the model the quick race itself runs on.
 * This file imports nothing from raceSimulator.js (the simulator imports it).
 */

import {
  buildPaceProfile, expectedLapTime, tyreLife, tyreWearPct, pitLossOf, chooseNextCompound,
  getOvertakingDifficulty, COMPOUNDS, DRY_COMPOUNDS, SC_PIT_FACTOR, VSC_PIT_FACTOR, parseStrategyCompounds,
} from "../paceModel.js";
import { makeRng, getRaceRules, neutralisationOdds } from "../raceEvents.js";
import { getTrackWetProbability } from "../../utils/raceBalance.js";
import {
  MIN_STINT, MAX_STOPS, planFromLabel, encodePlanLabel, wetPlanKey, parseCustomPitLaps, sanitizeCustomPitLaps,
} from "../../utils/strategyModel.js";
import { qualiConfig } from "../weekend/qualifyingSession.js";

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
export const WET_COMPOUNDS = ["Intermediate", "Wet"];
export const isWetTyre = (c) => WET_COMPOUNDS.includes(c);
/** Mean of the quick sim's random pit-lane extra (0–1.2 s). */
const PIT_EXTRA = 0.6;
export const STRATEGY_VERSION = 1;

// ─── Race management ─────────────────────────────────────────────────────────

/**
 * Pace and tyre modes (also the quick race pit-wall controls). Pushing is
 * quicker per lap but wears the tyres and brings mistakes; no mode is free.
 */
export const QUICK_RACE_MODES = {
  pace: {
    Push:     { pace: -0.22, wear: 1.1,  mistakes: 1.35 },
    Balanced: { pace: 0,     wear: 1.0,  mistakes: 1.0 },
    Conserve: { pace: 0.3,   wear: 0.93, mistakes: 0.7 },
  },
  tyres: {
    Attack:   { pace: -0.12, wear: 1.18 },
    Normal:   { pace: 0,     wear: 1.0 },
    Preserve: { pace: 0.18,  wear: 0.84 },
  },
};

/**
 * Fuel load. Lean: lighter (quicker) for most of the race, but the car owes
 * lift-and-coast laps at the end; every safety-car / VSC lap saves fuel and
 * pays some of that back. Full: heavier early, rich engine modes at the end.
 * Over a green race they cost about the same; what changes is when the pace is.
 */
export const FUEL_MODES = {
  Lean:     { label: "Lean", early: -0.1, liftShare: 0.2, lift: 0.3, note: "Quicker for 60% of the race, lift-and-coast at the end. A safety car saves the fuel." },
  Standard: { label: "Standard", early: 0, note: "Fuel to the flag at full race pace." },
  Full:     { label: "Full", early: 0.06, lateShare: 0.2, late: -0.1, note: "Heavier early, rich engine modes for the final fifth: built for a late attack." },
};
/** Laps of lift-and-coast a safety-car / VSC lap saves. */
export const FUEL_SAVED_PER_SC_LAP = 3;
export const FUEL_SAVED_PER_VSC_LAP = 2;

export function initialFuelDebt(mode, laps) {
  const m = FUEL_MODES[mode];
  return m?.liftShare ? Math.round(laps * m.liftShare) : 0;
}

/** Seconds per lap from the fuel load on `lap` (debt = lift laps still owed). */
export function fuelDelta(mode, lap, laps, debt = 0) {
  const m = FUEL_MODES[mode] || FUEL_MODES.Standard;
  const lapsLeftIncl = laps - lap + 1;
  if (lap <= laps * 0.6) return m.early || 0;
  if (m.lift && debt > 0 && lapsLeftIncl <= debt) return m.lift;
  if (m.late && lapsLeftIncl <= Math.round(laps * m.lateShare)) return m.late;
  return 0;
}

/** Risk tolerance: wheel-to-wheel aggression against mistakes and reliability stress. */
export const RISK_MODES = {
  Cautious:   { label: "Cautious", mistakes: 0.75, variance: 0.9, attack: -0.06, defend: 0.04, dnf: 0.9, note: "Fewer errors and less stress on the car; passes only when they are on." },
  Normal:     { label: "Normal", mistakes: 1, variance: 1, attack: 0, defend: 0, dnf: 1, note: "Standard race risk." },
  Aggressive: { label: "Aggressive", mistakes: 1.3, variance: 1.1, attack: 0.08, defend: 0.03, dnf: 1.1, note: "Late lunges and hard defence: more passes, more errors." },
};

/** Safety car / VSC response. The race reads the policy; it never forces a stop on its own. */
export const SC_POLICIES = {
  window:         { label: "Pit if in the window", short: "In window", note: "Box under a safety car when the planned stop is due or within a couple of laps of its window." },
  opportunistic:  { label: "Pit for any good opportunity", short: "Opportunistic", note: "Take any cheap stop that makes sense: stop due within ~15 laps, tyres past 40%, or the second compound still owed." },
  stay_out:       { label: "Stay out unless necessary", short: "Stay out", note: "Keep the planned stops. Pit under a safety car only with tyres past 75% or a stop due within two laps." },
  track_position: { label: "Prioritise track position", short: "Track position", note: "Pit only if the stop costs at most one place on the road, otherwise inherit the lead of those who stop." },
  fresh_tyres:    { label: "Prioritise fresh tyres", short: "Fresh tyres", note: "Box for new tyres at any neutralisation once the set has done 5 laps, even if it adds a stop." },
};

/** How a car reacts to changing weather. */
export const WET_CALLS = {
  Early:     { label: "Early", note: "Box on the first sign of a change (before the crossover).", lead: 1 },
  Crossover: { label: "At crossover", note: "Box when the other tyre becomes quicker.", lead: 0 },
  Late:      { label: "Late", note: "Hold on a lap or two past the crossover, hoping it passes or a safety car comes.", lead: -1 },
};

export const DEFAULT_APPROACH = Object.freeze({ pace: "Balanced", tyres: "Normal", fuel: "Standard", risk: "Normal" });
export const DEFAULT_SC_POLICY = "window";
export const DEFAULT_WET_CALL = "Crossover";

/** The per-lap settings a plan's approach gives a car (on top of the race objective). */
export function approachMods(approach = DEFAULT_APPROACH) {
  const pm = QUICK_RACE_MODES.pace[approach.pace] || QUICK_RACE_MODES.pace.Balanced;
  const tm = QUICK_RACE_MODES.tyres[approach.tyres] || QUICK_RACE_MODES.tyres.Normal;
  const rk = RISK_MODES[approach.risk] || RISK_MODES.Normal;
  return { pace: pm.pace + tm.pace, wear: pm.wear * tm.wear, mistakes: pm.mistakes * rk.mistakes, risk: rk };
}

// ─── Weather ─────────────────────────────────────────────────────────────────

/** Track wetness where slicks and intermediates are equally quick (from the blended lap model). */
export const CROSSOVER_WETNESS = 0.36;
/** Wetness above which full wets beat intermediates. */
export const WET_TYRE_WETNESS = 1.12;

const RAIN = {
  light:    { ramp: 6, peak: 0.62, label: "Light" },
  moderate: { ramp: 4, peak: 1.0, label: "Moderate" },
  heavy:    { ramp: 3, peak: 1.35, label: "Heavy" },
};
const DRYING_RAMP = 8;

/**
 * Track wetness on a lap: 0 dry, 1 fully wet, above 1 standing water.
 * weather = { startWet, change: { kind: 'rain' | 'drying', lap, ramp, peak } | null }
 */
export function wetnessAt(weather, lap) {
  const base = weather?.startWet ? 1 : 0;
  const ch = weather?.change;
  if (!ch || lap < ch.lap) return base;
  const p = Math.min(1, (lap - ch.lap + 1) / Math.max(1, ch.ramp));
  if (ch.kind === "rain") return base + ((ch.peak ?? 1) - base) * p;
  return base * (1 - p);
}

/** First lap where the other tyre is quicker, or null. */
export function crossoverLapOf(weather, laps) {
  if (!weather?.change) return null;
  for (let lap = weather.change.lap; lap <= laps; lap++) {
    const w = wetnessAt(weather, lap);
    if (weather.change.kind === "rain" ? w >= CROSSOVER_WETNESS : w <= CROSSOVER_WETNESS) return lap;
  }
  return null;
}

/**
 * Lap time on a partly wet track: the dry and wet pace models blended by
 * wetness (so the slick / intermediate crossover falls out of the model), plus
 * the cost of standing water to anything but full wets.
 */
export function mixedLapTime(profiles, w, lapState) {
  if (w <= 0) return expectedLapTime(profiles.dry, lapState);
  const wc = Math.min(1, w);
  const t = (1 - wc) * expectedLapTime(profiles.dry, lapState) + wc * expectedLapTime(profiles.wet, lapState);
  const water = Math.max(0, w - 1);
  return t + water * (lapState.compound === "Wet" ? 0 : lapState.compound === "Intermediate" ? 6 : 10);
}

/** Tyre a car should be on at this wetness. */
export function tyreForWetness(w, peak = w) {
  if (w < CROSSOVER_WETNESS) return "dry";
  return Math.max(w, peak) >= WET_TYRE_WETNESS ? "Wet" : "Intermediate";
}

/**
 * The race-day forecast for a race session, decided from the race seed (so
 * it is the same every time it is built). The forecast the player sees is
 * a probability and a window; `actual` is what the race will run and is
 * not shown. Sprints keep the weekend's conditions all race.
 */
export function buildRaceForecast({ appState, round, wp, laps, sessionId = "RACE", weather = null }) {
  const seed = wp?.weekendContext?.raceSeed ?? 0;
  const rng = makeRng(`${seed}:${sessionId}:forecast`);
  const rules = getRaceRules(appState);
  const startWet = Boolean(wp?.isWet);
  const sprint = sessionId === "SPRINT";
  const trackWet = rules.weatherEnabled ? getTrackWetProbability(`${round?.name || ""} ${round?.circuit || ""}`) : 0;

  // Rolls happen in a fixed order whatever the outcome
  const r1 = rng(); const r2 = rng(); const r3 = rng(); const r4 = rng(); const r5 = rng(); const r6 = rng();
  let chance = 0;
  if (rules.weatherEnabled && !sprint) {
    chance = startWet ? 0.3 + r1 * 0.35 : clamp(trackWet * 1.3 + (r1 - 0.5) * 0.12, 0.03, 0.45);
  }
  const shownChance = Math.round(chance * 20) * 5;
  const centre = Math.round(laps * (0.3 + r2 * 0.42));
  const spread = Math.max(4, Math.round(laps * 0.11));
  const intensity = startWet ? "drying" : r3 < 0.5 ? "light" : r3 < 0.85 ? "moderate" : "heavy";
  const happens = r4 < chance;
  const actualLap = clamp(Math.round(centre + (r5 - 0.5) * 2 * spread), 3, Math.max(4, laps - 6));
  const change = happens
    ? startWet
      ? { kind: "drying", lap: actualLap, ramp: DRYING_RAMP, peak: 0, intensity }
      : { kind: "rain", lap: actualLap, ramp: RAIN[intensity].ramp, peak: RAIN[intensity].peak, intensity }
    : null;

  // What the forecast shows: a window around the expected change, never the exact lap
  const window = [Math.max(2, centre - spread), Math.min(laps - 2, centre + spread)];
  const expectedChange = startWet
    ? { kind: "drying", lap: centre, ramp: DRYING_RAMP, peak: 0 }
    : { kind: "rain", lap: centre, ramp: RAIN[intensity === "drying" ? "moderate" : intensity].ramp, peak: RAIN[intensity === "drying" ? "moderate" : intensity].peak };
  const expectedCrossover = crossoverLapOf({ startWet, change: expectedChange }, laps);
  const xoLead = expectedCrossover != null ? expectedCrossover - centre : 0;
  const air = Math.round(weather?.airTemperature ?? 22);
  const trackT = Math.round(weather?.trackTemperature ?? 34);
  const wetCompound = !startWet && intensity === "heavy" ? "Wet" : "Intermediate";

  return {
    sessionId,
    laps,
    startWet,
    startCondition: startWet ? "Wet" : "Dry",
    airTemperature: air,
    trackTemperature: trackT,
    /** Chance (%) of the change (rain arriving, or the track drying) during the race. */
    chance: shownChance,
    kind: startWet ? "drying" : "rain",
    intensity: startWet ? null : intensity,
    intensityLabel: startWet ? "Drying track" : RAIN[intensity]?.label || "",
    window,
    crossoverWindow: shownChance > 0 && expectedCrossover != null
      ? [clamp(window[0] + xoLead, 2, laps), clamp(window[1] + xoLead, 2, laps)]
      : null,
    wetCompound,
    /** Temperature drop if it rains. */
    rainCooling: startWet ? 0 : Math.round(4 + r6 * 4),
    confidence: shownChance === 0 ? "high" : shownChance < 25 || shownChance > 75 ? "medium" : "low",
    /** Hidden: what the race will run (not shown in the strategy room). */
    actual: { startWet, change },
  };
}

/** Forecast segments for display: [{ from, to, label, chance }] across the race. */
export function forecastOutlook(forecast) {
  const { laps, window, chance, startWet } = forecast;
  if (!chance) return [{ from: 1, to: laps, label: startWet ? "Wet all race" : "Dry all race", chance: 100, tone: startWet ? "wet" : "dry" }];
  const base = startWet ? "Wet" : "Dry";
  const later = chance >= 50 ? (startWet ? "Likely drying" : "Likely wet") : (startWet ? "Probably still wet" : "Probably dry");
  return [
    { from: 1, to: Math.max(1, window[0] - 1), label: base, chance: 100, tone: startWet ? "wet" : "dry" },
    { from: window[0], to: window[1], label: startWet ? `${chance}% chance of drying` : `${chance}% chance of ${forecast.intensityLabel.toLowerCase()} rain`, chance, tone: "change" },
    { from: Math.min(laps, window[1] + 1), to: laps, label: later, chance: chance >= 50 ? chance : 100 - chance, tone: (chance >= 50) !== startWet ? "wet" : "dry" },
  ];
}

// ─── Tyres ───────────────────────────────────────────────────────────────────

/**
 * Race tyre sets for a driver: what qualifying left (new softs and mediums,
 * plus the used softs it scrubbed) and the hards and wet tyres kept for the
 * race. `usedAge` is the laps already on a used set.
 */
export function tyreAllocation(wp, driverName, sessionId = "RACE") {
  const qId = sessionId === "SPRINT" ? "SQ" : "Q";
  const cfg = qualiConfig(qId);
  const left = wp?.sessions?.[qId]?.tyreSets?.[driverName] || null;
  const newSoft = left ? left.Soft ?? 0 : Math.max(0, cfg.softSets - 2);
  const newMed = left ? left.Medium ?? 0 : cfg.mediumSets;
  const usedSoft = Math.max(0, cfg.softSets - newSoft);
  const usedMed = Math.max(0, cfg.mediumSets - newMed);
  return {
    Soft: { new: newSoft, used: usedSoft, usedAge: 3 },
    Medium: { new: newMed + (sessionId === "SPRINT" ? 0 : 1), used: usedMed, usedAge: 3 },
    Hard: { new: 2, used: 0, usedAge: 0 },
    Intermediate: { new: left ? left.Intermediate ?? 4 : 4, used: 0, usedAge: 0 },
    Wet: { new: 3, used: 0, usedAge: 0 },
  };
}

/** Sets a plan needs, per compound, and the starting tyre age (a used set if no new one is left). */
export function setsCheck(plan, sets) {
  const need = {};
  plan.compounds.forEach((c) => { need[c] = (need[c] || 0) + 1; });
  const short = Object.entries(need).filter(([c, n]) => sets?.[c] && n > sets[c].new + sets[c].used).map(([c]) => c);
  const start = plan.compounds[0];
  const startAge = sets?.[start] && sets[start].new < 1 && sets[start].used > 0 ? sets[start].usedAge : 0;
  return { need, short, startAge };
}

/** Per-compound guide for the strategy room, from the driver's pace profile. */
export function compoundGuide(profiles, laps, isWetRace) {
  const p = isWetRace ? profiles.wet : profiles.dry;
  const list = isWetRace ? WET_COMPOUNDS : DRY_COMPOUNDS;
  const ref = expectedLapTime(p, { compound: isWetRace ? "Intermediate" : "Medium", tyreAge: 1, lap: Math.round(laps / 2), totalLaps: laps });
  return list.map((compound) => {
    const life = tyreLife(p, compound);
    const stint = Math.max(MIN_STINT, Math.round(life * 0.92));
    const t1 = expectedLapTime(p, { compound, tyreAge: 1, lap: Math.round(laps / 2), totalLaps: laps });
    const tN = expectedLapTime(p, { compound, tyreAge: Math.max(2, stint - 1), lap: Math.round(laps / 2), totalLaps: laps });
    return {
      compound,
      life: Math.round(life),
      stint,
      pace: +(t1 - ref).toFixed(2),
      deg: +((tN - t1) / Math.max(1, stint - 2)).toFixed(3),
      pros: COMPOUND_NOTES[compound].pros,
      cons: COMPOUND_NOTES[compound].cons,
    };
  });
}

const COMPOUND_NOTES = {
  Soft: { pros: "Fastest over one lap; best launch and restart grip", cons: "High degradation, short stints" },
  Medium: { pros: "Balanced pace and life; flexible pit window", cons: "No standout strength" },
  Hard: { pros: "Longest life; can extend for an overcut", cons: "Slowest when new; weak warm-up after stops" },
  Intermediate: { pros: "Quickest on a damp or drying track", cons: "Overheats as the line dries" },
  Wet: { pros: "Clears standing water", cons: "Slow once the rain eases" },
};

// ─── Estimation ──────────────────────────────────────────────────────────────

/**
 * Laps either side of a planned stop within which a safety car brings the
 * stop forward under each policy (for pricing a plan; the race decides with
 * the real situation, see scPitDecision).
 */
const SC_REACH = { window: 6, opportunistic: 15, stay_out: 2, track_position: 8, fresh_tyres: 20 };

/**
 * Expected race time of a plan, priced as the race would see it:
 *   clean   lap-by-lap pace model with the plan's approach and fuel load
 *   pits    pit-lane loss per stop
 *   traffic places given up rejoining (harder to pass = dearer)
 *   sc      expected saving from stops a safety car / VSC makes cheap (by policy)
 *   weather expected effect of the forecast change (a planned stop after the
 *           rain arrives becomes the switch to intermediates)
 */
export function estimatePlan(ctx, plan) {
  const { profiles, laps, approach = DEFAULT_APPROACH, scPolicy = DEFAULT_SC_POLICY, difficulty = 0.5, odds = { sc: 0.28, vsc: 0.1 }, forecast = null, startAge = 0 } = ctx;
  const mods = approachMods(approach);
  const fuel = approach.fuel || "Standard";
  const debt = initialFuelDebt(fuel, laps);
  const scenario = forecast?.startWet ? { startWet: true, change: forecast.chance >= 40 ? { kind: "drying", lap: Math.round((forecast.window[0] + forecast.window[1]) / 2), ramp: DRYING_RAMP, peak: 0 } : null } : { startWet: false, change: null };
  const bounds = [0, ...plan.pitLaps, laps];
  const pitLoss = pitLossOf(profiles.dry);
  let clean = 0;
  let stint = 0;
  let age = startAge;
  const stintTimes = [];
  let stintT = 0;
  for (let lap = 1; lap <= laps; lap++) {
    while (stint < plan.compounds.length - 1 && lap > bounds[stint + 1]) { stint++; age = 0; stintTimes.push(stintT); stintT = 0; }
    const compound = plan.compounds[stint];
    const w = wetnessAt(scenario, lap);
    const state = { compound, tyreAge: age, lap, totalLaps: laps };
    let t = scenario.startWet || w > 0 ? mixedLapTime(profiles, w, state) : expectedLapTime(profiles.dry, state);
    t += mods.pace + fuelDelta(fuel, lap, laps, debt);
    if (lap === 1) t += 1.5;
    clean += t;
    stintT += t;
    age += mods.wear;
  }
  stintTimes.push(stintT);
  const stops = plan.pitLaps.length;
  const pits = stops * (pitLoss + PIT_EXTRA);
  const traffic = stops * trafficCost(difficulty);
  const reach = SC_REACH[scPolicy] ?? 6;
  const pScNear = clamp(reach / Math.max(10, 0.65 * laps), 0, 1);
  const sc = stops * pitLoss * (odds.sc * pScNear * (1 - SC_PIT_FACTOR) + (odds.vsc || 0) * pScNear * (1 - VSC_PIT_FACTOR));
  let weather = 0;
  if (forecast && !forecast.startWet && forecast.chance > 0) {
    const p = forecast.chance / 100;
    const after = plan.pitLaps.filter((l) => l >= forecast.window[0] - 2).length;
    weather = -p * Math.min(1, after) * (pitLoss + PIT_EXTRA + trafficCost(difficulty));
  }
  // Lean fuel is repaid by neutralised laps: expected safety-car laps reduce the lift owed
  if (debt > 0) {
    const scLaps = odds.sc * 4 * FUEL_SAVED_PER_SC_LAP + (odds.vsc || 0) * 2 * FUEL_SAVED_PER_VSC_LAP;
    const lift = FUEL_MODES[fuel].lift;
    clean -= Math.min(debt, scLaps) * lift;
  }
  const total = clean + pits + traffic - sc + weather;
  return { total, clean, pits, traffic, sc, weather, stops, stintTimes };
}

/**
 * Time a stop costs in traffic on top of the pit lane: rejoining behind cars
 * that have to be passed again. Grows steeply with how hard passing is
 * (≈1.5 s at Bahrain, ≈4 s at an average track, ≈11 s at Monaco).
 */
export function trafficCost(difficulty) {
  return 1 + difficulty * difficulty * 11;
}

/** Is this a legal plan shape (dry rules, stint lengths)? */
function shapeOk(compounds, pitLaps, laps, startWet) {
  if (compounds.length !== pitLaps.length + 1) return false;
  if (!startWet && new Set(compounds.filter((c) => DRY_COMPOUNDS.includes(c))).size < 2) return false;
  let prev = 0;
  for (const l of pitLaps) { if (l - prev < MIN_STINT || l > laps - 2) return false; prev = l; }
  return laps - prev >= 2;
}

/** Even split of the race by tyre life (no jitter). */
function lifeSplit(profile, compounds, laps, from = 0) {
  if (compounds.length < 2) return [];
  const lives = compounds.map((c) => tyreLife(profile, c));
  const total = lives.reduce((a, b) => a + b, 0);
  const span = laps - from;
  const pits = [];
  let acc = 0;
  for (let i = 0; i < compounds.length - 1; i++) {
    acc += lives[i];
    const prev = i > 0 ? pits[i - 1] : from;
    pits.push(clamp(from + Math.round((acc / total) * span), prev + MIN_STINT, laps - 2 - MIN_STINT * (compounds.length - 2 - i)));
  }
  return pits;
}

/** Best pit laps for a compound sequence (coordinate descent on the estimate). */
export function optimisePitLaps(ctx, compounds, seed = null) {
  const { laps } = ctx;
  let pitLaps = seed && seed.length === compounds.length - 1 ? seed.slice() : lifeSplit(ctx.profiles.dry, compounds, laps);
  if (!shapeOk(compounds, pitLaps, laps, ctx.forecast?.startWet)) return null;
  let best = estimatePlan(ctx, { compounds, pitLaps }).total;
  for (let iter = 0; iter < 40; iter++) {
    let improved = false;
    for (let i = 0; i < pitLaps.length; i++) {
      for (const step of [-3, -1, 1, 3]) {
        const trial = pitLaps.slice();
        trial[i] += step;
        if (!shapeOk(compounds, trial, laps, ctx.forecast?.startWet)) continue;
        const t = estimatePlan(ctx, { compounds, pitLaps: trial }).total;
        if (t < best - 1e-6) { best = t; pitLaps = trial; improved = true; }
      }
    }
    if (!improved) break;
  }
  return { compounds, pitLaps, total: best };
}

/**
 * Pit windows for a plan: for each stop, the laps it can move to (others
 * fixed) and stay within `tolerance` seconds of the best lap for it.
 */
export function pitWindows(ctx, plan, tolerance = 2.0) {
  const { laps } = ctx;
  return plan.pitLaps.map((lap, i) => {
    const lo = (i > 0 ? plan.pitLaps[i - 1] : 0) + MIN_STINT;
    const hi = Math.min(laps - 2, (i < plan.pitLaps.length - 1 ? plan.pitLaps[i + 1] : laps) - MIN_STINT);
    const costs = [];
    for (let l = lo; l <= hi; l++) {
      const pitLaps = plan.pitLaps.slice(); pitLaps[i] = l;
      costs.push({ l, t: estimatePlan(ctx, { ...plan, pitLaps }).total });
    }
    if (!costs.length) return { earliest: lap, optimal: lap, latest: lap };
    const bestC = costs.reduce((a, b) => (b.t < a.t ? b : a));
    let earliest = bestC.l; let latest = bestC.l;
    while (earliest - 1 >= lo && costs[earliest - 1 - lo].t <= bestC.t + tolerance) earliest--;
    while (latest + 1 <= hi && costs[latest + 1 - lo].t <= bestC.t + tolerance) latest++;
    // The planned lap is always inside its own window
    return { earliest: Math.min(earliest, lap), optimal: bestC.l, latest: Math.max(latest, lap) };
  });
}

function sequences(n) {
  const out = [];
  const rec = (acc) => {
    if (acc.length === n) { out.push(acc.slice()); return; }
    DRY_COMPOUNDS.forEach((c) => { acc.push(c); rec(acc); acc.pop(); });
  };
  rec([]);
  return out.filter((s) => new Set(s).size >= 2);
}

/**
 * Plans ranked by estimated race time. Dry start: every 1- and 2-stop
 * sequence (and 3-stop where tyres are very short-lived). Wet start: an
 * intermediate (or full wet) opening stint, then the best dry finish from
 * the expected crossover.
 */
export function recommendPlans(ctx, { count = 4 } = {}) {
  const { laps, forecast } = ctx;
  const results = [];
  if (forecast?.startWet) {
    const xo = forecast.crossoverWindow ? Math.round((forecast.crossoverWindow[0] + forecast.crossoverWindow[1]) / 2) : Math.round(laps * 0.4);
    const start = "Intermediate";
    const tails = [["Medium"], ["Hard"], ["Soft"], ["Medium", "Hard"], ["Soft", "Medium"], ["Hard", "Medium"]];
    tails.forEach((tail) => {
      const compounds = [start, ...tail];
      const seed = [clamp(xo, MIN_STINT, laps - 2 - MIN_STINT * tail.length), ...lifeSplit(ctx.profiles.dry, tail, laps, xo).slice(0, tail.length - 1)];
      if (!shapeOk(compounds, seed, laps, true)) return;
      const total = estimatePlan(ctx, { compounds, pitLaps: seed }).total;
      results.push({ compounds, pitLaps: seed, total });
    });
  } else {
    const hardLife = tyreLife(ctx.profiles.dry, "Hard");
    const maxStops = hardLife * 2.4 < laps ? 3 : 2;
    for (let n = 2; n <= maxStops + 1; n++) {
      sequences(n).forEach((compounds) => {
        const r = optimisePitLaps(ctx, compounds);
        if (r) results.push(r);
      });
    }
  }
  results.sort((a, b) => a.total - b.total);
  // Alternatives that differ: first one per (stops, starting tyre), then fill by time
  const picked = [];
  const key = (r) => `${r.pitLaps.length}:${r.compounds[0]}`;
  results.forEach((r) => { if (picked.length < count && !picked.some((p) => key(p) === key(r))) picked.push(r); });
  results.forEach((r) => { if (picked.length < count && !picked.includes(r)) picked.push(r); });
  picked.sort((a, b) => a.total - b.total);
  return picked.map((r, i) => {
    const plan = { compounds: r.compounds, pitLaps: r.pitLaps };
    return { ...plan, rank: i + 1, total: r.total, stops: r.pitLaps.length, windows: pitWindows(ctx, plan), delta: r.total - picked[0].total };
  });
}

// ─── Plans ───────────────────────────────────────────────────────────────────

/** Strategy context for one driver: dual pace profiles and race constants. */
export function strategyContext({ team, driver, round, laps, weekendContext, appState, forecast, approach, scPolicy, startAge = 0 }) {
  const profiles = {
    dry: buildPaceProfile({ team, driver, track: round, isWet: false, weekendContext, appState }),
    wet: buildPaceProfile({ team, driver, track: round, isWet: true, weekendContext, appState }),
  };
  const rules = getRaceRules(appState);
  const odds = neutralisationOdds(rules, round);
  return {
    profiles, laps, forecast, approach: approach || DEFAULT_APPROACH, scPolicy: scPolicy || DEFAULT_SC_POLICY,
    difficulty: getOvertakingDifficulty(round), odds: { sc: odds.sc, vsc: odds.vsc }, startAge,
    pitLoss: pitLossOf(profiles.dry),
  };
}

/** A complete plan with every setting at its default. */
export function makePlan(base, extra = {}) {
  return {
    compounds: base.compounds.slice(),
    pitLaps: base.pitLaps.slice(),
    windows: (base.windows || []).map((w) => ({ ...w })),
    scPolicy: extra.scPolicy || base.scPolicy || DEFAULT_SC_POLICY,
    approach: { ...DEFAULT_APPROACH, ...(base.approach || {}), ...(extra.approach || {}) },
    wetCall: extra.wetCall || base.wetCall || DEFAULT_WET_CALL,
    source: extra.source || base.source || "custom",
  };
}

/** Fit every window around its pit lap (after an edit). */
export function fitWindows(plan, laps, suggested = null) {
  const windows = plan.pitLaps.map((lap, i) => {
    const prev = i > 0 ? plan.pitLaps[i - 1] : 0;
    const next = i < plan.pitLaps.length - 1 ? plan.pitLaps[i + 1] : laps;
    const old = plan.windows?.[i] || suggested?.[i] || { earliest: lap - 3, latest: lap + 3 };
    const width = [Math.max(0, (old.optimal ?? lap) - old.earliest), Math.max(0, old.latest - (old.optimal ?? lap))];
    return {
      earliest: clamp(Math.min(lap, lap - width[0]), prev + MIN_STINT, lap),
      optimal: lap,
      latest: clamp(Math.max(lap, lap + width[1]), lap, Math.min(laps - 2, next - MIN_STINT)),
    };
  });
  return { ...plan, windows };
}

/** Problems with a plan for the race conditions. `blocking` ones stop it from being confirmed. */
export function validatePlan(plan, { laps, startWet = false, sets = null, sprint = false }) {
  const issues = [];
  if (!plan?.compounds?.length) return [{ blocking: true, text: "Choose a starting tyre." }];
  const start = plan.compounds[0];
  if (sprint) {
    if (startWet && !isWetTyre(start)) issues.push({ blocking: false, text: "The track is wet: the car will start on intermediates." });
    if (!startWet && isWetTyre(start)) issues.push({ blocking: true, text: "Slicks only on a dry track." });
    return issues;
  }
  if (plan.pitLaps.length > MAX_STOPS) issues.push({ blocking: true, text: `No more than ${MAX_STOPS} planned stops.` });
  if (plan.compounds.length !== plan.pitLaps.length + 1) issues.push({ blocking: true, text: "Each stop needs a tyre for the next stint." });
  if (!startWet) {
    if (isWetTyre(start)) issues.push({ blocking: true, text: "The race starts dry: start on slicks." });
    if (new Set(plan.compounds.filter((c) => DRY_COMPOUNDS.includes(c))).size < 2) issues.push({ blocking: true, text: "A dry race needs two different dry compounds." });
    if (plan.compounds.slice(1).some(isWetTyre)) issues.push({ blocking: true, text: "Plan dry tyres only; the race fits wet tyres itself if it rains." });
  } else {
    if (!isWetTyre(start)) issues.push({ blocking: true, text: "The race starts wet: start on intermediates or full wets." });
    if (plan.compounds.slice(1).some(isWetTyre)) issues.push({ blocking: true, text: "After the opening stint, plan the slicks for when it dries." });
  }
  let prev = 0;
  plan.pitLaps.forEach((l, i) => {
    if (l - prev < MIN_STINT) issues.push({ blocking: true, text: `Stint ${i + 1} is shorter than ${MIN_STINT} laps.` });
    if (l > laps - 2) issues.push({ blocking: true, text: `Stop ${i + 1} is too close to the flag.` });
    const w = plan.windows?.[i];
    if (w && (l < w.earliest || l > w.latest)) issues.push({ blocking: false, text: `Stop ${i + 1} sits outside its own window.` });
    prev = l;
  });
  if (sets) {
    const chk = setsCheck(plan, sets);
    chk.short.forEach((c) => issues.push({ blocking: false, text: `Not enough ${c.toLowerCase()} sets for this plan: a used set will be fitted.` }));
    if (chk.startAge > 0) issues.push({ blocking: false, text: `No new ${start.toLowerCase()} set left: starts on a used set (${chk.startAge} laps old).` });
  }
  return issues;
}

/** Initial plan for a driver: the locked strategy-builder label if any, else the top recommendation. */
export function initialPlan({ wp, driverName, ctx, recs, laps, sprint = false }) {
  if (sprint) {
    const soft = tyreLife(ctx.profiles.dry, "Soft") >= laps;
    return makePlan({ compounds: [ctx.forecast?.startWet ? "Intermediate" : soft ? "Soft" : "Medium"], pitLaps: [] }, { source: "recommended" });
  }
  const shared = planFromShared({ wp, driverName, ctx, laps });
  if (shared) return shared;
  const r = recs[0];
  return makePlan({ compounds: r.compounds, pitLaps: r.pitLaps, windows: r.windows }, { source: "recommended" });
}

// ─── One plan per driver, shared with Setup and strategy ────────────────────
// The Grand Prix plan lives in wp.selectedStrategies as a label: under the
// driver's name for a dry start, under wetPlanKey(name) for a wet start. The
// Setup and strategy builder locks plans there; the strategy room reads it
// when it opens and writes every change back, so both screens show the same
// plan. Settings only the room has (pit windows, safety car policy, race
// management, wet call) stay in the room's draft (wp.strategyRoom.RACE).

/** selectedStrategies key of a driver's Grand Prix plan for this start condition. */
export function sharedPlanKey(driverName, startWet) {
  return startWet ? wetPlanKey(driverName) : driverName;
}

/** Compounds and pit laps from a shared label; wet labels keep their wet tyres. */
export function parseSharedLabel(label, ctx, laps) {
  if (!label) return null;
  const startWet = Boolean(ctx.forecast?.startWet);
  let p;
  if (startWet) {
    const compounds = parseStrategyCompounds(label).slice(0, MAX_STOPS + 1);
    if (!compounds.length) return null;
    const pitLaps = sanitizeCustomPitLaps(parseCustomPitLaps(label), laps, compounds.length)
      || lifeSplit(ctx.profiles.wet, compounds, laps);
    p = { compounds, pitLaps };
  } else {
    p = planFromLabel(label, ctx.profiles.dry, laps);
  }
  return p && shapeOk(p.compounds, p.pitLaps, laps, startWet) ? { compounds: p.compounds, pitLaps: p.pitLaps } : null;
}

/** Shared label of a driver, or undefined. */
export function sharedLabel(wp, driverName, startWet) {
  return wp?.selectedStrategies?.[sharedPlanKey(driverName, startWet)];
}

/**
 * Room plan built from the shared label, keeping the room-only settings of
 * `draft` (and its windows when the pit laps did not move). Null if there is
 * no usable label.
 */
export function planFromShared({ wp, driverName, ctx, laps, draft = null }) {
  const p = parseSharedLabel(sharedLabel(wp, driverName, Boolean(ctx.forecast?.startWet)), ctx, laps);
  if (!p) return null;
  const sameStops = draft && draft.pitLaps?.join() === p.pitLaps.join();
  const base = { compounds: p.compounds, pitLaps: p.pitLaps, windows: sameStops ? draft.windows : [] };
  const extras = draft ? { scPolicy: draft.scPolicy, approach: draft.approach, wetCall: draft.wetCall } : {};
  return fitWindows(makePlan(base, { ...extras, source: draft?.source === "custom" ? "custom" : "locked" }), laps, pitWindows(ctx, p));
}

/** Strategy label for the save (the strategy builder and the post-race review read labels). */
export function planLabel(plan) {
  return encodePlanLabel({ compounds: plan.compounds, pitLaps: plan.pitLaps });
}

/** Frozen copy of the confirmed strategy for the race record (what the race reads). */
export function snapshotStrategy({ plans, forecast, sets }) {
  const clean = {};
  Object.entries(plans).forEach(([name, p]) => {
    clean[name] = {
      compounds: p.compounds.slice(), pitLaps: p.pitLaps.slice(), windows: (p.windows || []).map((w) => ({ ...w })),
      scPolicy: p.scPolicy, approach: { ...p.approach }, wetCall: p.wetCall,
      startAge: sets?.[name] ? setsCheck(p, sets[name]).startAge : 0,
    };
  });
  return { version: STRATEGY_VERSION, plans: clean, weather: forecast?.actual || null, forecast: forecast ? { ...forecast, actual: undefined } : null };
}

// ─── Race decisions (read by the quick race each lap) ────────────────────────

/** Window for a pit lap: the plan's window containing it, else ±2 laps. */
export function windowFor(windows, lap) {
  if (lap == null) return null;
  const w = (windows || []).find((x) => lap >= x.earliest && lap <= x.latest);
  return w || { earliest: lap - 2, optimal: lap, latest: lap + 2 };
}

/**
 * Green-flag stop decision for a car on a plan, around its target lap.
 * Returns { pit, kind } or { extend: true, kind: 'overcut' } or null.
 *   undercut  in the window, a car on the same stops just ahead and fresh tyres would jump it
 *   cover     in the window and the car just behind pitted last lap
 *   overcut   at the target but the car ahead just pitted: stay out on clear track
 *   worn      tyres at the cliff before the window
 *   planned   the target lap (or the window closing)
 */
export function plannedPitDecision({ lap, target, window, wearFrac, lapsLeft, ahead, behind, undercutGain }) {
  if (target == null || lapsLeft <= 2) return null;
  const win = window || { earliest: target - 2, latest: target + 2 };
  if (wearFrac >= 1 && lap < win.earliest) return { pit: true, kind: "worn" };
  if (lap >= win.earliest && lap < target) {
    if (behind && behind.pittedLastLap && behind.sameStops && behind.gap < undercutGain + 1) return { pit: true, kind: "cover" };
    if (ahead && ahead.sameStops && !ahead.pittedLastLap && ahead.gap > 0.25 && ahead.gap < undercutGain && wearFrac >= 0.4) return { pit: true, kind: "undercut" };
  }
  if (lap >= target) {
    if (lap < win.latest && wearFrac < 0.8 && ahead && ahead.pittedLastLap && ahead.gap < 3.5) return { extend: true, kind: "overcut" };
    return { pit: true, kind: "planned" };
  }
  return null;
}

/**
 * Safety car / VSC stop decision under the car's policy. Never automatic:
 * it weighs tyre wear, laps left, places lost in the pit lane, the next
 * planned stop and whether the second compound is still owed.
 * Returns { pit, replaces, reason } or null.
 */
export function scPitDecision({ policy = DEFAULT_SC_POLICY, lap, lapsLeft, tyreAge, wearFrac, nextStop, window, needsCompound, placesLost, freshCanFinish }) {
  if (lapsLeft <= 4 || tyreAge < 3) return null;
  const due = nextStop != null ? nextStop - lap : null;
  const win = window || (nextStop != null ? { earliest: nextStop - 2, latest: nextStop + 2 } : null);
  const replaces = due != null && due <= 15;
  let pit;
  switch (policy) {
    case "opportunistic":
      pit = tyreAge >= 5 && ((due != null && due <= 15) || wearFrac >= 0.4 || (needsCompound && lapsLeft < 30));
      break;
    case "stay_out":
      pit = wearFrac >= 0.75 || (due != null && due <= 2) || (needsCompound && lapsLeft <= 12);
      break;
    case "track_position":
      pit = placesLost <= 1 && ((due != null && due <= 12) || wearFrac >= 0.5 || needsCompound);
      break;
    case "fresh_tyres":
      pit = tyreAge >= 5 && (freshCanFinish || due != null || needsCompound);
      break;
    case "window":
    default:
      pit = (win != null && lap >= win.earliest - 3 && lap <= win.latest + 1) || (needsCompound && lapsLeft < 22) || wearFrac >= 0.85;
      break;
  }
  if (!pit) return null;
  return { pit: true, replaces: replaces || policy !== "fresh_tyres", reason: SC_POLICIES[policy]?.short || policy };
}

/**
 * Weather stop: should a car switch tyres this lap? `threshold` moves the
 * call (players by their wet call, AI by a per-car temperament).
 * Returns the tyre to fit or null.
 */
export function weatherPitDecision({ compound, w, wNext, peak, call = DEFAULT_WET_CALL, threshold = null, lapsLeft }) {
  if (lapsLeft <= 1) return null;
  const onWet = isWetTyre(compound);
  const lead = WET_CALLS[call]?.lead ?? 0;
  if (!onWet) {
    const trig = threshold ?? (lead > 0 ? 0.22 : lead < 0 ? 0.55 : CROSSOVER_WETNESS);
    const seen = lead > 0 ? Math.max(w, wNext) : w;
    if (seen >= trig) return tyreForWetness(Math.max(w, CROSSOVER_WETNESS), peak) === "Wet" ? "Wet" : "Intermediate";
    return null;
  }
  // On wet tyres: full wets to inters as the water clears, slicks once it is dry enough
  const trig = threshold ?? (lead > 0 ? 0.48 : lead < 0 ? 0.2 : CROSSOVER_WETNESS);
  const seen = lead > 0 ? Math.min(w, wNext) : w;
  if (seen <= trig) return "dry";
  if (compound === "Wet" && w < WET_TYRE_WETNESS - 0.1) return "Intermediate";
  if (compound === "Intermediate" && w >= WET_TYRE_WETNESS + 0.05) return "Wet";
  return null;
}

/** Dry compound for a stop on a drying track: the plan's next dry tyre if it can go far enough, else the best that can. */
export function dryCompoundAfterRain(profile, planned, lapsLeft, used, lap, totalLaps) {
  if (planned && DRY_COMPOUNDS.includes(planned) && tyreLife(profile, planned) * 1.15 >= Math.min(lapsLeft, 25)) return planned;
  return chooseNextCompound({ ...profile, isWet: false }, lapsLeft, used.filter((c) => DRY_COMPOUNDS.includes(c)), { lap, totalLaps });
}

export { tyreWearPct, COMPOUNDS };
