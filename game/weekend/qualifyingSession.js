/**
 * qualifyingSession.js
 * ────────────────────
 * Knockout qualifying (Q1/Q2/Q3 and SQ1/SQ2/SQ3) run by run.
 *
 * A flying lap uses the same model as game/qualifying.js: the car's
 * race-pace profile on low fuel and a fresh set (game/paceModel.js), plus the
 * driver's one-lap skill and engine qualifying boost, plus lap noise from
 * consistency. On top of that each run has a real place in the session:
 *  - track evolution: grip builds through the whole session, so later laps are quicker
 *  - traffic: cars on out/in laps during your flying lap can cost time
 *  - tyre sets: a used set is slower; Sprint Qualifying mandates mediums then softs
 *  - track limits: a lap can be deleted
 *
 * planStage() rolls every AI team's run plan first, so the strategy advice
 * the player sees (release time, traffic) comes from the stage that will
 * actually run. runStage() then runs it with the player's choices.
 */

import { buildPaceProfile, expectedLapTime, gaussian, clamp, DRIVER_SECONDS_PER_POINT } from "../paceModel.js";
import { makeRng } from "../raceEvents.js";
import { DRIVER_QUALI_COEFF } from "../../utils/raceBalance.js";
import { REGULATIONS, knockoutPlan, sessionGrip } from "./regulations.js";
import { gripAt, gripPenalty } from "./conditions.js";
import { makeSectorModel } from "./sectorModel.js";

const QUALI_SIGMA_BASE = 0.12;
const QUALI_SIGMA_PER_POINT = 0.006;
const USED_SET_PENALTY = 0.32;
const STAGE_BREAK_MIN = 7;
/** Runs a team can plan per car per stage (an extra run only if time permits). */
const MAX_PLANNED_RUNS = 3;
/** Hard cap on runs per car per stage, retries included: no unlimited retries. */
const MAX_RUNS_PER_STAGE = 4;
/** Extra runs (retries after a failed lap, or one more run asked for) per car per stage. */
const MAX_RETRIES = 2;
/** A rushed turnaround after a failed lap: new tyres, no setup work (share of the normal turnaround). */
const QUICK_TURNAROUND = 0.6;
/** Minutes before the flag a car must plan to start its flying lap (the out lap can run long). */
const FLAG_MARGIN = 0.15;
const MECHANICAL_CHANCE = 0.006;
/** Share of driver mistakes that end in a spin and an aborted lap. */
const SPIN_SHARE = 0.3;
/** Traffic loss (s) that ruins a lap. */
const HEAVY_TRAFFIC = 0.35;
/** A lap this far (s) off a clean lap is not representative. */
const SLOW_LAP_MARGIN = 0.75;
/** Earliest release (minutes): the pit-exit light goes green. */
const PIT_OPEN = 0.2;

function qualiBoost(team) {
  const e = team?.engineProfile?.effects || {};
  return (e.qualifyingBoost || 0) + (e.qualiBoost || 0);
}

/** One-lap skill relative to race pace, plus engine qualifying boost (seconds, negative = faster). */
export function oneLapDelta(profile, driver, team) {
  const skill = -((driver?.quali ?? driver?.pace ?? 85) + (profile.formBoost || 0) - profile.raceSkill) * DRIVER_SECONDS_PER_POINT;
  return skill - qualiBoost(team) * DRIVER_QUALI_COEFF;
}

export function qualiConfig(sessionId) {
  return sessionId === "SQ" ? REGULATIONS.qualifying.sprint : REGULATIONS.qualifying.grandPrix;
}

/** Minutes from the start of the session to the start of a stage. */
function stageOffset(cfg, stageIndex) {
  let t = 0;
  for (let i = 0; i < stageIndex; i++) t += cfg.stages[i].minutes + STAGE_BREAK_MIN;
  return t;
}
function sessionLength(cfg) {
  return stageOffset(cfg, cfg.stages.length - 1) + cfg.stages[cfg.stages.length - 1].minutes;
}

/** Compound a car must / should use in a stage. */
export function stageCompound(stage, isWet, preferred = null) {
  if (isWet) return "Intermediate";
  if (preferred && stage.compounds.includes(preferred)) return preferred;
  return stage.compounds.includes("Soft") ? "Soft" : stage.compounds[0];
}

/** Starting tyre allocation for the session (per driver). */
export function initialTyreSets(sessionId) {
  const cfg = qualiConfig(sessionId);
  return { Soft: cfg.softSets, Medium: cfg.mediumSets, Intermediate: 4 };
}

/** Run length in minutes for a car: out lap + flying lap + in lap. */
function runMinutes(baseLap) {
  const q = REGULATIONS.qualifying;
  return (baseLap * (q.outLapFactor + 1 + q.inLapFactor)) / 60;
}

/** Release windows as a share of the stage. */
const RELEASE = { early: [0.04, 0.16], mid: [0.38, 0.52], late: [0.7, 0.8] };

function releaseMinute(window, stageMin, baseLap, rng) {
  const [a, b] = RELEASE[window] || RELEASE.late;
  const out = (baseLap * REGULATIONS.qualifying.outLapFactor) / 60;
  // The flying lap must start before the chequered flag
  const latest = stageMin - out - 0.25;
  return Math.min(latest, stageMin * (a + rng() * (b - a)));
}

/**
 * Fit a car's planned runs into the stage, one at a time (each after the
 * previous run's in lap and garage turnaround). First the last run keeps its
 * release and earlier ones are pulled forward; if that drops a run, the runs
 * are instead pushed back from the first. Whichever keeps more runs wins; a
 * run that fits neither way is dropped (long wet laps leave room for fewer).
 */
