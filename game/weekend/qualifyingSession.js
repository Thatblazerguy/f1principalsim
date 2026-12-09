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
 * One car can't be on two runs at once: each run starts after the previous
 * one's out lap, flying lap, in lap and garage turnaround. When two runs
 * don't fit in the stage (long wet laps), only the last planned run is kept.
 */
function sequenceReleases(releases, stageMin, baseLap) {
  const q = REGULATIONS.qualifying;
  const latest = stageMin - (baseLap * q.outLapFactor) / 60 - 0.25;
  const sorted = [...releases].sort((a, b) => a - b);
  const out = [];
  for (const r of sorted) {
    const prev = out[out.length - 1];
    const t = prev == null ? r : Math.max(r, prev + runMinutes(baseLap) + q.garageTurnaroundMin);
    if (t > latest) return [Math.min(latest, sorted[sorted.length - 1])];
    out.push(t);
  }
  return out;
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
 */
export function planStage({ teams, track, sessionId, stageIndex, entrants, weekendContext = null, isWet = false, seed = 1, appState = null }) {
  const cfg = qualiConfig(sessionId);
  const stage = cfg.stages[stageIndex];
  const rng = makeRng(`${seed}:${sessionId}:${stageIndex}:plan`);
  const totalLaps = track.laps || 57;
  const field = teams.flatMap((t) => t.drivers.map((d) => ({ team: t, driver: d })));
  const ovrs = field.map((f) => f.team.specs?.ovr ?? f.team.carPerformance ?? 85).sort((a, b) => b - a);
  const topOvr = ovrs[Math.min(5, ovrs.length - 1)] ?? 90;
  const cars = field.filter((f) => entrants.includes(f.driver.name)).map(({ team, driver }) => {
    const profile = buildPaceProfile({ team, driver, track, isWet, weekendContext, appState });
    const compound = stageCompound(stage, isWet);
    const baseLap = expectedLapTime(profile, { compound, tyreAge: 1, lap: totalLaps, totalLaps, fuelFrac: 0.05 });
    const isPlayer = Boolean(team.isPlayerTeam);
    // AI: two runs (early/mid then late); a front-running car is confident enough to do one late run in Q1
    const strong = (team.specs?.ovr ?? team.carPerformance ?? 85) >= topOvr;
    const runs = stageIndex === 0 && strong && rng() < 0.5 ? 1 : 2;
    const firstWindow = rng() < 0.55 ? "early" : "mid";
    const releases = runs === 2 ? [releaseMinute(firstWindow, stage.minutes, baseLap, rng), releaseMinute("late", stage.minutes, baseLap, rng)] : [releaseMinute("late", stage.minutes, baseLap, rng)];
    const seq = isPlayer ? null : sequenceReleases(releases, stage.minutes, baseLap);
    const plan = isPlayer ? null : { runs: seq.length, release: "late", releases: seq, compound };
    return { name: driver.name, teamName: team.name, team, driver, isPlayer, profile, baseLap, plan };
  });
  return { sessionId, stageIndex, stage, cfg, cars, seed, isWet, totalLaps, fieldSize: field.length, track };
}

/** Number of cars on track (out/in laps or flying) during [a, b], from AI plans (player excluded). */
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
  const sets = tyreSets ? (tyreSets[compound] ?? 0) : null;
  const runLen = runMinutes(me.baseLap) + REGULATIONS.qualifying.garageTurnaroundMin;
  const maxRuns = Math.max(1, Math.min(Math.floor(stage.minutes / runLen), sets == null ? 2 : Math.max(1, sets)));
  const evoTotal = gripPenalty(gripAt(g0, off / total, REGULATIONS.trackEvolution.qualifyingGain)) - gripPenalty(gripAt(g0, (off + stage.minutes) / total, REGULATIONS.trackEvolution.qualifyingGain));
  return {
    recommended: pick.window,
    options,
    traffic,
    trafficPeak: traffic.reduce((m, p) => (p.cars > m.cars ? p : m), { minute: 0, cars: 0 }),
    evolutionGain: evoTotal,
    compound,
    newSets: sets,
    maxRuns,
    runMinutes: runLen,
    baseLap: me.baseLap,
  };
}

