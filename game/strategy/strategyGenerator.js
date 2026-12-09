/**
 * strategyGenerator.js
 * ────────────────────
 * Pre-race strategy generator: a handful of genuinely different, track-,
 * car- and driver-specific race strategies for one driver, each with its
 * expected outcome, risk and the evidence behind it.
 *
 *   Historical lap dataset ─► circuitIntel (circuit stats + calibration)
 *        │                         │
 *        │        race-intelligence models (degradation, pit timing, undercut,
 *        │        results-from-grid; game/ai/raceIntelligence.js)
 *        ▼                         ▼
 *   pace model (calibrated per circuit, per car/driver) ─► candidate plans
 *        ─► pit-lap optimisation (clean-air race time)
 *        ─► seeded Monte Carlo races from the real grid (rollout simulator)
 *        ─► strategy roles (aggressive / balanced / conservative / alternative)
 *        ─► explanations tied to the numbers
 *
 * Nothing here touches React or game state. Inputs are plain objects (pace
 * profiles built by the caller with buildPaceProfile), so the same call can
 * run in a Web Worker. The same inputs and seed always give the same output.
 *
 * Sources are kept apart on purpose: every figure the UI shows is tagged
 * "historical" (what happened in real races), "model" (an ML prediction from
 * the race-intelligence models) or "simulation" (this game's pace model and
 * Monte Carlo races).
 */

import {
  expectedLapTime,
  tyreLife,
  tyreDegPenalty,
  tyreWearPct,
  pitLossOf,
  chooseNextCompound,
  gaussian,
  clamp,
  DRY_COMPOUNDS,
  COMPOUNDS,
  parseStrategyCompounds,
} from "../paceModel.js";
import { stepLap, needsCompoundRule } from "./strategyRollout.js";
import { mulberry32, hashString } from "../setup/carSetup.js";
import { getCircuitIntel, evidenceLabel } from "./circuitIntel.js";
import { neutralisationOdds, rollNeutralisations, rollStartIncidents, inRange, DEFAULT_SC_WINDOW } from "../raceEvents.js";
import { predictDegradation, undercutOdds, pitCall, getRaceIntelStatus } from "../ai/raceIntelligence.js";
import { expectedResults } from "../driverDevelopment.js";

// ─── Constants ───────────────────────────────────────────────────────────────

/** Shortest stint the quick sim will run as planned (it drops stops closer than 3 laps apart). */
export const MIN_STINT = 4;
export const MAX_STOPS = 3;
/** Mean of the engines' random pit-lane extra on top of the pit loss. */
const PIT_EXTRA = 0.6;
export { DEFAULT_SC_WINDOW };
const WET_COMPOUNDS = ["Intermediate", "Wet"];
const KEY = { Soft: "S", Medium: "M", Hard: "H", Intermediate: "I", Wet: "W" };
const POINTS_POSITIONS = 10;

export const STRATEGY_TYPES = {
  aggressive: { label: "Aggressive", letter: "A" },
  balanced: { label: "Balanced", letter: "B" },
  conservative: { label: "Conservative", letter: "C" },
  alternative: { label: "Alternative", letter: "D" },
  extra: { label: "Option", letter: "E" },
};

export const DEFAULT_CONFIG = { count: 4, rollouts: 48, seed: null };

const round = (v, d = 1) => { const f = 10 ** d; return Math.round(v * f) / f; };
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
const quantile = (sorted, q) => {
  if (!sorted.length) return NaN;
  const i = (sorted.length - 1) * q;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
};
export const planKey = (p) => `${p.compounds.map((c) => KEY[c] || c[0]).join("")}|${p.pitLaps.join(",")}|${p.scWindow ?? DEFAULT_SC_WINDOW}`;
export const sequenceLabel = (compounds) => compounds.map((c) => KEY[c] || c[0]).join("–");

// ─── Clean-air projection (pace model) ───────────────────────────────────────

/**
 * Lap-by-lap projection of a plan: lap time with no traffic or noise, wear,
 * and the time lost to tyre age, per stint. Same maths the race engines use.
 */
export function projectPlan(profile, plan, totalLaps) {
  const bounds = [0, ...plan.pitLaps, totalLaps];
  const stints = [];
  const laps = [];
  let total = 0;
  let wearLoss = 0;
  const pitLoss = pitLossOf(profile);
  for (let s = 0; s < plan.compounds.length; s++) {
    const compound = plan.compounds[s];
    const start = bounds[s] + 1;
    const end = bounds[s + 1];
    const life = tyreLife(profile, compound);
    let time = 0;
    let loss = 0;
    for (let lap = start; lap <= end; lap++) {
      const age = lap - start;
      let t = expectedLapTime(profile, { compound, tyreAge: age, lap, totalLaps });
      // Seconds lost to tyre age (not the cold out-lap, which every stint pays)
      const ageLoss = tyreDegPenalty(profile, compound, age) - (age < 1 ? 0.6 * (1 - age) : 0);
      loss += Math.max(0, ageLoss);
      const pit = lap === end && s < plan.compounds.length - 1;
      if (pit) t += pitLoss + PIT_EXTRA;
      time += t;
      laps.push({ lap, compound, stint: s, age: age + 1, wear: tyreWearPct(profile, compound, age + 1), lapTime: t, pit });
    }
    const n = end - start + 1;
    const degPerLap = n > 1 ? (tyreDegPenalty(profile, compound, Math.min(n - 1, life)) - tyreDegPenalty(profile, compound, 1)) / Math.max(1, Math.min(n - 1, life) - 1) : 0;
    stints.push({
      compound, start, end, laps: n, life: round(life, 1), time, wearLoss: loss,
      endWear: tyreWearPct(profile, compound, n), pastCliff: Math.max(0, n - life), degPerLap,
    });
    total += time;
    wearLoss += loss;
  }
  const stops = plan.pitLaps.length;
  return { total, laps, stints, wearLoss, pitLoss: stops * (pitLoss + PIT_EXTRA), stops, peakWear: Math.max(0, ...laps.map((l) => l.wear)) };
}

const cleanTime = (profile, plan, N) => projectPlan(profile, plan, N).total;

/**
 * Can the race engines run this plan exactly as written? They call a car in
 * once a set passes 125% of its life (unless 3 laps or fewer are left), and
 * only fit the planned last compound if it can reach the flag (life × 1.15).
 * A plan that breaks either is changed mid-race, so the generator never
 * proposes one. Returns null if fine, else the reason.
 */
export function planExecutionIssue(profile, plan, N) {
  const bounds = [0, ...plan.pitLaps, N];
  for (let s = 0; s < plan.compounds.length; s++) {
    const n = bounds[s + 1] - bounds[s];
    const life = tyreLife(profile, plan.compounds[s]);
    const forcedAt = Math.floor(life * 1.25) + 2; // first stint lap that starts past 125% of life
    const last = s === plan.compounds.length - 1;
    if (n >= forcedAt && (!last || N - (bounds[s] + forcedAt) > 3)) {
      return `Stint ${s + 1} (${plan.compounds[s].toLowerCase()}) runs ${n} laps; the car is called in after ${forcedAt - 1} at the latest.`;
    }
    if (last && s > 0 && life * 1.15 < n) {
      return `The ${plan.compounds[s].toLowerCase()} can't reach the flag from lap ${bounds[s]}: a harder tyre would be fitted instead.`;
    }
  }
  return null;
}