function sequenceReleases(releases, stageMin, baseLap) {
  const gap = runMinutes(baseLap) + REGULATIONS.qualifying.garageTurnaroundMin;
  const latest = latestRelease(stageMin, baseLap);
  const sorted = [...releases].sort((a, b) => a - b).map((r) => Math.min(r, latest));
  const back = [sorted[sorted.length - 1]];
  for (let i = sorted.length - 2; i >= 0; i--) {
    const t = Math.min(sorted[i], back[0] - gap);
    if (t < 0) break;
    back.unshift(t);
  }
  if (back.length === sorted.length) return back;
  // Pushing back: the first run leaves early enough for the rest to fit (never before the pit lane opens)
  const fwd = [];
  const first = Math.min(sorted[0], Math.max(PIT_OPEN, latest - (sorted.length - 1) * gap));
  for (const r of sorted) {
    const t = fwd.length ? Math.max(r, fwd[fwd.length - 1] + gap) : first;
    if (t > latest) break;
    fwd.push(t);
  }
  return fwd.length > back.length ? fwd : back;
}

/** Latest release that still starts the flying lap before the chequered flag. */
function latestRelease(stageMin, baseLap) {
  return stageMin - (baseLap * REGULATIONS.qualifying.outLapFactor) / 60 - 0.25;
}

/** Most flying runs that fit in a stage for a lap time (1..MAX_PLANNED_RUNS). */
export function runsThatFit(stageMin, baseLap) {
  const gap = runMinutes(baseLap) + REGULATIONS.qualifying.garageTurnaroundMin;
  const latest = latestRelease(stageMin, baseLap);
  return clamp(1 + Math.floor(Math.max(0, latest) / gap), 1, MAX_PLANNED_RUNS);
}

/* ─── Tyre sets ───────────────────────────────────────────────────────── */

/** A driver's sets with the used-set counts filled in (old saves have new sets only). */
export function normTyreSets(sets, sessionId) {
  const base = initialTyreSets(sessionId);
  const out = { ...base, ...(sets || {}) };
  out.used = { Soft: 0, Medium: 0, Intermediate: 0, ...(sets?.used || {}) };
  return out;
}

/** Sets of a compound the car can still run: new, plus used unless the format mandates new sets. */
export function setsAvailable(sets, compound, requireNew = false) {
  const n = sets?.[compound] ?? 0;
  return requireNew ? n : n + (sets?.used?.[compound] ?? 0);
}

/** Take a set for a run: a new one if left (it becomes used), else a used one. */
function takeSet(sets, compound, requireNew) {
  if ((sets[compound] ?? 0) > 0) {
    sets[compound] -= 1;
    sets.used[compound] = (sets.used[compound] || 0) + 1;
    return "new";
  }
  if (!requireNew && (sets.used[compound] ?? 0) > 0) return "used";
  return null;
}

/** Compound for a run: the planned one if a set is left, else another the stage allows. */
function pickCompound(stage, isWet, preferred, sets, requireNew) {
  const options = isWet ? ["Intermediate"] : [preferred, ...stage.compounds.filter((c) => c !== preferred)].filter((c) => stage.compounds.includes(c));
  // New sets first, then used
  return options.find((c) => (sets[c] ?? 0) > 0) || options.find((c) => setsAvailable(sets, c, requireNew) > 0) || null;
}

/* ─── Planning ────────────────────────────────────────────────────────── */

/**
 * An AI team's run plan for a car. It depends on where the car expects to be
 * against the cut-off, the tyres it has left for later stages, the weather
 * and how many runs fit, so teams don't all follow one pattern:
 *  - comfortably through: often a single late run, saving a new set
 *  - on the bubble: two runs, sometimes three where the stage allows
 *  - well off the pace: one well-timed lap or two
 *  - final stage: everyone goes for two runs if they have the sets
 */
function aiRunPlan({ car, rank, cutSlots, finalStage, stage, stageIndex, stagesLeft, sets, isWet, requireNew, rng }) {
  const fit = runsThatFit(stage.minutes, car.baseLap);
  const margin = finalStage ? 0 : cutSlots - rank;
  let runs;
  if (finalStage) runs = 2;
  else if (margin >= 5) runs = rng() < (stageIndex === 0 ? 0.45 : 0.35) ? 1 : 2;
  else if (margin >= -2) runs = rng() < 0.25 ? 3 : 2;
  else runs = rng() < 0.3 ? 1 : 2;
  // Wet: a banker lap early matters more (mistakes are likelier)
  if (isWet && runs === 1 && fit > 1) runs = 2;

  // Tyres: in early stages keep new softs for later unless the car needs them now
  let compound = stageCompound(stage, isWet);
  const newSofts = sets.Soft ?? 0;
  if (!isWet && compound === "Soft" && stage.compounds.includes("Medium") && (sets.Medium ?? 0) > 0 && margin >= 6 && newSofts <= stagesLeft * 2) compound = "Medium";
  const avail = setsAvailable(sets, compound, requireNew);
  const newAvail = sets[compound] ?? 0;
  // Comfortably through cars won't burn a new set they need later
  if (!finalStage && margin >= 4 && runs > 1 && newAvail - runs < stagesLeft) runs -= 1;
  runs = clamp(Math.min(runs, fit, Math.max(1, avail)), 1, MAX_PLANNED_RUNS);

  const windows = runs === 1
    ? [rank > cutSlots + 3 && rng() < 0.2 ? "mid" : "late"]
    : runs === 2 ? [isWet || rng() < 0.55 ? "early" : "mid", "late"] : ["early", "mid", "late"];
  const releases = sequenceReleases(windows.map((w) => releaseMinute(w, stage.minutes, car.baseLap, rng)), stage.minutes, car.baseLap);
  return { runs: releases.length, release: windows[windows.length - 1], releases, compound };
}

