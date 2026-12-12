/**
 * sessionRunner.js
 * ────────────────
 * Runs weekend sessions against game state. Screens call these; these call
 * the session engines and the state machine (weekendState.js) and apply the
 * side effects exactly once:
 *
 *   practice    begin → (playback) → finish: car XP, setup-lab test runs, setup refresh
 *   qualifying  begin (parc fermé) → per stage: plan → run → confirm … → grid
 *   sprint/race begin → QuickRaceSim stepped by the pit wall → finish: points, history
 *
 * A session's result is computed when it starts and saved with it, so a page
 * refresh resumes the same session instead of re-rolling it. A race in
 * progress saves its seed and the player's command log; createRaceSim()
 * replays them to the saved lap.
 */

import { makeRng, getRaceRules, decideRaceWeather, newRaceSeed } from "../raceEvents.js";
import { QuickRaceSim } from "../raceSimulator.js";
import { updateStandings } from "../standings.js";
import { recordSprintHistory } from "../raceHistory.js";
import { gainTeamCarXP } from "../../utils/teamState.js";
import { refreshPlayerSetupInContext, generateWeekendContext } from "../../utils/weekendForm.js";
import { pendingPlayerAbsence, withDrivers } from "../driverAvailability.js";
import { playerFp1Check, recordFp1Appearances } from "../rookieFp1.js";
import { lockWeekendSetup, runPracticeTest, getRunsRemaining, ensureWeekendSetup } from "../setup/setupLab.js";
import { applyGridPenalties } from "../../utils/engineeringSystem.js";
import { refreshRaceWeekendAfterQualifying, getWeekendWeather } from "../../utils/raceObjectives.js";
import { getCircuitIntel } from "../../utils/weekendModel.js";
import { REGULATIONS, knockoutPlan, practiceXpFor, sprintLapsFor, pointsFor } from "./regulations.js";
import { startSession, completeSession, updateSession, sessionRecord, isParcFerme, formatOf, skipSession } from "./weekendState.js";
import { simulatePracticeSession, compactPractice } from "./practiceSession.js";
import { planStage, runStage, compactStage, assembleGrid, qualiConfig, initialTyreSets } from "./qualifyingSession.js";

/** ctx = { round, teams, wp } — teams: player team first (isPlayerTeam) then AI. */

function seedFor(wp, key) {
  if (wp.qualiSeed == null) wp.qualiSeed = newRaceSeed();
  return `${wp.qualiSeed}:${key}`;
}

/**
 * The weekend's weather, decided once when the first session starts (same
 * roll qualifying always made from the weekend's qualifying seed). Every
 * session and the race then run in it.
 */
export function decideWeekendWeather(s, ctx) {
  const { wp, round } = ctx;
  if (typeof wp.isWet === "boolean" && wp.weatherKnown) return wp.isWet;
  if (wp.qualiSeed == null) wp.qualiSeed = newRaceSeed();
  const rng = makeRng(wp.qualiSeed);
  const isWet = typeof wp.isWet === "boolean" ? wp.isWet : decideRaceWeather(round, null, getRaceRules(s), rng);
  wp.isWet = isWet;
  wp.weatherKnown = true;
  if (wp.weekendContext) wp.weekendContext.isWet = isWet;
  if (s.raceWeekend && s.raceWeekend.round === s.season.round) {
    try { s.raceWeekend.weather = getWeekendWeather(s, round); } catch { /* keep forecast */ }
  }
  return isWet;
}

/**
 * Sessions wait while the player still has to nominate a replacement for an
 * absent driver (game/driverAvailability.js), and FP1 waits for a rookie when
 * the rookie requirement can't be put off any longer (game/rookieFp1.js).
 */
export function lineupBlock(s, ctx, sessionId) {
  const roundNo = ctx.round?.round;
  if (roundNo != null && pendingPlayerAbsence(s, roundNo)) return "absence";
  if (sessionId === "FP1" && roundNo != null && !playerFp1Check(s, roundNo).ok) return "rookie";
  return null;
}

/**
 * Stand-ins and FP1 rookies arrive after the weekend's form was rolled: give
 * every driver in the cars a weekend context entry before a session uses it.
 */
export function ensureContextDrivers(s, ctx) {
  const wc = ctx.wp?.weekendContext;
  if (!wc || !wc.drivers) return false;
  const missing = (ctx.teams || []).map((t) => {
    const list = (t.drivers || []).filter((d) => d?.name && !wc.drivers[d.name]);
    return list.length ? withDrivers(t, list) : null;
  }).filter(Boolean);
  if (!missing.length) return false;
  const extra = generateWeekendContext(missing, ctx.round, s.raceHistory || [], s);
  Object.assign(wc.drivers, extra.drivers || {});
  return true;
}