/**
 * Run the stage.
 * @param {object} planned        from planStage()
 * @param {object} playerPlans    driver name → { runs: 1|2, release: "early"|"mid"|"late", compound }
 * @param {object} tyreSets       driver name → { Soft, Medium, Intermediate } (new sets left; mutated copy returned)
 */
export function runStage(planned, playerPlans = {}, tyreSets = {}) {
  const { stage, cfg, stageIndex, sessionId, seed, isWet, totalLaps, cars } = planned;
  const rng = makeRng(`${seed}:${sessionId}:${stageIndex}:run`);
  const sectorRng = makeRng(`${seed}:${sessionId}:${stageIndex}:sectors`);
  const sectors = makeSectorModel(planned.track, cars.map((c) => c.team));
  const q = REGULATIONS.qualifying;
  const total = sessionLength(cfg);
  const off = stageOffset(cfg, stageIndex);
  const g0 = sessionGrip(sessionId);
  const sets = JSON.parse(JSON.stringify(tyreSets || {}));

  // 1. Every car's runs on the stage clock
  const entries = cars.map((c) => {
    let plan = c.plan;
    if (c.isPlayer) {
      const p = playerPlans[c.name] || {};
      const runs = clamp(Math.round(p.runs ?? 2), 1, 2);
      const lastWindow = p.release || "late";
      // Two runs: a banker early, then the chosen window (mid if the choice was early)
      const releases = runs === 2
        ? [releaseMinute("early", stage.minutes, c.baseLap, rng), releaseMinute(lastWindow === "early" ? "mid" : lastWindow, stage.minutes, c.baseLap, rng)]
        : [releaseMinute(lastWindow, stage.minutes, c.baseLap, rng)];
      const seq = sequenceReleases(releases, stage.minutes, c.baseLap);
      plan = { runs: seq.length, release: lastWindow, releases: seq, compound: stageCompound(stage, isWet, p.compound) };
    }
    const compound = stageCompound(stage, isWet, plan.compound);
    const mySets = sets[c.name] || (sets[c.name] = initialTyreSets(sessionId));
    const runs = plan.releases.map((rel) => {
      const newSet = (mySets[compound] ?? 0) > 0;
      if (newSet) mySets[compound] -= 1;
      const outEnd = rel + (c.baseLap * q.outLapFactor) / 60;
      return { release: rel, outEnd, compound, newSet };
    });
    return { ...c, plan, runs };
  });

  // 2. Flying laps: evolution, traffic, noise, track limits
  const onTrack = (m, self) => entries.reduce((n, e) => n + (e === self ? 0 : e.runs.filter((r) => m >= r.release && m <= r.outEnd + (e.baseLap * (1 + q.inLapFactor)) / 60).length), 0);
  entries.forEach((e) => {
    const sigma = (QUALI_SIGMA_BASE + (100 - Math.min(100, e.profile.consistency)) * QUALI_SIGMA_PER_POINT) * (isWet ? 1.8 : 1);
    const skill = oneLapDelta(e.profile, e.driver, e.team);
    e.runs.forEach((r) => {
      const grip = gripAt(g0, (off + r.outEnd) / total, REGULATIONS.trackEvolution.qualifyingGain);
      const base = expectedLapTime(e.profile, { compound: r.compound, tyreAge: 1, lap: totalLaps, totalLaps, fuelFrac: 0.05 });
      const noise = clamp(gaussian(rng) * sigma, -2.5 * sigma, 2.5 * sigma);
      const density = onTrack(r.outEnd + e.baseLap / 120, e);
      const traffic = rng() < Math.min(0.5, density * 0.028) ? 0.15 + rng() * 0.45 : 0;
      let time = base + skill + gripPenalty(grip) + noise + traffic + (r.newSet ? 0 : USED_SET_PENALTY);
      let mistake = false;
      if (rng() < e.profile.mistakeChance * 4) { time += 0.4 + rng() * 1.2; mistake = true; }
      const deleted = rng() < q.trackLimitsChance + (mistake ? 0.25 : 0);
      r.flyStart = r.outEnd;
      r.flyEnd = r.outEnd + time / 60;
      r.time = time;
      r.sectors = sectors.split(time, e.team, sectorRng);
      r.valid = !deleted;
      r.traffic = traffic;
      r.mistake = mistake;
      r.inEnd = r.flyEnd + (e.baseLap * q.inLapFactor) / 60;
      r.grip = grip;
    });
  });

  // 3. Classification
  const rows = entries.map((e) => {
    const valid = e.runs.filter((r) => r.valid);
    const best = valid.reduce((b, r) => (!b || r.time < b.time ? r : b), null);
    return {
      name: e.name, teamName: e.teamName, isPlayer: e.isPlayer,
      best: best?.time ?? null, bestAt: best?.flyEnd ?? null,
      bestSectors: [0, 1, 2].map((k) => (valid.length ? Math.min(...valid.map((r) => r.sectors[k])) : null)),
      runs: e.runs.map((r) => ({ release: r.release, flyStart: r.flyStart, flyEnd: r.flyEnd, inEnd: r.inEnd, time: r.time, sectors: r.sectors, valid: r.valid, traffic: r.traffic, compound: r.compound, newSet: r.newSet })),
      plan: { runs: e.plan.runs, release: e.plan.release },
    };
  });
  rows.sort((a, b) => (a.best == null) - (b.best == null) || (a.best ?? 0) - (b.best ?? 0) || (a.bestAt ?? 0) - (b.bestAt ?? 0));
  const plan = knockoutPlan(planned.fieldSize);
  const out = plan.eliminated[stageIndex] || 0;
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
    rows,
    eliminated: rows.filter((r) => r.eliminated).map((r) => r.name),
    advancing: rows.filter((r) => !r.eliminated).map((r) => r.name),
    cutoffTime: cutoff?.best ?? null,
    tyreSets: sets,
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
        liveSectors = live.sectors.map((s) => { acc += s / 60; return acc <= minute ? s : null; });
      } else { status = "In lap"; progress = (minute - live.flyEnd) / Math.max(1e-6, live.inEnd - live.flyEnd); }
    }
    return {
      name: r.name, teamName: r.teamName, isPlayer: r.isPlayer,
      best: best?.time ?? null, bestAt: best?.flyEnd ?? null,
      bestSectors: [0, 1, 2].map((k) => (valid.length ? Math.min(...valid.map((x) => x.sectors[k])) : null)),
      last: last ? last.time : null, lastValid: last ? last.valid : true,
      lastSectors: last ? last.sectors : null,
      liveSectors, status, progress,
      compound: (live || last || r.runs[0])?.compound ?? null,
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
    cutoffTime: stageResult.cutoffTime,
    eliminated: stageResult.eliminated,
    advancing: stageResult.advancing,
    rows: stageResult.rows.map((r) => ({
      pos: r.pos, name: r.name, teamName: r.teamName, isPlayer: r.isPlayer,
      best: r.best == null ? null : +r.best.toFixed(3), bestAt: r.bestAt, gap: r.gap == null ? null : +r.gap.toFixed(3),
      bestSectors: r.bestSectors.map((v) => (v == null ? null : +v.toFixed(3))), eliminated: r.eliminated,
      runs: r.runs.map((x) => ({ ...x, time: +x.time.toFixed(3), sectors: x.sectors.map((v) => +v.toFixed(3)) })),
      plan: r.plan,
    })),
  };
}