/**
 * Roll the stage: every car's profile and every AI car's run plan.
 * @param {object} p
 * @param {Array}  p.teams, p.track, p.weekendContext, p.appState
 * @param {string} p.sessionId   "Q" | "SQ"
 * @param {number} p.stageIndex  0..2
 * @param {Array<string>} p.entrants driver names still running
 * @param {boolean} p.isWet
 * @param {number} p.seed
 * @param {object} [p.tyreSets]  driver name → sets left (AI plans around them)
 */
export function planStage({ teams, track, sessionId, stageIndex, entrants, weekendContext = null, isWet = false, seed = 1, appState = null, tyreSets = null }) {
  const cfg = qualiConfig(sessionId);
  const stage = cfg.stages[stageIndex];
  const totalLaps = track.laps || 57;
  const field = teams.flatMap((t) => t.drivers.map((d) => ({ team: t, driver: d })));
  const ko = knockoutPlan(field.length);
  const finalStage = stageIndex === cfg.stages.length - 1;
  const cars = field.filter((f) => entrants.includes(f.driver.name)).map(({ team, driver }) => {
    const profile = buildPaceProfile({ team, driver, track, isWet, weekendContext, appState });
    const compound = stageCompound(stage, isWet);
    const baseLap = expectedLapTime(profile, { compound, tyreAge: 1, lap: totalLaps, totalLaps, fuelFrac: 0.05 });
    const pace = baseLap + oneLapDelta(profile, driver, team);
    return { name: driver.name, teamName: team.name, team, driver, isPlayer: Boolean(team.isPlayerTeam), profile, baseLap, pace, plan: null };
  });
  const cutSlots = cars.length - (ko.eliminated[stageIndex] || 0);
  const byPace = [...cars].sort((a, b) => a.pace - b.pace);
  cars.forEach((c) => {
    c.expectedRank = byPace.indexOf(c) + 1;
    if (c.isPlayer) return;
    const rng = makeRng(`${seed}:${sessionId}:${stageIndex}:${c.name}:plan`);
    c.plan = aiRunPlan({
      car: c, rank: c.expectedRank, cutSlots, finalStage, stage, stageIndex, stagesLeft: cfg.stages.length - 1 - stageIndex,
      sets: normTyreSets(tyreSets?.[c.name], sessionId), isWet, requireNew: Boolean(cfg.requireNewSets), rng,
    });
  });
  return { sessionId, stageIndex, stage, cfg, cars, seed, isWet, totalLaps, fieldSize: field.length, track, cutSlots };
}

/** Number of cars on track (out/in laps or flying) during the stage, from AI plans (player excluded). */
function aiTrafficCurve(planned, stepMin = 0.5) {
  const { stage } = planned;
  const pts = [];
  for (let m = 0; m <= stage.minutes; m += stepMin) {
    let n = 0;
    planned.cars.forEach((c) => {
      if (!c.plan) return;
      c.plan.releases.forEach((r) => {
        const end = r + runMinutes(c.baseLap);
        if (m >= r && m <= end) n++;
      });
    });
    pts.push({ minute: m, cars: n });
  }
  return pts;
}

/**
 * Advice for the player's release time, from the planned stage: track
 * evolution gained by waiting vs traffic when everyone goes late.
 */
export function stageAdvice(planned, driverName, tyreSets = null) {
  const { stage, cfg, stageIndex, isWet } = planned;
  const me = planned.cars.find((c) => c.name === driverName);
  if (!me) return null;
  const total = sessionLength(cfg);
  const off = stageOffset(cfg, stageIndex);
  const g0 = sessionGrip(planned.sessionId);
  const traffic = aiTrafficCurve(planned);
  const options = ["early", "mid", "late"].map((w) => {
    const [a, b] = RELEASE[w];
    const rel = stage.minutes * ((a + b) / 2);
    const flyStart = rel + (me.baseLap * REGULATIONS.qualifying.outLapFactor) / 60;
    const grip = gripAt(g0, (off + flyStart) / total, REGULATIONS.trackEvolution.qualifyingGain);
    const evoLoss = gripPenalty(grip);
    const cars = traffic.filter((p) => p.minute >= flyStart && p.minute <= flyStart + me.baseLap / 60);
    const density = cars.length ? cars.reduce((s, p) => s + p.cars, 0) / cars.length : 0;
    const trafficLoss = Math.min(0.5, density * 0.028) * 0.38;
    const risk = w === "late" ? "No second chance if the lap is lost" : w === "mid" ? "Time for one more run after" : "Track still green";
    return { window: w, release: rel, evoLoss, trafficLoss, density, expectedLoss: evoLoss + trafficLoss, risk };
  });
  const bestEvo = Math.min(...options.map((o) => o.evoLoss));
  options.forEach((o) => { o.vsBest = o.expectedLoss - Math.min(...options.map((x) => x.expectedLoss)); o.evoVsLate = o.evoLoss - bestEvo; });
  const pick = [...options].sort((a, b) => a.expectedLoss - b.expectedLoss)[0];
  const compound = stageCompound(stage, isWet);
  const requireNew = Boolean(cfg.requireNewSets);
  const sets = tyreSets ? normTyreSets(tyreSets, planned.sessionId) : null;
  const newSets = sets ? (sets[compound] ?? 0) : null;
  const usedSets = sets ? (sets.used[compound] ?? 0) : null;
  const runLen = runMinutes(me.baseLap) + REGULATIONS.qualifying.garageTurnaroundMin;
  const fit = runsThatFit(stage.minutes, me.baseLap);
  const tyreRuns = sets ? Math.max(1, stage.compounds.reduce((n, c) => n + setsAvailable(sets, isWet ? "Intermediate" : c, requireNew), 0)) : MAX_PLANNED_RUNS;
  const maxRuns = Math.max(1, Math.min(fit, tyreRuns));
  // Runs that actually fit for each run count and final-release window (as runStage sequences them)
  const mid = (w) => stage.minutes * ((RELEASE[w][0] + RELEASE[w][1]) / 2);
  const fitFor = Object.fromEntries(["early", "mid", "late"].map((w) => [w, Object.fromEntries([1, 2, 3].map((n) => {
    const windows = n === 1 ? [w] : n === 2 ? ["early", w === "early" ? "mid" : w] : ["early", "mid", "late"];
    return [n, sequenceReleases(windows.map(mid), stage.minutes, me.baseLap).length];
  }))]));
  const evoTotal = gripPenalty(gripAt(g0, off / total, REGULATIONS.trackEvolution.qualifyingGain)) - gripPenalty(gripAt(g0, (off + stage.minutes) / total, REGULATIONS.trackEvolution.qualifyingGain));
  return {
    recommended: pick.window,
    options,
    traffic,
    trafficPeak: traffic.reduce((m, p) => (p.cars > m.cars ? p : m), { minute: 0, cars: 0 }),
    evolutionGain: evoTotal,
    compound,
    newSets,
    usedSets,
    requireNew,
    maxRuns,
    runsByTime: fit,
    fitFor,
    runMinutes: runLen,
    baseLap: me.baseLap,
    expectedRank: me.expectedRank,
    cutSlots: planned.cutSlots,
    stagesLeft: cfg.stages.length - 1 - stageIndex,
  };
}