/** Freeze the setup when the format's parc fermé session starts. */
function maybeParcFerme(s, ctx) {
  if (isParcFerme(ctx.wp)) {
    refreshPlayerSetupInContext(ctx.wp.weekendContext, ctx.round, s);
    lockWeekendSetup(s);
  }
}

// ─── Practice ────────────────────────────────────────────────────────────────

/**
 * Start a practice session with the player's programmes (driver → programme id).
 * Returns the full session (laps for playback), or null if it can't start.
 */
export function beginPractice(s, ctx, sessionId, programmes = {}) {
  const { wp, round, teams } = ctx;
  const existing = sessionRecord(wp, sessionId);
  if (existing?.status === "in_progress" && existing.live) return existing.live;
  if (lineupBlock(s, ctx, sessionId)) return null;
  if (!startSession(wp, sessionId)) return null;
  ensureContextDrivers(s, ctx);
  const isWet = decideWeekendWeather(s, ctx);
  refreshPlayerSetupInContext(wp.weekendContext, round, s);
  const result = simulatePracticeSession({
    teams, track: round, sessionId, formatId: wp.format, weekendContext: wp.weekendContext,
    isWet, seed: seedFor(wp, sessionId), programmes, appState: s,
  });
  // The full session is kept only while it runs (so a refresh resumes it); finish() swaps in the compact result.
  updateSession(wp, sessionId, { programmes, live: result });
  return result;
}

/** The running practice session's full data, if any. */
export function practiceLive(wp, sessionId) {
  const rec = sessionRecord(wp, sessionId);
  return rec?.status === "in_progress" ? rec.live || null : null;
}

/**
 * Finish practice: car XP, the setup-lab test runs the programmes produced,
 * then the compact classification goes into the save.
 */
export function finishPractice(s, ctx, sessionId) {
  const { wp, round } = ctx;
  const rec = sessionRecord(wp, sessionId);
  if (!rec || rec.status !== "in_progress" || !rec.live) return null;
  const result = rec.live;
  const xp = practiceXpFor(wp.format, sessionId);
  if (xp) gainTeamCarXP(s.team, xp);

  // Setup work: setup / long-run / tyre programmes give the setup lab test runs
  const setupRuns = [];
  const rng = makeRng(seedFor(wp, `${sessionId}:lab`));
  if (!isParcFerme(wp)) {
    ensureWeekendSetup(s, s.team, round);
    result.drivers.filter((d) => d.isPlayer && d.setupRuns > 0).forEach((d) => {
      const driver = ctx.teams[0].drivers.find((x) => x.name === d.name);
      for (let i = 0; i < d.setupRuns && getRunsRemaining(s) > 0; i++) {
        const r = runPracticeTest(s, s.team, round, driver, rng);
        if (r.ok) setupRuns.push(r.run);
      }
    });
  }
  refreshPlayerSetupInContext(wp.weekendContext, round, s);
  const compact = compactPractice(result);
  compact.setupRuns = setupRuns;
  compact.carXp = xp;
  completeSession(wp, sessionId, compact, { live: undefined });
  // Rookie FP1 outings count once the session is done (ctx.baseTeams: who they stood in for)
  if (sessionId === "FP1") compact.rookies = recordFp1Appearances(s, round.round, ctx.baseTeams || ctx.teams);
  return compact;
}

// ─── Qualifying (Q and SQ) ───────────────────────────────────────────────────

export function beginQualifying(s, ctx, sessionId) {
  const { wp } = ctx;
  const rec = sessionRecord(wp, sessionId);
  if (rec?.status === "in_progress") return rec;
  if (lineupBlock(s, ctx, sessionId)) return null;
  if (!startSession(wp, sessionId)) return null;
  ensureContextDrivers(s, ctx);
  decideWeekendWeather(s, ctx);
  maybeParcFerme(s, ctx);
  // Every car's sets are tracked through the session, so AI teams have to manage tyres too
  const drivers = ctx.teams.flatMap((t) => t.drivers.map((d) => d.name));
  updateSession(wp, sessionId, {
    stageIndex: 0,
    stages: [],
    pendingStage: false,
    tyreSets: Object.fromEntries(drivers.map((n) => [n, initialTyreSets(sessionId)])),
  });
  return sessionRecord(wp, sessionId);
}