/** Initial pit laps: stints sized by each compound's life (the quick sim's own split, no jitter). */
function lifeSplit(profile, compounds, N) {
  if (compounds.length < 2) return [];
  const lives = compounds.map((c) => tyreLife(profile, c));
  const total = lives.reduce((a, b) => a + b, 0);
  const pits = [];
  let acc = 0;
  for (let i = 0; i < compounds.length - 1; i++) {
    acc += lives[i];
    const prev = i > 0 ? pits[i - 1] : 0;
    pits.push(clamp(Math.round((acc / total) * N), prev + MIN_STINT, N - MIN_STINT * (compounds.length - 1 - i)));
  }
  return pits;
}

function boundsFor(pitLaps, i, N) {
  const prev = i > 0 ? pitLaps[i - 1] : 0;
  const next = i < pitLaps.length - 1 ? pitLaps[i + 1] : N;
  return { min: prev + MIN_STINT, max: next - MIN_STINT };
}

/**
 * Coordinate descent on the pit laps for the lowest clean-air race time.
 * `fixed` = indices of stops that must stay where they are.
 */
export function optimisePitLaps(profile, compounds, N, init = null, fixed = []) {
  let pitLaps = (init || lifeSplit(profile, compounds, N)).slice();
  if (!pitLaps.length) return { compounds, pitLaps: [] };
  // Plans the engines would change mid-race carry a large penalty, so the search walks out of them
  const cost = (p) => cleanTime(profile, { compounds, pitLaps: p }, N) + (planExecutionIssue(profile, { compounds, pitLaps: p }, N) ? 1e4 : 0);
  let best = cost(pitLaps);
  for (let pass = 0; pass < 4; pass++) {
    let moved = false;
    for (let i = 0; i < pitLaps.length; i++) {
      if (fixed.includes(i)) continue;
      const { min, max } = boundsFor(pitLaps, i, N);
      for (let lap = min; lap <= max; lap++) {
        if (lap === pitLaps[i]) continue;
        const trial = pitLaps.slice();
        trial[i] = lap;
        const t = cost(trial);
        if (t < best - 1e-6) { best = t; pitLaps = trial; moved = true; }
      }
    }
    if (!moved) break;
  }
  return { compounds, pitLaps };
}

/** For each stop, the laps it can move to while costing at most `tol` seconds of clean-air time. */
export function pitWindows(profile, plan, N, tol = 1.5) {
  const base = cleanTime(profile, plan, N);
  return plan.pitLaps.map((l, i) => {
    const { min, max } = boundsFor(plan.pitLaps, i, N);
    let lo = l;
    let hi = l;
    for (let lap = l - 1; lap >= min; lap--) {
      const t = plan.pitLaps.slice(); t[i] = lap;
      if (planExecutionIssue(profile, { ...plan, pitLaps: t }, N) || cleanTime(profile, { ...plan, pitLaps: t }, N) - base > tol) break;
      lo = lap;
    }
    for (let lap = l + 1; lap <= max; lap++) {
      const t = plan.pitLaps.slice(); t[i] = lap;
      if (planExecutionIssue(profile, { ...plan, pitLaps: t }, N) || cleanTime(profile, { ...plan, pitLaps: t }, N) - base > tol) break;
      hi = lap;
    }
    return [lo, hi];
  });
}

/** Rules a plan must meet: stint lengths, stop count, two dry compounds in the dry, wet tyres in the wet. */
export function planIsLegal(plan, N, isWet) {
  if (plan.compounds.length !== plan.pitLaps.length + 1) return false;
  if (plan.pitLaps.length > MAX_STOPS) return false;
  let prev = 0;
  for (const l of plan.pitLaps) {
    if (!Number.isInteger(l) || l - prev < MIN_STINT || l > N - MIN_STINT) return false;
    prev = l;
  }
  if (isWet) return plan.compounds.every((c) => WET_COMPOUNDS.includes(c));
  if (!plan.compounds.every((c) => DRY_COMPOUNDS.includes(c))) return false;
  return new Set(plan.compounds).size >= 2;
}

function sequences(isWet) {
  const pool = isWet ? WET_COMPOUNDS : DRY_COMPOUNDS;
  const out = [];
  const rec = (seq) => {
    if (seq.length >= (isWet ? 1 : 2) && (isWet || new Set(seq).size >= 2)) out.push(seq.slice());
    if (seq.length === MAX_STOPS + 1) return;
    pool.forEach((c) => { seq.push(c); rec(seq); seq.pop(); });
  };
  pool.forEach((c) => rec([c]));
  return out;
}

// ─── Inputs ──────────────────────────────────────────────────────────────────

/**
 * Plain inputs for one driver. The caller builds pace profiles (they need the
 * game state); everything here is serialisable.
 *
 * @param o.track          calendar track { round, name, circuit, laps, tyreWear, baseTime }
 * @param o.totalLaps
 * @param o.driverName
 * @param o.field          [{ id, team, profile, aiOptions }] every car, incl. ours;
 *                         aiOptions = [{ label, weight }]: the strategies the AI
 *                         would pick from for that car (raceEvents.aiStrategyWeights)
 * @param o.grid           driver names in grid order (qualifying), or null → by pace
 * @param o.isWet          race conditions to plan for
 * @param o.rainProbability 0–1, before the weather is known
 * @param o.rules          { scFrequency } season rules (getRaceRules)
 */
export function makeInputs(o) {
  const order = o.grid?.length
    ? o.field.slice().sort((a, b) => idx(o.grid, a.id) - idx(o.grid, b.id))
    : o.field.slice().sort((a, b) => a.profile.staticDelta - b.profile.staticDelta);
  return {
    track: { round: o.track?.round ?? null, name: o.track?.name || "", circuit: o.track?.circuit || "", laps: o.totalLaps },
    totalLaps: o.totalLaps,
    driverName: o.driverName,
    teamName: o.field.find((f) => f.id === o.driverName)?.team || "",
    field: order.map((f) => ({ id: f.id, team: f.team, profile: f.profile, aiOptions: f.aiOptions || null, dnfPerLap: f.dnfPerLap ?? 0 })),
    gridKnown: Boolean(o.grid?.length),
    isWet: Boolean(o.isWet),
    rainProbability: clamp(o.rainProbability ?? 0, 0, 1),
    rules: { scFrequency: o.rules?.scFrequency ?? 1 },
    difficulty: o.difficulty ?? 0.5,
  };
}
const idx = (arr, name) => { const i = arr.indexOf(name); return i < 0 ? arr.length : i; };

export function inputsSeed(inputs, extra = "") {
  const me = inputs.field.find((f) => f.id === inputs.driverName);
  const key = [
    inputs.track.round, inputs.track.circuit, inputs.totalLaps, inputs.driverName, inputs.isWet ? "wet" : "dry",
    inputs.field.map((f) => f.id).join(","), round(me?.profile?.staticDelta ?? 0, 3), round(me?.profile?.wearMult ?? 1, 3), extra,
  ].join("|");
  return hashString(key);
}

// ─── Monte Carlo race ────────────────────────────────────────────────────────

/** Compound plan the engines build from an AI strategy label (raceSimulator.buildCompoundPlan). */
function aiCompoundPlan(label, isWet) {
  if (isWet) return ["Intermediate"];
  let plan = parseStrategyCompounds(label).map((c) => (DRY_COMPOUNDS.includes(c) ? c : null));
  plan = plan.map((c, i) => c || (i === 0 ? "Medium" : "Hard"));
  if (plan.length === 0) plan = ["Medium", "Hard"];
  if (new Set(plan).size < 2) plan.push(plan[0] === "Hard" ? "Medium" : "Hard");
  return plan;
}