/* ─── Running the stage ───────────────────────────────────────────────── */

/** Why a run didn't produce a usable lap. */
export const RUN_FAILURES = {
  limits: { id: "limits", label: "Lap deleted", detail: "Track limits: the stewards deleted the lap time." },
  spin: { id: "spin", label: "Spin", detail: "Spun on the flying lap and had to abort the attempt." },
  mistake: { id: "mistake", label: "Driver error", detail: "A mistake cost time and the lap was no improvement." },
  traffic: { id: "traffic", label: "Traffic", detail: "Caught behind a slower car: the lap was compromised." },
  mechanical: { id: "mechanical", label: "Mechanical issue", detail: "A technical problem forced the driver to abort the lap." },
  slow: { id: "slow", label: "No representative lap", detail: "Off the pace all lap: the attempt was not representative." },
  flag: { id: "flag", label: "Missed the flag", detail: "Didn't reach the line before the chequered flag, so no flying lap." },
};

/**
 * Run the stage, event by event on its clock. Each run's lap is rolled from
 * its own seed (car + run number), so a decision made part-way through the
 * stage only changes what happens after it: replaying with the player's
 * choice keeps every lap already shown.
 *
 * @param {object} planned        from planStage()
 * @param {object} playerPlans    driver name → { runs: 1|2|3, release: "early"|"mid"|"late", compound }
 * @param {object} tyreSets       driver name → sets left at the start of the stage (copy returned with what's left)
 * @param {object} decisions      driver name → { runs: { [runIndex]: "retry"|"stay"|"plan" }, extras: [minute] }
 *                                the player's answers after failed laps, and extra runs asked for in the garage
 */