/** Drivers still running in the current stage. */
export function stageEntrants(ctx, rec) {
  const all = ctx.teams.flatMap((t) => t.drivers.map((d) => d.name));
  const prev = rec?.stages?.[rec.stageIndex - 1];
  return prev ? prev.advancing : all;
}

/** Plan the current stage (deterministic; safe to call on every render). */
export function planQualiStage(s, ctx, sessionId) {
  const { wp, round, teams } = ctx;
  const rec = sessionRecord(wp, sessionId);
  if (!rec || rec.status !== "in_progress") return null;
  return planStage({
    teams, track: round, sessionId, stageIndex: rec.stageIndex, entrants: stageEntrants(ctx, rec),
    weekendContext: wp.weekendContext, isWet: Boolean(wp.isWet), seed: seedFor(wp, sessionId), appState: s,
    tyreSets: rec.pendingStage ? rec.stageInput?.tyreStart || rec.tyreSets : rec.tyreSets,
  });
}

/**
 * Run the stage from its saved inputs (plans, the player's decisions so far,
 * tyre sets at the stage start) and store it. The same inputs give the same
 * stage, so a decision replays everything before it unchanged.
 */
function storeStage(s, ctx, sessionId, input) {
  const { wp } = ctx;
  const rec = sessionRecord(wp, sessionId);
  updateSession(wp, sessionId, { stageInput: input });
  const planned = planQualiStage(s, ctx, sessionId);
  const result = runStage(planned, input.plans, input.tyreStart, input.decisions);
  const stages = [...(rec.stages || [])];
  stages[rec.stageIndex] = { ...compactStage(result), fieldSize: planned.fieldSize };
  updateSession(wp, sessionId, { stages, pendingStage: true, tyreSets: result.tyreSets, stageInput: input });
  return stages[rec.stageIndex];
}

/** Run the current stage with the player's plans. Stored until confirmed. */
export function runQualiStage(s, ctx, sessionId, playerPlans = {}) {
  const { wp } = ctx;
  const rec = sessionRecord(wp, sessionId);
  if (!rec || rec.status !== "in_progress") return null;
  if (rec.pendingStage) return rec.stages[rec.stageIndex];
  const input = { plans: JSON.parse(JSON.stringify(playerPlans || {})), decisions: {}, tyreStart: JSON.parse(JSON.stringify(rec.tyreSets || {})) };
  return storeStage(s, ctx, sessionId, input);
}

/**
 * The player's call for one of their cars during the running stage:
 *  - { runIndex, choice: "retry" | "stay" | "plan" } after a failed lap
 *  - { extra: minute } one more run asked for from the garage
 * The stage is replayed with it; laps before the decision don't change.
 * A retry the clock or the tyres can't allow is never granted (the engine
 * falls back to the plan, or ends the car's running).
 */
export function decideQualiRun(s, ctx, sessionId, driverName, decision) {
  const { wp } = ctx;
  const rec = sessionRecord(wp, sessionId);
  if (!rec || rec.status !== "in_progress" || !rec.pendingStage || !rec.stageInput) return null;
  if (!ctx.teams[0].drivers.some((d) => d.name === driverName)) return null;
  const input = JSON.parse(JSON.stringify(rec.stageInput));
  const mine = input.decisions[driverName] || (input.decisions[driverName] = { runs: {}, extras: [] });
  if (decision?.extra != null) {
    if (mine.extras.length >= 2) return rec.stages[rec.stageIndex];
    mine.extras.push(+decision.extra);
  } else if (["retry", "stay", "plan"].includes(decision?.choice) && Number.isInteger(decision.runIndex)) {
    if (mine.runs[decision.runIndex] != null) return rec.stages[rec.stageIndex];
    mine.runs[decision.runIndex] = decision.choice;
  } else return null;
  return storeStage(s, ctx, sessionId, input);
}

/**
 * Confirm the stage classification and move on. After the final stage the
 * grid is built and the session completes.
 * @returns {{ done: boolean, grid?: Array }}
 */