/** AI pit laps: stints sized by tyre life with ±3 laps of jitter (raceSimulator.planPitLaps). */
function aiPitLaps(profile, plan, N, rng) {
  if (plan.length < 2) return [];
  const lives = plan.map((c) => tyreLife(profile, c));
  const total = lives.reduce((a, b) => a + b, 0);
  const pits = [];
  let acc = 0;
  for (let i = 0; i < plan.length - 1; i++) {
    acc += lives[i];
    pits.push(clamp(Math.round((acc / total) * N + (rng() - 0.5) * 6), 2 + i * 3, N - 3));
  }
  return pits.sort((a, b) => a - b).filter((l, i, arr) => i === 0 || l - arr[i - 1] >= 3);
}

/** Rival strategy: the round's ranked AI strategies, picked with the team's archetype weights (selectAIStrategy). */
function sampleAiOption(options, rng) {
  if (!options?.length) return { label: "M -> H", risk: 0 };
  const total = options.reduce((a, o) => a + o.weight, 0);
  let roll = rng() * total;
  for (const o of options) { roll -= o.weight; if (roll <= 0) return o; }
  return options[0];
}

/**
 * One simulated race with our car on `plan` and every rival on the strategy
 * the quick sim would give it (ranked round strategies by team archetype,
 * life-based pit laps with jitter). Pit rules mirror raceSimulator.js:
 * planned stops, forced stops past the cliff, cheap stops under a safety car
 * when one is due within the window, and the two-compound rule. Randomness for
 * the race set-up (rival strategies, launches, incidents, safety cars) and for
 * the laps comes from separate streams, so every plan sees the same race.
 */
function simulateRace(inputs, plan, seed) {
  const N = inputs.totalLaps;
  const isWet = inputs.isWet;
  const setup = mulberry32(seed >>> 0);
  const lapRng = mulberry32((seed ^ 0x5bd1e995) >>> 0);
  const { scRange, vscRange } = rollNeutralisations(N, { scFrequency: inputs.rules.scFrequency }, setup, inputs.track);

  // Grid: qualifying order if known, otherwise single-lap pace with noise (as the quick sim)
  const order = inputs.gridKnown
    ? inputs.field.slice()
    : inputs.field.map((f) => ({ f, k: f.profile.staticDelta + gaussian(setup) * 0.25 })).sort((a, b) => a.k - b.k).map((x) => x.f);
  const incidents = rollStartIncidents(order.map((f, i) => ({ name: f.id, gridPos: i })), setup);

  const cars = order.map((f, i) => {
    const ours = f.id === inputs.driverName;
    const aiPick = ours ? null : sampleAiOption(f.aiOptions, setup);
    const compounds = ours ? plan.compounds : aiCompoundPlan(aiPick.label, isWet);
    const pitLaps = ours ? plan.pitLaps.slice() : isWet ? [] : aiPitLaps(f.profile, compounds, N, setup);
    const launch = gaussian(setup) * 0.35 * Math.max(0.4, 1 + (85 - (f.profile.racecraft ?? 85)) * 0.03);
    // Rival reliability (team rating, season failure setting) and the AI's risky-strategy roll.
    // Our own car is assumed to finish: results are "if the car sees the flag".
    const risk = ours ? 0 : aiPick.risk ?? 0;
    const gamble = !ours && setup() < risk ? (setup() < 0.3 ? "DNF" : "+35s") : null;
    const perLap = ours ? 0 : (f.dnfPerLap ?? 0) * (risk >= 0.05 ? 1.2 : 1);
    let dnfLap = !ours && setup() < 1 - Math.pow(1 - perLap, N) ? 1 + Math.floor(setup() * N) : null;
    if (gamble === "DNF" && !dnfLap) dnfLap = 1 + Math.floor(setup() * N);
    return {
      dnfLap, penalty: gamble === "+35s" ? 35 + setup() * 10 : 0,
      id: f.id, profile: f.profile, compound: compounds[0], tyreAge: 0, usedCompounds: [compounds[0]], stops: 0,
      time: i * 0.25 + launch + 1.5 + (incidents.get(f.id) || 0),
      plan: compounds, planIdx: 0, pitLaps, scWindow: ours ? plan.scWindow ?? DEFAULT_SC_WINDOW : DEFAULT_SC_WINDOW, ours,
    };
  });
  const gridPos = cars.findIndex((c) => c.ours) + 1;
  cars.sort((a, b) => a.time - b.time);
  const t0 = cars[0].time;
  cars.forEach((c) => { c.time -= t0; });
  const snap = { lap: 0, totalLaps: N, difficulty: inputs.difficulty, isWet, cars, leaderTime: t0, neutral: null };

  const me = cars.find((c) => c.ours);
  const taken = [];
  const rejoinLoss = [];
  let scStop = false;

  let retired = 0;
  while (snap.lap < N) {
    const lap = snap.lap + 1;
    // Retirements at the start of the lap leave the race
    for (let k = snap.cars.length - 1; k >= 0; k--) if (snap.cars[k].dnfLap === lap) { snap.cars.splice(k, 1); retired++; }
    const sc = inRange(scRange, lap);
    const vsc = inRange(vscRange, lap);
    snap.neutral = sc ? "SC" : vsc ? "VSC" : null;
    const lapsLeft = N - lap;
    const pitting = new Set();
    for (const car of cars) {
      if (lapsLeft < 2) continue; // the quick sim only pits with 2+ laps to go
      const life = tyreLife(car.profile, car.compound);
      const next = car.pitLaps[0];
      const planned = next === lap;
      const forced = car.tyreAge > life * 1.25 && lapsLeft > 3;
      const scOpp = (sc || vsc) && lapsLeft > 5 && car.tyreAge >= 6 && (
        (next && next - lap <= car.scWindow) || (!next && !car.ours && car.tyreAge > life * 0.6 && lapsLeft > 8));
      if (planned || forced || scOpp) pitting.add(car);
    }
    const posBefore = cars.indexOf(me) + 1;
    stepLap(snap, lapRng, (car) => pitting.has(car));
    for (const car of pitting) {
      // Same order as the quick sim: this stop replaces the next planned one,
      // then the fitted compound is the planned one if it fits, else the
      // fastest that reaches the flag.
      if (car.pitLaps.length && car.pitLaps[0] <= lap + car.scWindow) car.pitLaps.shift();
      car.pitLaps = car.pitLaps.filter((l) => l > lap + 3);
      const planned = car.plan[car.planIdx];
      const fits = planned && (car.pitLaps.length > 0 || tyreLife(car.profile, planned) * 1.15 >= N - lap);
      if (!fits) {
        const next = chooseNextCompound(car.profile, N - lap, car.usedCompounds.slice(0, -1), { lap, totalLaps: N });
        car.compound = next;
        car.usedCompounds[car.usedCompounds.length - 1] = next;
      }
      if (!car.pitLaps.length && tyreLife(car.profile, car.compound) * 1.2 < N - lap) car.pitLaps = [lap + Math.round(tyreLife(car.profile, car.compound))];
      if (car === me) {
        taken.push(lap);
        rejoinLoss.push(cars.indexOf(me) + 1 - posBefore);
        if (sc || vsc) scStop = true;
      }
    }
  }
  const legal = cars.filter((c) => isWet || !needsCompoundRule(c, false)).sort((a, b) => (a.time + a.penalty) - (b.time + b.penalty));
  const pos = me && (isWet || !needsCompoundRule(me, false)) ? legal.indexOf(me) + 1 : cars.length + retired;
  return {
    pos,
    gridPos,
    time: snap.leaderTime + me.time,
    taken,
    sc: Boolean(scRange),
    vsc: Boolean(vscRange),
    scStop,
    rejoinLoss: rejoinLoss.length ? mean(rejoinLoss) : 0,
  };
}