export function runStage(planned, playerPlans = {}, tyreSets = {}, decisions = {}) {
  const { stage, cfg, stageIndex, sessionId, seed, isWet, totalLaps, cars } = planned;
  const q = REGULATIONS.qualifying;
  const sectors = makeSectorModel(planned.track, cars.map((c) => c.team));
  const total = sessionLength(cfg);
  const off = stageOffset(cfg, stageIndex);
  const g0 = sessionGrip(sessionId);
  const requireNew = Boolean(cfg.requireNewSets);
  const ko = knockoutPlan(planned.fieldSize);
  const cutSlots = cars.length - (ko.eliminated[stageIndex] || 0);
  const finalStage = stageIndex === cfg.stages.length - 1;
  const gripNow = (m) => gripAt(g0, (off + m) / total, REGULATIONS.trackEvolution.qualifyingGain);
  const key = (name, what) => `${seed}:${sessionId}:${stageIndex}:${name}:${what}`;
  const sets = {};
  Object.entries(tyreSets || {}).forEach(([n, v]) => { sets[n] = normTyreSets(v, sessionId); });

  // 1. Cars and their planned runs
  const entries = cars.map((c) => {
    const mySets = sets[c.name] || (sets[c.name] = normTyreSets(null, sessionId));
    const setsStart = JSON.parse(JSON.stringify(mySets));
    let plan = c.plan;
    if (c.isPlayer) {
      const p = playerPlans[c.name] || {};
      const runs = clamp(Math.round(p.runs ?? 2), 1, MAX_PLANNED_RUNS);
      const lastWindow = p.release || "late";
      const prng = makeRng(key(c.name, "plan"));
      // Two runs: a banker early, then the chosen window (mid if the choice was early). Three: early, mid, late.
      const windows = runs === 1 ? [lastWindow] : runs === 2 ? ["early", lastWindow === "early" ? "mid" : lastWindow] : ["early", "mid", "late"];
      const releases = sequenceReleases(windows.map((w) => releaseMinute(w, stage.minutes, c.baseLap, prng)), stage.minutes, c.baseLap);
      plan = { runs: releases.length, requested: runs, release: lastWindow, releases, compound: stageCompound(stage, isWet, p.compound) };
    }
    const sigma = (QUALI_SIGMA_BASE + (100 - Math.min(100, c.profile.consistency)) * QUALI_SIGMA_PER_POINT) * (isWet ? 1.8 : 1);
    const d = c.isPlayer ? decisions?.[c.name] || {} : {};
    return {
      ...c, plan, sets: mySets, setsStart, sigma, skill: oneLapDelta(c.profile, c.driver, c.team),
      runs: [], decisions: [], notes: [], retries: 0, stopped: false, busyUntil: null, choices: d.runs || {}, extraAsks: d.extras || [],
    };
  });
  const outMin = (e) => (e.baseLap * q.outLapFactor) / 60;
  const inMin = (e) => (e.baseLap * q.inLapFactor) / 60;

  // 2. Event queue: releases and post-lap decisions, in clock order
  const events = [];
  let seq = 0;
  const push = (ev) => events.push({ ...ev, seq: seq++ });
  entries.forEach((e) => {
    e.plan.releases.forEach((t) => push({ t, type: "release", kind: "plan", e }));
    e.extraAsks.forEach((m) => push({ t: m + 0.3, type: "release", kind: "extra", e, asked: m }));
  });
  const pendingPlans = (e) => events.filter((x) => x.e === e && x.type === "release" && x.kind === "plan" && !x.cancelled && !x.done).length;

  const bestBy = (e, t) => {
    let b = null;
    e.runs.forEach((r) => { if (r.valid && r.flyEnd <= t && (b == null || r.time < b)) b = r.time; });
    return b;
  };
  /** Provisional position at minute t, counting cars yet to set a time at their expected pace. */
  const standingAt = (e, t) => {
    const mine = bestBy(e, t);
    if (mine == null) return { best: null, rank: cars.length };
    let ahead = 0;
    entries.forEach((x) => {
      if (x === e) return;
      const b = bestBy(x, t);
      if (b != null) { if (b < mine) ahead++; return; }
      if (!x.stopped && (pendingPlans(x) > 0 || x.runs.some((r) => r.flyEnd > t)) && x.pace + gripPenalty(gripNow(t)) < mine) ahead++;
    });
    return { best: mine, rank: ahead + 1 };
  };
  /** Cars on track around minute m, other than `self`. */
  const trafficAt = (m, self) => {
    let n = 0;
    entries.forEach((x) => {
      if (x === self) return;
      x.runs.forEach((r) => { if (m >= r.release && m <= r.inEnd) n++; });
      events.forEach((ev) => { if (ev.e === x && ev.type === "release" && !ev.cancelled && !ev.done && m >= ev.t && m <= ev.t + runMinutes(x.baseLap)) n++; });
    });
    return n;
  };
  /** When the car could leave again after `run`, and whether that still makes a flying lap. */
  const nextWindow = (e, run, t) => {
    const release = Math.max(t, run.inEnd) + q.garageTurnaroundMin * QUICK_TURNAROUND;
    const flyStart = release + outMin(e);
    const compound = pickCompound(stage, isWet, e.plan.compound, e.sets, requireNew);
    let reason = null;
    if (e.runs.length >= MAX_RUNS_PER_STAGE) reason = `Run limit reached (${MAX_RUNS_PER_STAGE} runs this stage)`;
    else if (e.retries >= MAX_RETRIES) reason = `Retry limit reached (${MAX_RETRIES} extra runs this stage)`;
    else if (flyStart > stage.minutes - FLAG_MARGIN) reason = "Not enough time to reach the line before the chequered flag";
    else if (!compound) reason = requireNew ? "No new set left (sprint qualifying needs new tyres)" : "No tyre set left";
    return { possible: !reason, reason, release, flyStart, margin: stage.minutes - flyStart, compound, newSet: compound ? (e.sets[compound] ?? 0) > 0 : false };
  };

  const simulateRun = (e, release, compound, newSet, kind) => {
    const idx = e.runs.length;
    const rng = makeRng(key(e.name, `run${idx}`));
    // Pit-exit queue and out-lap traffic; rushed extra runs queue more
    const queue = rng() * (kind === "plan" ? 0.12 : 0.3);
    // Every roll up front, so a run's numbers never depend on which branch it takes
    const rNoise = gaussian(rng), rTraffic = rng(), rTrafficAmt = rng(), rMistake = rng(), rMistakeAmt = rng(), rSpin = rng(), rLimits = rng(), rMech = rng(), rAbort = rng();
    const flyStart = release + outMin(e) + queue;
    const run = { idx, kind, release, flyStart, compound, newSet, retry: kind !== "plan", traffic: 0, mistake: false, failure: null };
    if (flyStart > stage.minutes) {
      return Object.assign(run, { flyEnd: flyStart, inEnd: flyStart + (e.baseLap * 1.15) / 60, time: null, sectors: [null, null, null], valid: false, aborted: true, failure: RUN_FAILURES.flag.id, grip: gripNow(stage.minutes) });
    }
    const grip = gripNow(flyStart);
    const base = expectedLapTime(e.profile, { compound, tyreAge: 1, lap: totalLaps, totalLaps, fuelFrac: 0.05 });
    const clean = base + e.skill + gripPenalty(grip) + (newSet ? 0 : USED_SET_PENALTY);
    const noise = clamp(rNoise * e.sigma, -2.5 * e.sigma, 2.5 * e.sigma);
    const density = trafficAt(flyStart + e.baseLap / 120, e);
    const traffic = rTraffic < Math.min(0.5, density * 0.028) ? 0.15 + rTrafficAmt * 0.45 : 0;
    const mistake = rMistake < e.profile.mistakeChance * 4;
    const spin = mistake && rSpin < SPIN_SHARE;
    const mech = rMech < MECHANICAL_CHANCE;
    const mistakeLoss = mistake && !spin ? 0.4 + rMistakeAmt * 1.2 : 0;
    const time = clean + noise + traffic + mistakeLoss;
    Object.assign(run, { grip, traffic, mistake, expected: clean });
    if (spin || mech) {
      const frac = 0.15 + rAbort * 0.7;
      run.flyEnd = flyStart + (time * frac) / 60;
      run.inEnd = run.flyEnd + (e.baseLap * (1 - frac) * 1.3 + e.baseLap * 0.35) / 60;
      return Object.assign(run, { time: null, sectors: [null, null, null], valid: false, aborted: true, failure: spin ? RUN_FAILURES.spin.id : RUN_FAILURES.mechanical.id });
    }
    const deleted = rLimits < q.trackLimitsChance + (mistake ? 0.25 : 0);
    const prev = bestBy(e, Infinity);
    const improved = !deleted && (prev == null || time < prev);
    Object.assign(run, { time, flyEnd: flyStart + time / 60, sectors: sectors.split(time, e.team, rng), valid: !deleted, aborted: false });
    run.inEnd = run.flyEnd + inMin(e);
    if (deleted) run.failure = RUN_FAILURES.limits.id;
    // Traffic or a mistake only fails the attempt when it cost the improvement
    else if (!improved && traffic >= HEAVY_TRAFFIC && (prev == null || time - traffic < prev)) run.failure = RUN_FAILURES.traffic.id;
    else if (!improved && mistake && (prev == null || time - mistakeLoss < prev)) run.failure = RUN_FAILURES.mistake.id;
    else if (!improved && time > clean + SLOW_LAP_MARGIN) run.failure = RUN_FAILURES.slow.id;
    return run;
  };

  const doRelease = (ev) => {
    const { e } = ev;
    ev.done = true;
    if (ev.cancelled || (e.stopped && ev.kind === "plan")) return;
    const ready = e.busyUntil == null ? 0 : e.busyUntil + q.garageTurnaroundMin * (ev.kind === "plan" ? 1 : QUICK_TURNAROUND);
    if (ev.t < ready - 1e-9) { ev.done = false; ev.t = ready; return "requeue"; }
    if (ev.t > latestRelease(stage.minutes, e.baseLap) + 0.2) { e.notes.push({ minute: ev.t, kind: ev.kind, text: "Run dropped: not enough time left" }); return; }
    if (e.runs.length >= MAX_RUNS_PER_STAGE) return;
    // AI: a later planned run is skipped when the car is safely through (saves a set)
    if (!e.isPlayer && ev.kind === "plan" && e.runs.length > 0 && aiSkips(e, ev.t)) { e.notes.push({ minute: ev.t, kind: "plan", text: "Stayed in: safely through" }); return; }
    const compound = pickCompound(stage, isWet, e.plan.compound, e.sets, requireNew);
    if (!compound) { e.notes.push({ minute: ev.t, kind: ev.kind, text: "No tyre set left" }); return; }
    const setKind = takeSet(e.sets, compound, requireNew);
    const run = simulateRun(e, ev.t, compound, setKind === "new", ev.kind);
    e.runs.push(run);
    e.busyUntil = run.inEnd;
    push({ t: run.flyEnd, type: "decide", e, runIdx: run.idx });
  };

  const aiSkips = (e, t) => {
    if (finalStage) return false;
    const st = standingAt(e, t);
    const safeBy = cutSlots - st.rank;
    if (st.best == null || safeBy < 3) return false;
    const stagesLeft = cfg.stages.length - 1 - stageIndex;
    const scarce = (e.sets[e.plan.compound] ?? 0) <= stagesLeft * 2 ? 0.25 : 0;
    return makeRng(key(e.name, `skip${e.runs.length}`))() < 0.2 + scarce + (safeBy >= 6 ? 0.2 : 0);
  };

  const doDecide = (ev) => {
    const { e } = ev;
    const run = e.runs[ev.runIdx];
    const t = ev.t;
    const win = nextWindow(e, run, t);
    const plannedLeft = pendingPlans(e);
    const retry = () => { e.retries++; push({ t: win.release, type: "release", kind: "retry", e }); };
    if (e.isPlayer) {
      if (!run.failure) return;
      const choice = e.choices[run.idx] ?? null;
      let applied = choice ?? (plannedLeft > 0 ? "plan" : "stay");
      if (applied === "retry" && !win.possible) applied = plannedLeft > 0 ? "plan" : "stay";
      e.decisions.push({
        runIndex: run.idx, minute: t, failure: run.failure, possible: win.possible, reason: win.reason,
        release: win.release, flyStart: win.flyStart, margin: win.margin, compound: win.compound, newSet: win.newSet,
        plannedLeft, choice, applied,
      });
      if (applied === "retry") retry();
      else if (applied === "stay") { e.stopped = true; events.forEach((x) => { if (x.e === e && x.type === "release" && !x.done) x.cancelled = true; }); }
      return;
    }
    // AI: retry a failed last run when it matters; add a run when sliding into the drop zone
    if (plannedLeft > 0 || !win.possible) return;
    const st = standingAt(e, t);
    const rng = makeRng(key(e.name, `decide${run.idx}`));
    const danger = cutSlots - st.rank < 2;
    if (run.failure) {
      const want = finalStage ? rng() < 0.85 : st.best == null || (danger && rng() < 0.9);
      if (want) retry();
    } else if (!finalStage && danger && st.rank > cutSlots && rng() < 0.55) retry();
  };

  for (let guard = 0; guard < 2000; guard++) {
    let i = -1;
    events.forEach((ev, k) => {
      if (ev.done) return;
      const best = events[i];
      if (i < 0 || ev.t < best.t - 1e-9 || (Math.abs(ev.t - best.t) <= 1e-9 && ev.seq < best.seq)) i = k;
    });
    if (i < 0) break;
    const ev = events[i];
    if (ev.type === "release") doRelease(ev);
    else { ev.done = true; doDecide(ev); }
  }

  // 3. Classification
  const rows = entries.map((e) => {
    const valid = e.runs.filter((r) => r.valid);
    const best = valid.reduce((b, r) => (!b || r.time < b.time ? r : b), null);
    return {
      name: e.name, teamName: e.teamName, isPlayer: e.isPlayer,
      best: best?.time ?? null, bestAt: best?.flyEnd ?? null,
      bestSectors: [0, 1, 2].map((k) => (valid.length ? Math.min(...valid.map((r) => r.sectors[k])) : null)),
      runs: e.runs.map((r) => ({
        release: r.release, flyStart: r.flyStart, flyEnd: r.flyEnd, inEnd: r.inEnd, time: r.time, sectors: r.sectors, valid: r.valid,
        traffic: r.traffic, compound: r.compound, newSet: r.newSet, kind: r.kind, retry: r.retry, aborted: r.aborted, failure: r.failure,
      })),
      plan: { runs: e.plan.runs, release: e.plan.release, requested: e.plan.requested ?? e.plan.runs, compound: e.plan.compound },
      notes: e.notes,
      ...(e.isPlayer ? {
        decisions: e.decisions,
        setsStart: e.setsStart,
        setsEnd: JSON.parse(JSON.stringify(e.sets)),
        timing: { baseLap: e.baseLap, outMin: outMin(e), inMin: inMin(e), turnaround: q.garageTurnaroundMin, quickTurnaround: q.garageTurnaroundMin * QUICK_TURNAROUND },
      } : {}),
    };
  });
  rows.sort((a, b) => (a.best == null) - (b.best == null) || (a.best ?? 0) - (b.best ?? 0) || (a.bestAt ?? 0) - (b.bestAt ?? 0));
  const out = ko.eliminated[stageIndex] || 0;
  const leader = rows[0]?.best ?? null;
  rows.forEach((r, i) => {
    r.pos = i + 1;
    r.gap = r.best != null && leader != null ? r.best - leader : null;
    r.eliminated = out > 0 && i >= rows.length - out;
  });
  const cutoff = out > 0 ? rows[rows.length - out - 1] : null;
  return {
    stageId: stage.id,
    stageIndex,
    minutes: stage.minutes,
    isWet,
    requireNew,
    rows,
    eliminated: rows.filter((r) => r.eliminated).map((r) => r.name),
    advancing: rows.filter((r) => !r.eliminated).map((r) => r.name),
    cutoffTime: cutoff?.best ?? null,
    tyreSets: sets,
  };
}