export function confirmQualiStage(s, ctx, sessionId) {
  const { wp, teams } = ctx;
  const rec = sessionRecord(wp, sessionId);
  if (!rec || rec.status !== "in_progress" || !rec.pendingStage) return { done: false };
  const cfg = qualiConfig(sessionId);
  if (rec.stageIndex < cfg.stages.length - 1) {
    updateSession(wp, sessionId, { stageIndex: rec.stageIndex + 1, pendingStage: false, stageInput: undefined });
    return { done: false };
  }
  // Final stage: grid
  const isWet = Boolean(wp.isWet);
  let grid = assembleGrid(rec.stages, teams, isWet);
  // Engine penalties apply to the Grand Prix grid
  if (sessionId === "Q") grid = applyGridPenalties(s, grid);
  const xp = REGULATIONS.qualifying.carXp[sessionId] || 0;
  if (xp) gainTeamCarXP(s.team, xp);
  const classification = grid.map((g, i) => ({
    pos: i + 1, name: g.driver.name, teamName: g.team.name, isPlayer: Boolean(g.team.isPlayerTeam),
    lap: Number.isFinite(g.lap) ? +g.lap.toFixed(3) : null, stage: g.stage, penalty: g.penalty || 0, qualiPos: g.qualiPos || i + 1,
  }));
  const result = { sessionId, isWet, grid: classification, stages: rec.stages, knockout: knockoutPlan(classification.length), carXp: xp };
  if (sessionId === "SQ") wp.sprintGrid = grid;
  else wp.grid = grid;
  completeSession(wp, sessionId, result, { pendingStage: false, stageInput: undefined });
  if (sessionId === "Q") {
    if (wp.weekendContext) wp.weekendContext.isWet = isWet;
    refreshRaceWeekendAfterQualifying(s, { grid, teams, weekendContext: wp.weekendContext });
  }
  return { done: true, grid };
}

// ─── Sprint and Grand Prix ───────────────────────────────────────────────────

export function raceLapsFor(ctx, sessionId) {
  if (sessionId === "SPRINT") return sprintLapsFor(ctx.round, getCircuitIntel(ctx.round)?.lengthKm ?? null);
  return ctx.round.laps;
}

/** Grid for a race session: sprint grid from Sprint Qualifying, Grand Prix grid from Qualifying. */
export function gridFor(wp, sessionId) {
  return sessionId === "SPRINT" ? wp.sprintGrid : wp.grid;
}

export function raceSeedFor(wp, sessionId) {
  if (wp.weekendContext && wp.weekendContext.raceSeed == null) wp.weekendContext.raceSeed = newRaceSeed();
  const base = wp.weekendContext?.raceSeed ?? 0;
  return sessionId === "SPRINT" ? ((base + 1) >>> 0) : base;
}

/**
 * Start a race session. `objective` only matters for the Grand Prix.
 * `strategy` is the confirmed plan from the Race Strategy Room
 * (game/strategy/raceStrategy.js snapshotStrategy). It is frozen into the
 * session record here, once, and the race reads exactly that copy: nothing
 * regenerates or overrides it when the race starts or resumes.
 */
export function beginRace(s, ctx, sessionId, { objective = "points", mode = "quick", strategy = null } = {}) {
  const { wp } = ctx;
  const rec = sessionRecord(wp, sessionId);
  if (rec?.status === "in_progress") return rec;
  if (lineupBlock(s, ctx, sessionId)) return null;
  if (!startSession(wp, sessionId)) return null;
  ensureContextDrivers(s, ctx);
  decideWeekendWeather(s, ctx);
  updateSession(wp, sessionId, {
    seed: raceSeedFor(wp, sessionId), objective, commands: [], lap: 0, mode,
    ...(strategy ? { strategy: JSON.parse(JSON.stringify(strategy)) } : {}),
    standingsBefore: JSON.parse(JSON.stringify(s.standings || { drivers: {}, teams: {} })),
  });
  return sessionRecord(wp, sessionId);
}

/** Build the quick race for a session in progress, replayed to its saved lap. */
export function createRaceSim(s, ctx, sessionId) {
  const { wp, round, teams } = ctx;
  const rec = sessionRecord(wp, sessionId);
  if (!rec || rec.status !== "in_progress") return null;
  const sprint = sessionId === "SPRINT";
  const sim = new QuickRaceSim(
    teams, round, raceLapsFor(ctx, sessionId), gridFor(wp, sessionId),
    sprint ? {} : wp.selectedStrategies, wp.weekendContext, sprint ? "points" : (rec.objective || "points"),
    { seed: rec.seed, sprint, ...(rec.strategy ? { strategy: rec.strategy } : {}) },
  );
  if (rec.lap > 0 || rec.commands?.length) sim.replay(rec.commands || [], rec.lap || 0);
  return sim;
}

/** Save the race's progress (lap reached + command log) so a refresh resumes it. */
export function saveRaceProgress(wp, sessionId, sim) {
  return updateSession(wp, sessionId, { lap: sim.lap, commands: sim.commandLog.slice() });
}