/** Run `rollouts` seeded races for a plan; same seeds for every plan (common random numbers). */
export function evaluatePlan(inputs, plan, { rollouts = DEFAULT_CONFIG.rollouts, seed } = {}) {
  const base = seed ?? inputsSeed(inputs);
  const runs = [];
  for (let i = 0; i < rollouts; i++) runs.push(simulateRace(inputs, plan, (base + i * 104729) >>> 0));
  return summariseRuns(inputs, runs);
}

function summariseRuns(inputs, runs) {
  const pos = runs.map((r) => r.pos).sort((a, b) => a - b);
  const times = runs.map((r) => r.time);
  const m = mean(pos);
  const sd = Math.sqrt(mean(pos.map((p) => (p - m) ** 2)));
  const gridPos = inputs.gridKnown ? inputs.field.findIndex((f) => f.id === inputs.driverName) + 1 : Math.round(mean(runs.map((r) => r.gridPos)));
  const sc = runs.filter((r) => r.sc);
  const noSc = runs.filter((r) => !r.sc);
  const scDelta = sc.length >= 3 && noSc.length >= 3 ? mean(sc.map((r) => r.pos)) - mean(noSc.map((r) => r.pos)) : 0;
  return {
    rollouts: runs.length,
    meanFinish: m,
    sdFinish: sd,
    seFinish: sd / Math.sqrt(Math.max(1, runs.length)),
    p10: round(quantile(pos, 0.1), 1),
    p50: round(quantile(pos, 0.5), 1),
    p90: round(quantile(pos, 0.9), 1),
    best: pos[0],
    worst: pos[pos.length - 1],
    pPoints: runs.filter((r) => r.pos <= POINTS_POSITIONS).length / runs.length,
    pPodium: runs.filter((r) => r.pos <= 3).length / runs.length,
    pGain: runs.filter((r) => r.pos < gridPos).length / runs.length,
    pLoss3: runs.filter((r) => r.pos >= gridPos + 3).length / runs.length,
    meanTime: mean(times),
    gridPos,
    scRuns: sc.length,
    scDelta,                         // + = finishes worse when a safety car comes
    scStopShare: runs.filter((r) => r.scStop).length / runs.length,
    rejoinLoss: mean(runs.map((r) => r.rejoinLoss)),
    meanStopLaps: meanStopLaps(runs),
  };
}

function meanStopLaps(runs) {
  const n = Math.round(mean(runs.map((r) => r.taken.length)));
  if (!n) return [];
  const sel = runs.filter((r) => r.taken.length === n);
  return Array.from({ length: n }, (_, i) => Math.round(mean(sel.map((r) => r.taken[i]))));
}

// ─── Candidates ──────────────────────────────────────────────────────────────

function candidate(plan, kind, tag, meta = {}) {
  return { plan: { compounds: plan.compounds.slice(), pitLaps: plan.pitLaps.slice(), ...(plan.scWindow ? { scWindow: plan.scWindow } : {}) }, kind, tag, ...meta };
}

/** Shift stop `i` by `delta` laps (others re-optimised around it). Null if it doesn't fit. */
function shiftStop(profile, plan, N, i, delta) {
  const pitLaps = plan.pitLaps.slice();
  const { min, max } = boundsFor(pitLaps, i, N);
  const to = pitLaps[i] + delta;
  if (to < min || to > max) return null;
  pitLaps[i] = to;
  const fixed = plan.pitLaps.map((_, k) => k).filter((k) => k <= i);
  const out = optimisePitLaps(profile, plan.compounds, N, pitLaps, fixed);
  return planExecutionIssue(profile, out, N) ? null : out;
}

function generateCandidates(inputs, profile, intel) {
  const N = inputs.totalLaps;
  const isWet = inputs.isWet;
  const cands = [];
  const ranked = sequences(isWet)
    .map((compounds) => {
      const init = { compounds, pitLaps: lifeSplit(profile, compounds, N) };
      return planIsLegal(init, N, isWet) ? { compounds, t: cleanTime(profile, init, N) } : null;
    })
    .filter(Boolean)
    .sort((a, b) => a.t - b.t)
    .slice(0, isWet ? 8 : 18)
    .map(({ compounds }) => {
      const plan = optimisePitLaps(profile, compounds, N);
      return { plan, t: cleanTime(profile, plan, N) };
    })
    .filter((x) => planIsLegal(x.plan, N, isWet) && !planExecutionIssue(profile, x.plan, N))
    .sort((a, b) => a.t - b.t);
  if (!ranked.length) return cands;

  // Best plan for each stop count, then the next best few: the time-optimal pool
  const byStops = {};
  ranked.forEach((r) => { const s = r.plan.pitLaps.length; (byStops[s] ||= []).push(r); });
  Object.values(byStops).forEach((list) => list.slice(0, 3).forEach((r) => cands.push(candidate(r.plan, "optimal", `${r.plan.pitLaps.length}-stop`))));
  ranked.slice(0, 6).forEach((r) => cands.push(candidate(r.plan, "optimal", `${r.plan.pitLaps.length}-stop`)));

  if (isWet) {
    // In the wet: also a long first stint and a late single stop
    ranked.slice(0, 4).forEach((r) => {
      if (r.plan.pitLaps.length) {
        const late = shiftStop(profile, r.plan, N, 0, 5);
        if (late) cands.push(candidate(late, "conservative", "late stop"));
        const early = shiftStop(profile, r.plan, N, 0, -4);
        if (early) cands.push(candidate(early, "aggressive", "early stop"));
      }
    });
    return dedupe(cands, N, isWet, profile);
  }

  // Undercut / overcut offsets from the circuit's (shrunk) undercut success rate
  const uc = intel.calibration.undercutSuccess ?? 0.45;
  const early = clamp(Math.round(2 + 6 * uc), 3, 6);
  const late = clamp(Math.round(2 + 6 * (1 - uc)), 3, 7);

  ranked.slice(0, 8).forEach((r) => {
    const p = r.plan;
    const softish = p.compounds.filter((c) => c === "Soft").length;
    // Aggressive: stop early for the undercut; softer tyres; or an extra stop
    const e = shiftStop(profile, p, N, 0, -early);
    if (e) cands.push(candidate(e, "aggressive", "undercut", { offset: -early }));
    if (softish > 0 && p.pitLaps.length >= 2) cands.push(candidate(p, "aggressive", "softer tyres"));
    // Conservative: run long for the overcut
    const l = shiftStop(profile, p, N, 0, late);
    if (l) cands.push(candidate(l, "conservative", "overcut", { offset: late }));
  });
  // Conservative: the best plan with one stop fewer than the time-optimal one
  const bestStops = ranked[0].plan.pitLaps.length;
  (byStops[bestStops - 1] || []).slice(0, 2).forEach((r) => cands.push(candidate(r.plan, "conservative", "fewer stops")));
  (byStops[bestStops + 1] || []).slice(0, 2).forEach((r) => cands.push(candidate(r.plan, "aggressive", "extra stop")));
  // Hard-first starts are conservative by nature
  ranked.filter((r) => r.plan.compounds[0] === "Hard").slice(0, 2).forEach((r) => cands.push(candidate(r.plan, "conservative", "hard start")));

  // ── Alternatives: circuit-specific opportunities ──
  // Reverse tyre strategy: start on the hard, finish on something softer
  const reverse = ranked.find((r) => r.plan.compounds[0] === "Hard" && r.plan.compounds[r.plan.compounds.length - 1] !== "Hard");
  if (reverse) cands.push(candidate(reverse.plan, "alternative", "reverse"));
  // Long opening stint: first stop as late as the opening set allows
  ranked.slice(0, 5).forEach((r) => {
    const p = r.plan;
    if (!p.pitLaps.length) return;
    const life = tyreLife(profile, p.compounds[0]);
    const target = Math.min(Math.round(life * 1.1), Math.floor(life * 1.25) + 1, boundsFor(p.pitLaps, 0, N).max);
    if (target - p.pitLaps[0] >= 5) {
      const s = shiftStop(profile, p, N, 0, target - p.pitLaps[0]);
      if (s) cands.push(candidate(s, "alternative", "long first stint"));
    }
  });
  // Short opening stint on softs with an early undercut
  const softStart = ranked.find((r) => r.plan.compounds[0] === "Soft" && r.plan.pitLaps.length >= 1);
  if (softStart) {
    const target = Math.max(MIN_STINT, Math.round(tyreLife(profile, "Soft") * 0.55));
    const s = shiftStop(profile, softStart.plan, N, 0, target - softStart.plan.pitLaps[0]);
    if (s) cands.push(candidate(s, "alternative", "short first stint"));
  }
  // Safety-car dependent: one stop, planned late, taken early if a safety car comes
  const oneStop = (byStops[1] || [])[0];
  if (oneStop) {
    const scOdds = neutralisationOdds({ scFrequency: inputs.rules.scFrequency }, inputs.track);
    const late2 = shiftStop(profile, oneStop.plan, N, 0, Math.min(8, boundsFor(oneStop.plan.pitLaps, 0, N).max - oneStop.plan.pitLaps[0]));
    if (late2 && scOdds.sc + scOdds.vsc > 0.2) cands.push(candidate({ ...late2, scWindow: 18 }, "alternative", "safety-car play", { scOdds }));
  }
  // Historical template: the sequence teams used most here, at their median stop laps
  const ev = intel.evidence;
  const common = ev?.sequences?.find((s) => /^[SMH](-[SMH]){1,3}$/.test(s.sequence));
  if (common) {
    const compounds = common.sequence.split("-").map((k) => ({ S: "Soft", M: "Medium", H: "Hard" })[k]);
    const win = ev.stopWindows?.[String(compounds.length - 1)];
    const init = win?.median?.length === compounds.length - 1 ? win.median.map((f) => Math.round(f * N)) : null;
    const plan = init ? { compounds, pitLaps: init } : optimisePitLaps(profile, compounds, N);
    if (planIsLegal(plan, N, false)) cands.push(candidate(plan, "alternative", "historical template", { history: common }));
  }
  return dedupe(cands, N, false, profile);
}