/** The player's failed-lap decision waiting at `minute`, if any (earliest first). */
export function pendingDecision(stageResult, minute) {
  let pick = null;
  (stageResult?.rows || []).forEach((r) => (r.decisions || []).forEach((d) => {
    if (d.choice == null && d.minute <= minute + 1e-6 && (!pick || d.minute < pick.minute)) pick = { ...d, name: r.name };
  }));
  return pick;
}

/** Next undecided failed-lap decision after `minute` (where playback must stop). */
export function nextDecisionMinute(stageResult, minute) {
  let m = null;
  (stageResult?.rows || []).forEach((r) => (r.decisions || []).forEach((d) => {
    if (d.choice == null && d.minute > minute && (m == null || d.minute < m)) m = d.minute;
  }));
  return m;
}

/**
 * Run status for one of the player's cars at a minute of the stage: runs
 * done and still planned, current set, and whether one more run would make
 * it to the line before the flag.
 */
export function runOutlook(stageResult, name, minute) {
  const row = stageResult?.rows?.find((r) => r.name === name);
  if (!row) return null;
  const stageMin = stageResult.minutes;
  const started = row.runs.filter((x) => x.release <= minute);
  const done = row.runs.filter((x) => x.flyEnd <= minute);
  const live = row.runs.find((x) => minute >= x.release && minute < x.inEnd) || null;
  const planned = row.runs.filter((x) => x.release > minute).length;
  const last = started[started.length - 1] || null;
  const t = row.timing;
  const stopped = (row.decisions || []).some((d) => d.minute <= minute && d.applied === "stay" && d.choice != null);
  // Tyres left now: the starting sets less the new sets run so far
  const sets = row.setsStart ? JSON.parse(JSON.stringify(row.setsStart)) : null;
  if (sets) {
    sets.used = sets.used || {};
    started.forEach((x) => { if (x.newSet) { sets[x.compound] = Math.max(0, (sets[x.compound] ?? 0) - 1); sets.used[x.compound] = (sets.used[x.compound] || 0) + 1; } });
  }
  let possible = false; let reason = null; let leaveAt = null;
  if (t) {
    leaveAt = live ? live.inEnd + t.quickTurnaround : last ? Math.max(minute, last.inEnd + t.quickTurnaround) : minute + 0.3;
    const flyStart = leaveAt + t.outMin;
    const extraCount = row.runs.filter((x) => x.retry && x.release <= minute).length;
    const anySet = sets ? Object.keys(sets).some((c) => c !== "used" && setsAvailable(sets, c, stageResult.requireNew) > 0) : true;
    if (started.length >= MAX_RUNS_PER_STAGE) reason = "Run limit reached";
    else if (extraCount >= MAX_RETRIES) reason = "Retry limit reached";
    else if (flyStart > stageMin - FLAG_MARGIN) reason = "Not enough time";
    else if (!anySet) reason = "No tyres left";
    possible = !reason;
  }
  return {
    completed: done.length,
    planned: planned + (live && minute < live.flyEnd ? 1 : 0),
    live, last, stopped, sets, possible, reason, leaveAt,
    compound: (live || last)?.compound ?? row.plan?.compound ?? null,
    newSet: (live || last)?.newSet ?? null,
  };
}