/** Compact classification of a race for the save and the results screen. */
export function compactRace(finishers, replayData, grid, kind) {
  const leader = finishers[0];
  let fastest = null;
  finishers.forEach((f) => (f.lapTimes || []).forEach((t, i) => {
    if (i === 0) return; // standing start
    if (!fastest || t < fastest.time) fastest = { name: f.driver.name, teamName: f.team.name, time: t, lap: i + 1 };
  }));
  return {
    kind,
    laps: replayData?.totalLaps ?? null,
    weather: replayData?.weather ?? null,
    scLaps: replayData?.scLaps || [],
    vscLaps: replayData?.vscLaps || [],
    fastestLap: fastest ? { ...fastest, time: +fastest.time.toFixed(3) } : null,
    classification: finishers.map((f, i) => {
      const g = grid ? grid.findIndex((x) => x.driver?.name === f.driver.name) : -1;
      const best = (f.lapTimes || []).slice(1).reduce((m, t) => Math.min(m, t), Infinity);
      return {
        pos: i + 1,
        name: f.driver.name,
        teamName: f.team.name,
        isPlayer: Boolean(f.isPlayer || f.team?.isPlayerTeam),
        grid: g >= 0 ? g + 1 : null,
        gap: f.retired ? null : +(f.time - leader.time).toFixed(3),
        laps: f.lapTimes?.length ?? null,
        retired: Boolean(f.retired),
        classified: f.retired ? Boolean(f.classified) : true,
        dnfReason: f.dnfReason || null,
        stops: f.stops ?? 0,
        penalty: f.penalty ? "Time penalty" : null,
        stints: (f.stints || []).map((st) => ({ c: st.compound, a: st.startLap, b: st.endLap })),
        bestLap: Number.isFinite(best) ? +best.toFixed(3) : null,
        points: f.retired && !f.classified ? 0 : pointsFor(kind === "sprint" ? "sprint" : "grandPrix", i + 1),
      };
    }),
  };
}

/** Finish the sprint: points, sprint history, compact classification. */
export function finishSprint(s, ctx, sim) {
  const { wp, round } = ctx;
  const rec = sessionRecord(wp, "SPRINT");
  if (!rec || rec.status !== "in_progress") return null;
  const { finishers, replayData } = sim.finish();
  const before = rec.standingsBefore || JSON.parse(JSON.stringify(s.standings));
  s.standings = updateStandings(finishers, s.standings, REGULATIONS.points.sprint);
  recordSprintHistory(round.round, round.name, round.circuit, finishers, s, wp.sprintGrid, replayData.seed);
  const result = compactRace(finishers, replayData, wp.sprintGrid, "sprint");
  result.standingsBefore = before;
  result.standingsAfter = JSON.parse(JSON.stringify(s.standings));
  completeSession(wp, "SPRINT", result, { commands: undefined, standingsBefore: undefined });
  return { result, finishers, replayData };
}

/** Mark the Grand Prix complete in the state machine (points etc. are applied by the weekend screen). */
export function completeGrandPrix(s, ctx, finishers, replayData) {
  const { wp } = ctx;
  if (sessionRecord(wp, "RACE")?.status !== "in_progress") startSession(wp, "RACE");
  const rec = sessionRecord(wp, "RACE");
  const result = compactRace(finishers, replayData, wp.grid, "grandPrix");
  result.standingsBefore = rec?.standingsBefore || null;
  result.standingsAfter = JSON.parse(JSON.stringify(s.standings));
  completeSession(wp, "RACE", result, { commands: undefined, standingsBefore: undefined });
  return result;
}

/**
 * Skip a practice session. A skipped FP1 still happened for the other teams,
 * so their rookie outings count.
 */
export function skipPractice(s, ctx, sessionId) {
  if (sessionId === "FP1" && lineupBlock(s, ctx, sessionId)) return false;
  const ok = skipSession(ctx.wp, sessionId);
  if (ok && sessionId === "FP1") recordFp1Appearances(s, ctx.round.round, ctx.baseTeams || ctx.teams, { onlyAi: true });
  return ok;
}

/** Snapshot of a finished weekend kept for review after the round moves on. */
export function archiveWeekend(s, ctx) {
  const { wp, round } = ctx;
  s.previousWeekend = {
    round: round.round, season: s.season?.year ?? 1, name: round.name, circuit: round.circuit,
    format: formatOf(wp).id,
    sessions: Object.fromEntries(Object.entries(wp.sessions || {}).map(([id, r]) => [id, { status: r.status, skipped: r.skipped, result: r.result || null }])),
  };
}

export { qualiConfig, knockoutPlan };