function dedupe(cands, N, isWet, profile) {
  const seen = new Map();
  cands.forEach((c) => {
    if (!planIsLegal(c.plan, N, isWet) || planExecutionIssue(profile, c.plan, N)) return;
    const k = planKey(c.plan);
    if (!seen.has(k)) seen.set(k, { ...c, kinds: [c.kind], tags: [c.tag] });
    else { const s = seen.get(k); if (!s.kinds.includes(c.kind)) s.kinds.push(c.kind); if (!s.tags.includes(c.tag)) s.tags.push(c.tag); }
  });
  return [...seen.values()];
}

/** Plans are "different" if the tyres or stop count differ, or a stop moves by 4+ laps. */
export function distinctPlans(a, b) {
  if (a.compounds.join() !== b.compounds.join()) return true;
  if (a.pitLaps.length !== b.pitLaps.length) return true;
  if ((a.scWindow ?? DEFAULT_SC_WINDOW) !== (b.scWindow ?? DEFAULT_SC_WINDOW)) return true;
  return a.pitLaps.some((l, i) => Math.abs(l - b.pitLaps[i]) >= 4);
}

// ─── ML predictions (race-intelligence models) ───────────────────────────────

function mlContext(inputs, profile, intel) {
  const trackTemp = intel.evidence?.weather?.trackTemp ?? 35;
  const status = getRaceIntelStatus();
  const deg = {};
  (inputs.isWet ? [] : DRY_COMPOUNDS).forEach((c) => {
    const p = predictDegradation(c, 10, { trackTemp, wearMult: profile.wearMult, trackWear: profile.trackWear * (profile.compoundWear?.[c] ?? 1) });
    if (p) deg[c] = p;
  });
  const oi = intel.evidence?.overtakeIndex ?? intel.global?.overtakeIndex ?? null;
  const undercut = undercutOdds({ gap: 1.5, tyre_age_delta: 0, ahead_life_frac: 0.8, life_frac: 0.75, overtake_index: oi, laps_left_frac: 0.6 });
  return { available: status.available, source: status.source, trainedAt: status.trainedAt, trackTemp, deg, undercut, overtakeIndex: oi };
}

/** Pit-timing model: chance a team would box on each planned stop lap, vs the model's base rate. */
function pitTimingPlausibility(profile, plan, N) {
  if (!plan.pitLaps.length) return null;
  const bounds = [0, ...plan.pitLaps];
  const calls = plan.pitLaps.map((l, i) => {
    const age = l - bounds[i];
    const c = plan.compounds[i];
    const ref = tyreLife(profile, c) * 0.9;
    const lapsLeft = N - l;
    const needs = !plan.compounds.slice(0, i + 1).some((x) => x !== plan.compounds[0]) ? 1 : 0;
    return pitCall({
      life_frac: age / ref, over_life: Math.max(0, age / ref - 1), laps_left_frac: lapsLeft / N, position_norm: 0.5,
      gap_ahead_c: 3, gap_behind_c: 3, sc: 0, vsc: 0, needs_compound: needs,
      can_reach_end: lapsLeft <= ref - age ? 1 : 0, rain: 0, wrong_tyre: 0, soft: c === "Soft" ? 1 : 0, medium: c === "Medium" ? 1 : 0, ahead_pitted: 0,
    });
  }).filter(Boolean);
  if (!calls.length) return null;
  return { p: mean(calls.map((c) => c.p)), threshold: calls[0].threshold, perStop: calls.map((c) => c.p) };
}

// ─── Scoring and roles ───────────────────────────────────────────────────────

/** Risk 0–100 from the simulated spread, cliff exposure, stop count and rejoin traffic. */
function riskScore(c, field) {
  const spread = clamp((c.mc.p90 - c.mc.p10) / Math.max(4, field * 0.35), 0, 1);
  const cliff = clamp(Math.max(0, ...c.proj.stints.map((s) => s.pastCliff)) / 4, 0, 1);
  const wear = clamp((c.proj.peakWear - 85) / 20, 0, 1);
  const stops = clamp((c.plan.pitLaps.length - 1) / 2, 0, 1);
  const rejoin = clamp((c.mc.rejoinLoss - 1) / 4, 0, 1);
  const sc = c.plan.scWindow && c.plan.scWindow > DEFAULT_SC_WINDOW ? 1 : 0;
  return Math.round(100 * clamp(0.35 * spread + 0.25 * Math.max(cliff, wear) + 0.1 * stops + 0.1 * rejoin + 0.15 * clamp(c.mc.pLoss3 * 3, 0, 1) + 0.12 * sc, 0, 1));
}
const riskLevel = (r) => (r >= 55 ? "High" : r >= 30 ? "Medium" : "Low");

/** Score used to rank strategies: expected finish, with a small penalty for spread (a bad result costs more than a good one gains). */
const score = (mc) => mc.meanFinish + 0.15 * mc.sdFinish;