/**
 * Timing tower at a moment in the stage: best laps set by then, live status,
 * sector times as they are completed, provisional elimination line.
 */
export function stageStandings(stageResult, minute, fieldSize) {
  const plan = knockoutPlan(fieldSize);
  const out = plan.eliminated[stageResult.stageIndex] || 0;
  const rows = stageResult.rows.map((r) => {
    const done = r.runs.filter((x) => x.flyEnd <= minute);
    const valid = done.filter((x) => x.valid);
    const best = valid.reduce((b, x) => (!b || x.time < b.time ? x : b), null);
    const last = done[done.length - 1] || null;
    const live = r.runs.find((x) => minute >= x.release && minute < x.inEnd) || null;
    let status = "Garage"; let liveSectors = null; let progress = null;
    if (live) {
      if (minute < live.flyStart) { status = "Out lap"; progress = (minute - live.release) / Math.max(1e-6, live.flyStart - live.release); }
      else if (minute < live.flyEnd) {
        status = "Flying lap";
        progress = (minute - live.flyStart) / Math.max(1e-6, live.flyEnd - live.flyStart);
        let acc = live.flyStart;
        liveSectors = live.sectors.map((s) => { if (s == null) return null; acc += s / 60; return acc <= minute ? s : null; });
      } else { status = "In lap"; progress = (minute - live.flyEnd) / Math.max(1e-6, live.inEnd - live.flyEnd); }
    }
    return {
      name: r.name, teamName: r.teamName, isPlayer: r.isPlayer,
      best: best?.time ?? null, bestAt: best?.flyEnd ?? null,
      bestSectors: [0, 1, 2].map((k) => (valid.length ? Math.min(...valid.map((x) => x.sectors[k])) : null)),
      last: last ? last.time : null, lastValid: last ? last.valid : true,
      lastFailure: last?.failure ?? null, lastAborted: Boolean(last?.aborted),
      lastSectors: last ? last.sectors : null,
      liveSectors, status, progress,
      compound: (live || last || r.runs[0])?.compound ?? null,
      newSet: (live || last || r.runs[0])?.newSet ?? null,
      laps: done.length,
      runsLeft: r.runs.filter((x) => x.release > minute).length,
    };
  });
  rows.sort((a, b) => (a.best == null) - (b.best == null) || (a.best ?? 0) - (b.best ?? 0) || (a.bestAt ?? 0) - (b.bestAt ?? 0));
  const leader = rows[0]?.best ?? null;
  const fastest = [0, 1, 2].map((k) => Math.min(...rows.map((r) => r.bestSectors[k] ?? Infinity)));
  rows.forEach((r, i) => {
    r.pos = i + 1;
    r.gap = r.best != null && leader != null ? r.best - leader : null;
    r.danger = out > 0 && i >= rows.length - out;
  });
  return { rows, fastestSectors: fastest.map((v) => (Number.isFinite(v) ? v : null)), eliminations: out };
}

/**
 * Final grid from the stage results: final-stage order, then each earlier
 * stage's eliminated cars in their order. Entries match game/qualifying.js:
 * { driver, team, lap, isWet, stage }.
 */
export function assembleGrid(stageResults, teams, isWet) {
  const lookup = new Map();
  teams.forEach((t) => t.drivers.forEach((d) => lookup.set(d.name, { driver: d, team: t })));
  const order = [];
  const last = stageResults[stageResults.length - 1];
  last.rows.forEach((r) => order.push({ name: r.name, lap: r.best, stage: last.stageId }));
  for (let i = stageResults.length - 2; i >= 0; i--) {
    stageResults[i].rows.filter((r) => r.eliminated).forEach((r) => order.push({ name: r.name, lap: r.best, stage: stageResults[i].stageId }));
  }
  return order
    .filter((o) => lookup.has(o.name))
    .map((o) => ({ ...lookup.get(o.name), lap: o.lap ?? Infinity, isWet, stage: o.stage }));
}

/** Compact stage result for the save (no driver objects). */
export function compactStage(stageResult) {
  return {
    stageId: stageResult.stageId,
    stageIndex: stageResult.stageIndex,
    minutes: stageResult.minutes,
    isWet: stageResult.isWet,
    requireNew: Boolean(stageResult.requireNew),
    cutoffTime: stageResult.cutoffTime,
    eliminated: stageResult.eliminated,
    advancing: stageResult.advancing,
    rows: stageResult.rows.map((r) => ({
      pos: r.pos, name: r.name, teamName: r.teamName, isPlayer: r.isPlayer,
      best: r.best == null ? null : +r.best.toFixed(3), bestAt: r.bestAt, gap: r.gap == null ? null : +r.gap.toFixed(3),
      bestSectors: r.bestSectors.map((v) => (v == null ? null : +v.toFixed(3))), eliminated: r.eliminated,
      runs: r.runs.map((x) => ({ ...x, time: x.time == null ? null : +x.time.toFixed(3), sectors: x.sectors.map((v) => (v == null ? null : +v.toFixed(3))) })),
      plan: r.plan,
      ...(r.notes?.length ? { notes: r.notes } : {}),
      ...(r.isPlayer ? { decisions: r.decisions, setsStart: r.setsStart, setsEnd: r.setsEnd, timing: r.timing } : {}),
    })),
  };
}