function pickRoles(evaluated, count) {
  const chosen = [];
  const free = (c) => chosen.every((x) => distinctPlans(x.plan, c.plan));
  // A plan whose stop count or opening tyre nobody else uses is worth showing:
  // it earns up to half a place of credit when choosing between options.
  const novelty = (c) => (chosen.some((x) => x.plan.pitLaps.length === c.plan.pitLaps.length) ? 0 : 0.35)
    + (chosen.some((x) => x.plan.compounds[0] === c.plan.compounds[0]) ? 0 : 0.15);
  const best = (pool, diverse = false) => pool.filter(free)
    .map((c) => ({ c, s: score(c.mc) - (diverse ? novelty(c) : 0) }))
    .sort((a, b) => a.s - b.s)[0]?.c;
  const take = (c, type) => { if (c) chosen.push({ ...c, type }); };

  // Balanced: best time-optimal plan by simulated finish
  take(best(evaluated.filter((c) => c.kinds.includes("optimal"))) || best(evaluated), "balanced");
  const bal = chosen[0];
  if (!bal) return chosen;
  const firstStop = (c) => c.plan.pitLaps[0] ?? Infinity;
  const softness = (c) => c.plan.compounds.reduce((s, x) => s + (x === "Soft" || x === "Intermediate" ? 2 : x === "Medium" ? 1 : 0), 0) / c.plan.compounds.length;
  const startSoftness = (c) => softness({ plan: { compounds: [c.plan.compounds[0]] } });
  // Aggressive: track position first. Earlier first stop, more stops or softer tyres, never harder.
  take(best(evaluated.filter((c) => c.kinds.includes("aggressive") && softness(c) >= softness(bal) - 0.05 && (
    firstStop(c) <= firstStop(bal) - 2 || c.plan.pitLaps.length > bal.plan.pitLaps.length || softness(c) > softness(bal) + 0.2)), true), "aggressive");
  // Conservative: tyre life first. Later first stop or fewer stops, never softer, never a softer opening set.
  take(best(evaluated.filter((c) => c.kinds.includes("conservative") && softness(c) <= softness(bal) + 0.05 && startSoftness(c) <= startSoftness(bal) && (
    firstStop(c) >= firstStop(bal) + 2 || c.plan.pitLaps.length < bal.plan.pitLaps.length || softness(c) < softness(bal) - 0.2)), true), "conservative");
  // Alternative: the best circuit-specific opportunity, preferring something structurally different
  take(best(evaluated.filter((c) => c.kinds.includes("alternative")), true), "alternative");
  // Fill missing roles / extra slots with the best remaining distinct plans
  while (chosen.length < count) {
    const next = best(evaluated, true);
    if (!next) break;
    take(next, chosen.length < 4 ? ["aggressive", "conservative", "alternative"].find((t) => !chosen.some((x) => x.type === t)) || "extra" : "extra");
  }
  return chosen.slice(0, count);
}

function strategyName(c) {
  const stops = c.plan.pitLaps.length;
  const stopWord = stops === 0 ? "No-stop" : stops === 1 ? "One-stop" : stops === 2 ? "Two-stop" : "Three-stop";
  // Only flavours that fit the role: an aggressive plan is never named "overcut"
  const allowed = {
    aggressive: ["undercut", "short first stint"], conservative: ["overcut", "long first stint"],
    alternative: ["reverse", "long first stint", "short first stint", "safety-car play", "historical template"],
    balanced: ["historical template"], extra: ["reverse", "long first stint", "short first stint", "safety-car play", "historical template"],
  }[c.type] || [];
  const tag = c.tags.find((t) => allowed.includes(t));
  const flavour = {
    reverse: "reverse tyres", "long first stint": "long first stint", "short first stint": "short opener",
    "safety-car play": "safety-car play", "historical template": "historical template", undercut: "undercut", overcut: "overcut",
  }[tag];
  return `${STRATEGY_TYPES[c.type].label} ${stopWord.toLowerCase()}${flavour ? ` · ${flavour}` : ""}`;
}

// ─── Explanations ────────────────────────────────────────────────────────────

const fmtS = (s) => `${s >= 0 ? "+" : "−"}${Math.abs(s).toFixed(1)}s`;
const pct = (p) => `${Math.round(p * 100)}%`;
const lname = (c) => String(c).toLowerCase();

function explain(c, ctx) {
  const { intel, ml, balanced, profile, inputs } = ctx;
  const ev = intel.evidence;
  const out = [];
  const add = (source, text, weight = 1) => out.push({ source, text, weight });
  const stops = c.plan.pitLaps.length;

  // Historical evidence about this stop count / sequence at this circuit
  if (ev && !inputs.isWet) {
    const sc = ev.stopCounts?.find((s) => s.stops === stops);
    const total = (ev.stopCounts || []).reduce((s, x) => s + x.n, 0);
    if (sc && total) {
      add("historical", `${pct(sc.n / total)} of finishers at ${evidenceLabel(intel)} made ${stops} stop${stops === 1 ? "" : "s"} (avg finish P${sc.meanFinish.toFixed(1)}).`, 0.9 + sc.share);
    } else if (total) {
      add("historical", `Nobody finished on a ${stops}-stop at ${evidenceLabel(intel)}: this is off the beaten track.`, 1.2);
    }
    const seq = ev.sequences?.find((s) => s.sequence === c.plan.compounds.map((x) => KEY[x]).join("-"));
    if (seq) add("historical", `${sequenceLabel(c.plan.compounds)} was run by ${seq.n} finishers here (avg P${seq.meanFinish.toFixed(1)}, ${seq.top5} top-five).`, 1.1);
    const level = intel.calibration.wearLevel;
    if (level >= 1.12) add("historical", `High-degradation circuit: tyres here wear ~${Math.round((level - 1) * 100)}% faster than the average track (stint lengths and lap-time fall-off, shrunk for sample size).`, stops >= 2 ? 1.4 : 0.8);
    else if (level <= 0.9) add("historical", `Low-degradation circuit: tyres here last ~${Math.round((1 / level - 1) * 100)}% longer than the average track, which favours fewer stops.`, stops <= 1 ? 1.4 : 0.8);
  }
  // Compound-specific evidence for the opening tyre
  const first = c.plan.compounds[0];
  const fc = ev?.compounds?.[first];
  if (fc?.stintP85 && intel.global?.stintP85?.[first] && !inputs.isWet) {
    add("historical", `Opening ${lname(first)} stints ran up to ${Math.round(fc.stintP85)} laps here (85th pct) vs ${Math.round(intel.global.stintP85[first])} at the average circuit.`, 0.7);
  }

  // ML predictions
  const d = ml.deg[first];
  if (d) add("model", `Degradation model: the ${lname(first)} loses ~${d.loss.toFixed(1)}s after 10 laps at this circuit's ${Math.round(ml.trackTemp)}°C track temperature, for this driver and car.`, 0.8);
  if (c.type === "aggressive" && ml.undercut) {
    add("model", `Undercut model: an early stop clears a car 1.5s ahead ${pct(ml.undercut.p)} of the time here${intel.calibration.undercutSuccess != null ? ` (historical rate ${pct(intel.calibration.undercutSuccess)})` : ""}.`, 1.5);
  }
  if (c.timing) {
    const ratio = c.timing.p / Math.max(0.01, 0.034);
    if (ratio >= 3) add("model", `Pit-timing model rates these stop laps as conventional (${pct(c.timing.p)} chance a team boxes there, ${ratio.toFixed(0)}× the lap average).`, 0.6);
    else if (ratio < 1.5) add("model", `Pit-timing model: teams rarely stop this early or late in a stint (${pct(c.timing.p)} per lap). It is an unusual call.`, 1.0);
  }

  // Simulation
  const sim = c.mc;
  add("simulation", `${sim.rollouts} simulated races from P${sim.gridPos}: average P${sim.meanFinish.toFixed(1)} (P${Math.round(sim.p10)}–P${Math.round(sim.p90)}), ${pct(sim.pPoints)} in the points.`, 1.3);
  if (balanced && c !== balanced) {
    const dt = c.proj.total - balanced.proj.total;
    const dPit = c.proj.pitLoss - balanced.proj.pitLoss;
    const dWear = c.proj.wearLoss - balanced.proj.wearLoss;
    const dPos = sim.meanFinish - balanced.mc.meanFinish;
    let text = `Clean-air race time ${fmtS(dt)} vs Balanced`;
    if (Math.abs(dPit) > 1) text += `: ${fmtS(dPit)} in the pit lane, ${fmtS(dWear)} from tyre wear`;
    text += `. ${Math.abs(dPos) < 0.15 ? "Same finish on average" : dPos < 0 ? `Finishes ${Math.abs(dPos).toFixed(1)} places better on average` : `Finishes ${dPos.toFixed(1)} places worse on average`}.`;
    add("simulation", text, 1.5);
  } else {
    const fastest = ctx.chosen.every((o) => o.proj.total >= c.proj.total - 0.05);
    add("simulation", `${fastest ? "Fastest plan shown for this car in clean air" : "Best simulated finish of the time-optimised plans"}: ${stops} stop${stops === 1 ? "" : "s"} cost ${c.proj.pitLoss.toFixed(1)}s in the pit lane (${pitLossOf(profile).toFixed(1)}s each here), tyre wear ${c.proj.wearLoss.toFixed(1)}s.`, 1.4);
  }
  if (Math.abs(sim.scDelta) >= 0.6 && sim.scRuns >= 3) {
    add("simulation", sim.scDelta < 0
      ? `Gains ${Math.abs(sim.scDelta).toFixed(1)} places on average when a safety car comes (cheap stop in ${pct(sim.scStopShare)} of races).`
      : `Loses ${sim.scDelta.toFixed(1)} places on average when a safety car comes: rivals get a cheap stop.`, c.tags.includes("safety-car play") ? 2 : 1.1);
  }
  if (c.tags.includes("reverse")) add("simulation", `Starting on the hard keeps the car out while others stop, with fresher, softer tyres for the run to the flag.`, 1.2);
  if (c.tags.includes("long first stint")) add("simulation", `Opening stint of ${c.plan.pitLaps[0]} laps: track position early and flexibility if a safety car comes.`, 1.2);
  if (c.tags.includes("safety-car play")) add("simulation", `Pit window held open ${c.plan.scWindow} laps before the planned stop: a safety car or VSC in that window brings the stop forward at ~half the cost.`, 1.6);
  if (c.tags.includes("historical template") && c.history) add("historical", `Copies what teams did most here: ${c.history.sequence.replace(/-/g, "–")} at the median stop laps of 2023–24.`, 1.8);
  if (profile.wearMult <= 0.92 && stops <= 1) add("simulation", `This driver and chassis are easy on tyres (wear ×${profile.wearMult.toFixed(2)}), which stretches the stints.`, 1.1);
  if (profile.wearMult >= 1.08 && stops >= 2) add("simulation", `This driver and chassis are hard on tyres (wear ×${profile.wearMult.toFixed(2)}): the extra stop protects lap time.`, 1.1);

  return out.sort((a, b) => b.weight - a.weight).slice(0, 5).map(({ source, text }) => ({ source, text }));
}

function confidenceOf(c, intel, ml) {
  // data: history at this circuit; precision: Monte Carlo error; plausibility: pit-timing model
  const data = intel.historical ? clamp(intel.races / 3, 0.3, 1) * (0.6 + 0.4 * intel.calibration.pitLossWeight) : 0.25;
  const precision = clamp(1 - c.mc.seFinish / 1.2, 0, 1);
  const plaus = c.timing ? clamp(c.timing.p / 0.15, 0.2, 1) : 0.6;
  const value = clamp(0.4 * data + 0.4 * precision + 0.2 * (ml.available ? plaus : 0.5), 0, 1);
  const label = value >= 0.66 ? "High" : value >= 0.42 ? "Medium" : "Low";
  return { value: Math.round(value * 100) / 100, label, parts: { data: round(data, 2), precision: round(precision, 2), plausibility: round(plaus, 2) } };
}

/** 0–100 indicators, relative to the set of strategies shown (100 = best of them). */
function indicators(list, field) {
  const times = list.map((c) => c.proj.total);
  const tMin = Math.min(...times);
  const tMax = Math.max(...times);
  const pits = list.map((c) => c.proj.pitLoss);
  const pMax = Math.max(...pits, 1);
  // Tyre preservation: time lost to wear relative to the set, less laps run past the cliff
  const wears = list.map((c) => c.proj.wearLoss);
  const wMin = Math.min(...wears);
  const wMax = Math.max(...wears);
  return list.map((c) => ({
    pace: Math.round(100 - (tMax - tMin < 0.5 ? 0 : ((c.proj.total - tMin) / (tMax - tMin)) * 60)),
    tyres: Math.round(clamp(100 - (wMax - wMin < 1 ? 0 : ((c.proj.wearLoss - wMin) / (wMax - wMin)) * 60) - c.proj.stints.reduce((a, st) => a + st.pastCliff, 0) * 4, 0, 100)),
    pitEfficiency: Math.round(clamp(100 - (c.proj.pitLoss / pMax) * 70 + (c.plan.pitLaps.length === 0 ? 30 : 0), 0, 100)),
    risk: c.risk,
    scSensitivity: Math.round(clamp(Math.abs(c.mc.scDelta) / Math.max(1, field * 0.15), 0, 1) * 100),
  }));
}

// ─── Main entry ──────────────────────────────────────────────────────────────

/**
 * Generate strategies for one driver.
 * @param inputs  from makeInputs
 * @param config  { count (2–6, default 4), rollouts (default 48), seed }
 */
export function generateStrategies(inputs, config = {}) {
  const cfg = { ...DEFAULT_CONFIG, ...config };
  const count = clamp(Math.round(cfg.count || 4), 2, 6);
  const me = inputs.field.find((f) => f.id === inputs.driverName);
  if (!me) throw new Error(`Driver ${inputs.driverName} is not in the field`);
  const profile = me.profile;
  if (Boolean(profile.isWet) !== inputs.isWet) throw new Error("Pace profiles must be built for the same conditions as the plan (isWet)");
  const N = inputs.totalLaps;
  const intel = getCircuitIntel(inputs.track);
  const ml = mlContext(inputs, profile, intel);
  const seed = cfg.seed ?? inputsSeed(inputs);

  const t0 = Date.now();
  const cands = generateCandidates(inputs, profile, intel);

  // Pre-screen on clean-air time so the Monte Carlo budget goes to plausible plans:
  // keep every role's best few, then the fastest overall.
  const withProj = cands.map((c) => ({ ...c, proj: projectPlan(profile, c.plan, N) }));
  const keep = new Map();
  ["optimal", "aggressive", "conservative", "alternative"].forEach((k) => {
    withProj.filter((c) => c.kinds.includes(k)).sort((a, b) => a.proj.total - b.proj.total).slice(0, k === "alternative" ? 6 : 4)
      .forEach((c) => keep.set(planKey(c.plan), c));
  });
  withProj.sort((a, b) => a.proj.total - b.proj.total).slice(0, 4).forEach((c) => keep.set(planKey(c.plan), c));
  const pool = [...keep.values()];

  const evaluated = pool.map((c) => ({
    ...c,
    mc: evaluatePlan(inputs, c.plan, { rollouts: cfg.rollouts, seed }),
    timing: inputs.isWet ? null : pitTimingPlausibility(profile, c.plan, N),
  }));

  const chosen = pickRoles(evaluated, count);
  const balanced = chosen.find((c) => c.type === "balanced") || chosen[0];
  const ind = indicators(chosen.map((c) => ({ ...c, risk: riskScore(c, inputs.field.length) })), inputs.field.length);
  const bestScore = Math.min(...chosen.map((c) => score(c.mc)));

  const strategies = chosen.map((c, i) => {
    const risk = riskScore(c, inputs.field.length);
    const s = {
      id: `${c.type}-${planKey(c.plan)}`,
      letter: String.fromCharCode(65 + i),
      type: c.type,
      typeLabel: STRATEGY_TYPES[c.type].label,
      tags: c.tags,
      plan: c.plan,
      label: encodeLabel(c.plan),
      sequence: sequenceLabel(c.plan.compounds),
      stops: c.plan.pitLaps.length,
      windows: pitWindows(profile, c.plan, N),
      stints: c.proj.stints.map((st) => ({
        compound: st.compound, start: st.start, end: st.end, laps: st.laps, life: st.life,
        endWear: Math.round(st.endWear), wearLoss: round(st.wearLoss, 1), degPerLap: round(st.degPerLap, 3), pastCliff: round(st.pastCliff, 1),
      })),
      raceTime: c.proj.total,
      pitLoss: c.proj.pitLoss,
      wearLoss: c.proj.wearLoss,
      peakWear: c.proj.peakWear,
      sim: c.mc,
      risk,
      riskLevel: riskLevel(risk),
      indicators: ind[i],
      timing: c.timing,
      recommended: score(c.mc) === bestScore,
    };
    s.name = strategyName(c);
    s.confidence = confidenceOf(c, intel, ml);
    s.explanations = explain(c, { intel, ml, balanced, profile, inputs, chosen });
    return s;
  });
  // Present in the conventional order A–D
  const order = ["aggressive", "balanced", "conservative", "alternative", "extra"];
  strategies.sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type) || score(a.sim) - score(b.sim));
  strategies.forEach((s, i) => { s.letter = String.fromCharCode(65 + i); });

  // Known grid: the slot. Otherwise the average qualifying slot across the simulated races.
  const gridPos = inputs.gridKnown ? inputs.field.findIndex((f) => f.id === inputs.driverName) + 1 : strategies[0]?.sim.gridPos ?? null;
  return {
    driverName: inputs.driverName,
    teamName: inputs.teamName,
    conditions: inputs.isWet ? "wet" : "dry",
    totalLaps: N,
    gridPos,
    gridKnown: inputs.gridKnown,
    seed,
    rollouts: cfg.rollouts,
    candidatesConsidered: cands.length,
    candidatesSimulated: evaluated.length,
    computeMs: Date.now() - t0,
    strategies,
    circuit: circuitSummary(intel, profile, inputs),
    ml,
    baseline: historicalBaseline(inputs, gridPos),
    profile: { wearMult: profile.wearMult, pitLoss: pitLossOf(profile), tyreSkill: profile.tyreSkill, racecraft: profile.racecraft, consistency: profile.consistency, staticDelta: profile.staticDelta },
  };
}

/** Evaluate a player-edited plan on the same races as the generated strategies (what-if). */
export function evaluateWhatIf(inputs, plan, { rollouts = DEFAULT_CONFIG.rollouts, seed = null, reference = null } = {}) {
  const me = inputs.field.find((f) => f.id === inputs.driverName);
  const profile = me.profile;
  const N = inputs.totalLaps;
  if (!planIsLegal(plan, N, inputs.isWet)) return { legal: false };
  const executionIssue = planExecutionIssue(profile, plan, N);
  const proj = projectPlan(profile, plan, N);
  const mc = evaluatePlan(inputs, plan, { rollouts, seed: seed ?? inputsSeed(inputs) });
  const c = { plan, proj, mc, kinds: [], tags: [] };
  const risk = riskScore(c, inputs.field.length);
  const out = {
    legal: true, plan, label: encodeLabel(plan), sequence: sequenceLabel(plan.compounds), stops: plan.pitLaps.length,
    raceTime: proj.total, pitLoss: proj.pitLoss, wearLoss: proj.wearLoss, peakWear: proj.peakWear,
    stints: proj.stints.map((st) => ({ compound: st.compound, start: st.start, end: st.end, laps: st.laps, life: st.life, endWear: Math.round(st.endWear), wearLoss: round(st.wearLoss, 1), degPerLap: round(st.degPerLap, 3), pastCliff: round(st.pastCliff, 1) })),
    windows: pitWindows(profile, plan, N), sim: mc, risk, riskLevel: riskLevel(risk), executionIssue,
  };
  if (reference) {
    out.vs = {
      name: reference.name,
      raceTime: out.raceTime - reference.raceTime,
      pitLoss: out.pitLoss - reference.pitLoss,
      wearLoss: out.wearLoss - reference.wearLoss,
      finish: mc.meanFinish - reference.sim.meanFinish,
      pPoints: mc.pPoints - reference.sim.pPoints,
      risk: risk - reference.risk,
    };
  }
  return out;
}

function circuitSummary(intel, profile, inputs) {
  const ev = intel.evidence;
  const odds = neutralisationOdds({ scFrequency: inputs.rules.scFrequency }, inputs.track);
  return {
    event: intel.event,
    historical: intel.historical,
    label: evidenceLabel(intel),
    races: intel.races,
    years: intel.years,
    calibration: intel.calibration,
    pitLoss: pitLossOf(profile),
    tyreLife: Object.fromEntries((inputs.isWet ? WET_COMPOUNDS : DRY_COMPOUNDS).map((c) => [c, round(tyreLife(profile, c), 1)])),
    degPerLap: Object.fromEntries((inputs.isWet ? WET_COMPOUNDS : DRY_COMPOUNDS).map((c) => [c, round((COMPOUNDS[c].deg) * profile.trackWear * profile.wearMult * (profile.compoundWear?.[c] ?? 1), 3)])),
    scOdds: odds,
    rainProbability: inputs.rainProbability,
    evidence: ev ? {
      pitLoss: ev.pitLoss, neutralisation: ev.neutralisation, weather: ev.weather, undercut: ev.undercut,
      stopCounts: ev.stopCounts, sequences: ev.sequences?.slice(0, 4), winners: ev.winners, compounds: ev.compounds,
      freshPaceVsMedium: ev.freshPaceVsMedium, overtakeIndex: ev.overtakeIndex, redFlagRaces: ev.redFlagRaces, wetRaces: ev.wetRaces,
    } : null,
    global: intel.global,
  };
}

/** What real Grand Prix results say a car of this rank does from this grid slot (results model, 1990–2022). */
function historicalBaseline(inputs, gridPos) {
  const teams = [];
  inputs.field.forEach((f) => { if (!teams.some((t) => t.team === f.team)) teams.push({ team: f.team, car: f.profile.carDelta }); });
  teams.sort((a, b) => a.car - b.car);
  const rank = teams.findIndex((t) => t.team === inputs.teamName);
  if (rank < 0) return null;
  const carRank = teams.length > 1 ? rank / (teams.length - 1) : 0;
  const r = expectedResults(carRank, inputs.field.length, inputs.gridKnown ? gridPos : null);
  return { carRank: rank + 1, teams: teams.length, finish: r.fromGrid ?? r.finish, sd: r.sdFromGrid ?? r.sdFinish, learned: r.learned, fromGrid: r.fromGrid != null };
}

/** The label the race engines read: compounds, then the pit laps (and SC window if not default). */
export function encodeLabel(plan) {
  const head = plan.compounds.map((c) => KEY[c] || "M").join(" -> ");
  const sc = plan.scWindow && plan.scWindow !== DEFAULT_SC_WINDOW ? `; SC window ${plan.scWindow}` : "";
  return plan.pitLaps.length ? `${head} (Custom: pit ${plan.pitLaps.map((l) => `L${l}`).join(", ")}${sc})` : `${head} (Custom${sc})`;
}
