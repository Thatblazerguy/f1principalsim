/**
 * autoWeekend.js
 * ──────────────
 * Run race weekends without the player at the pit wall, for "skip to this
 * race" on the calendar. Nothing here is a shortcut: every session goes
 * through the same engines the weekend screen drives (game/weekend/
 * sessionRunner.js), the days between rounds go through the same daily tick
 * (utils/seasonSimulation.js), and the Grand Prix result is applied by the
 * same function as a race watched live (game/weekend/grandPrixFinish.js).
 *
 * The player's calls are made the way the AI makes its own: AI practice
 * programmes, the qualifying engine's default run plan, the race sim's own
 * strategy, and the weekend's recommended objective. Decisions the weekend
 * would stop for (a stand-in for an absent driver, a forced rookie FP1
 * outing) take the first eligible option, and worn power-unit parts are
 * changed before they get into failure range; all of it is reported back.
 */

/** Wear at which a part is changed before the weekend (failure risk climbs above 70%). */
export const AUTO_PU_WEAR_LIMIT = 60;

import { newRaceSeed } from "../raceEvents.js";
import { ensureTeamState, getActiveDrivers } from "../../utils/teamState.js";
import { ensureSeasonTimeline, getDaysUntilRound } from "../../utils/seasonTimeline.js";
import { ensureFinanceState } from "../../utils/financeSystem.js";
import { simulateSeasonDay } from "../../utils/seasonSimulation.js";
import { generateWeekendContext } from "../../utils/weekendForm.js";
import { generateUnifiedRaceWeekend } from "../../utils/raceObjectives.js";
import { ensureDriverNumbers } from "../driverNumbers.js";
import { rollWeekendAvailability, applyWeekendSubstitutes, pendingPlayerAbsence, substituteOptions, nominateSubstitute } from "../driverAvailability.js";
import { planAiRookies, fp1Teams, forcedSeats, eligibleRookies, setPlayerRookie, playerFp1Check } from "../rookieFp1.js";
import { ensureWeekend, sessionRecord, formatOf } from "./weekendState.js";
import { WEEKEND_FORMATS, sessionDef } from "./regulations.js";
import {
  beginPractice, finishPractice, skipPractice, beginQualifying, runQualiStage, confirmQualiStage,
  beginRace, createRaceSim, finishSprint,
} from "./sessionRunner.js";
import { applyGrandPrixResult, officialClassification } from "./grandPrixFinish.js";
import { COMPONENT_CATALOG, ensureEngineeringState, swapComponent, fitNewComponent } from "../../utils/engineeringSystem.js";

const totalRoundsOf = (s) => Math.min(s.season?.totalRounds || 24, (s.season?.calendar || []).length || 24);
const currentRound = (s) => {
  const cal = s.season?.calendar || [];
  return s.season.round <= totalRoundsOf(s) ? cal.find((r) => r.round === s.season.round) || cal[s.season.round - 1] || null : null;
};

/** Is the current round's race weekend open (race day reached, Grand Prix not run)? */
export function weekendOpen(s) {
  const round = currentRound(s);
  if (!round) return false;
  return getDaysUntilRound(round.round, s.season.currentDay) === 0;
}

/**
 * The weekend context, set up exactly as the weekend screen sets it up when
 * the track opens: availability roll, stand-ins, AI rookie plans, race
 * numbers, the weekend's objectives, form and seeds.
 * @returns {{ round, teams, wp } | null}
 */
export function prepareWeekend(s) {
  ensureTeamState(s.team);
  ensureSeasonTimeline(s);
  ensureFinanceState(s);
  const round = currentRound(s);
  if (!round || !weekendOpen(s)) return null;
  const wp = ensureWeekend(s, round);
  const started = Object.values(wp.sessions || {}).some((r) => r?.status);
  rollWeekendAvailability(s, round.round, { sessionsStarted: started });
  const teams = applyWeekendSubstitutes(s, round.round, [
    { ...s.team, drivers: getActiveDrivers(s.team), isPlayerTeam: true },
    ...s.aiTeams,
  ]);
  if (!wp.sessions?.FP1?.status) planAiRookies(s, round.round, teams);
  const fp1 = fp1Teams(s, round.round, teams);
  const extra = [...teams, ...fp1].flatMap((t) => (t.drivers || []).map((d) => ({ driver: d, team: t.name, isPlayer: t.isPlayerTeam || t.name === s.team?.name })));
  ensureDriverNumbers(s, { extra, autoPlayer: true });
  if (!s.raceWeekend || s.raceWeekend.round !== s.season.round) s.raceWeekend = generateUnifiedRaceWeekend(s.team);
  if (!wp.weekendContext) wp.weekendContext = generateWeekendContext(teams, round, s.raceHistory || [], s);
  if (wp.qualiSeed == null) wp.qualiSeed = newRaceSeed();
  if (wp.weekendContext.raceSeed == null) wp.weekendContext.raceSeed = newRaceSeed();
  return { round, teams, wp };
}

/**
 * The engineer's call before a weekend: any power-unit part at or past the
 * wear limit goes back to the least-worn spare in the pool when one is
 * fresh enough, otherwise a new part is fitted (grid penalty once the
 * season's allocation is used up, applied by qualifying as usual).
 */
export function manageAutoPowerUnits(s, driverNames) {
  const notes = [];
  const eng = ensureEngineeringState(s);
  for (const name of driverNames) {
    const pool = eng.driverPools?.[name];
    if (!pool) continue;
    for (const type of Object.keys(COMPONENT_CATALOG)) {
      const list = pool[type] || [];
      const active = list.find((c) => c.active) || list[0];
      if (!active || active.wear < AUTO_PU_WEAR_LIMIT) continue;
      const spareIdx = list.reduce((best, c, i) => (c !== active && c.wear < AUTO_PU_WEAR_LIMIT - 15 && (best < 0 || c.wear < list[best].wear) ? i : best), -1);
      if (spareIdx >= 0) {
        swapComponent(s, name, type, spareIdx);
        notes.push(`${type} swapped to a spare for ${name}`);
      } else {
        const r = fitNewComponent(s, name, type);
        if (r?.ok) notes.push(`New ${type} for ${name}${r.penalty ? ` (${r.penalty}-place grid penalty)` : ""}`);
      }
    }
  }
  return notes;
}

/** Make the calls the weekend would wait on. Returns notes of what was decided. */
function settleLineupDecisions(s, round) {
  const notes = [];
  const absence = pendingPlayerAbsence(s, round.round);
  if (absence) {
    const pick = substituteOptions(s, absence)[0]?.driver?.name;
    if (pick && nominateSubstitute(s, absence.id, pick).ok) notes.push(`${pick} stood in for ${absence.driver}`);
  }
  if (!s.weekendProgress?.sessions?.FP1?.status && !playerFp1Check(s, round.round).ok) {
    const used = new Set(getActiveDrivers(s.team).map((d) => d.name));
    for (const seat of forcedSeats(s, s.team.name, round.round)) {
      const option = eligibleRookies(s, s.team, { exclude: used, round: round.round })[0];
      if (!option) break;
      if (setPlayerRookie(s, round.round, seat, option.driver.name).ok) {
        used.add(option.driver.name);
        notes.push(`${option.driver.name} ran a rookie FP1 outing`);
      }
    }
  }
  return notes;
}

/** Run (or finish) one session with automatic calls. Returns false if it couldn't run. */
function runSession(s, baseCtx, id) {
  const def = sessionDef(id);
  const ctx = id === "FP1" ? { ...baseCtx, teams: fp1Teams(s, baseCtx.round.round, baseCtx.teams), baseTeams: baseCtx.teams } : baseCtx;
  const rec = sessionRecord(ctx.wp, id);
  if (rec?.status === "completed") return true;

  if (def.kind === "practice") {
    if (rec?.status !== "in_progress" && !beginPractice(s, ctx, id, {})) return Boolean(skipPractice(s, ctx, id));
    return Boolean(finishPractice(s, ctx, id));
  }

  if (def.kind === "qualifying") {
    if (rec?.status !== "in_progress" && !beginQualifying(s, ctx, id)) return false;
    for (let guard = 0; guard < 6; guard++) {
      const cur = sessionRecord(ctx.wp, id);
      if (!cur.pendingStage) runQualiStage(s, ctx, id, {});
      const r = confirmQualiStage(s, ctx, id);
      if (r.done) return true;
    }
    return false;
  }

  // Sprint and Grand Prix
  if (rec?.status !== "in_progress") {
    if (id === "RACE") {
      const objective = s.raceWeekend?.recommendedObjective?.id || "points";
      ctx.wp.selectedObjective = objective;
      const objDef = s.raceWeekend?.objectives?.find((o) => o.id === objective);
      if (objDef) ctx.wp.selectedObjectiveData = { ...objDef, finishDistribution: s.raceWeekend?.finishDistribution };
    }
    if (!beginRace(s, ctx, id, { objective: ctx.wp.selectedObjective || "points", mode: "quick" })) return false;
  }
  const sim = createRaceSim(s, ctx, id);
  if (!sim) return false;
  if (id === "SPRINT") return Boolean(finishSprint(s, ctx, sim));
  const { finishers, replayData } = sim.finish();
  return Boolean(applyGrandPrixResult(s, ctx, officialClassification(finishers), replayData));
}

/**
 * Simulate the open race weekend from wherever it stands to the chequered
 * flag, then apply the Grand Prix.
 * @returns {{ ok, round, notes, error? }}
 */
export function simulateWeekend(s) {
  let ctx = prepareWeekend(s);
  if (!ctx) return { ok: false, error: "No race weekend is open." };
  const round = ctx.round;
  const notes = settleLineupDecisions(s, round);
  if (notes.length) ctx = prepareWeekend(s); // stand-ins change the cars
  // Parts are only changed before the first session runs
  if (!Object.values(ctx.wp.sessions || {}).some((r) => r?.status)) {
    notes.push(...manageAutoPowerUnits(s, ctx.teams[0].drivers.map((d) => d.name)));
  }
  for (const { id } of WEEKEND_FORMATS[formatOf(ctx.wp).id].sessions) {
    if (!runSession(s, ctx, id)) return { ok: false, round, notes, error: `${sessionDef(id).label} at the ${round.name} couldn't be run automatically.` };
  }
  return { ok: true, round, notes };
}

/** Days until the current round's race weekend opens (simulated with the daily tick). */
function advanceToWeekend(s, maxDays = 400) {
  let days = 0;
  while (!weekendOpen(s) && days < maxDays) {
    const res = simulateSeasonDay(s);
    if (!res.advanced) break;
    days++;
  }
  return days;
}

/** Summary of the player's result at a round, from its race record. */
function roundSummary(s, round, notes) {
  const season = s.season?.year || 1;
  const recs = (s.raceHistory || []).filter((r) => r.round === round.round && (r.season ?? 1) === season);
  const rec = recs.find((r) => r.type !== "sprint");
  const sprint = recs.find((r) => r.type === "sprint");
  const winner = rec?.driverResults?.find((d) => d.finishPos === 1) || null;
  const mine = (rec?.driverResults || []).filter((d) => d.team === s.team?.name).map((d) => ({ name: d.name, pos: d.finishPos, retired: d.retired, points: d.points }));
  const sprintPoints = (sprint?.driverResults || []).filter((d) => d.team === s.team?.name).reduce((a, d) => a + (d.points || 0), 0);
  // Points include the sprint on sprint weekends, so the total matches the standings
  return { round: round.round, name: round.name, winner: winner ? { name: winner.name, team: winner.team } : null, mine, sprintPoints, points: mine.reduce((a, d) => a + (d.points || 0), 0) + sprintPoints, notes };
}

/**
 * Simulate every round before `targetRound` and arrive on its race weekend.
 * `targetRound` past the last round simulates the rest of the season.
 * Yields to the browser between rounds so progress can be shown.
 *
 * @param {object} s
 * @param {number} targetRound
 * @param {{ onRound?: (summary, done, total) => void, shouldStop?: () => boolean }} [opts]
 * @returns {Promise<{ ok, results, stoppedAt?, error? }>}
 */
export async function skipToRound(s, targetRound, { onRound, shouldStop } = {}) {
  const total = totalRoundsOf(s);
  const target = Math.min(targetRound, total + 1);
  const toRun = Math.max(0, target - s.season.round);
  const results = [];
  const tick = () => new Promise((r) => setTimeout(r, 0));

  while (s.season.round < target) {
    if (shouldStop?.()) return { ok: false, results, stoppedAt: s.season.round, error: "Stopped." };
    advanceToWeekend(s);
    if (!weekendOpen(s)) return { ok: false, results, stoppedAt: s.season.round, error: "The calendar couldn't reach the next race weekend." };
    const out = simulateWeekend(s);
    if (!out.ok) return { ok: false, results, stoppedAt: s.season.round, error: out.error };
    const summary = roundSummary(s, out.round, out.notes);
    results.push(summary);
    onRound?.(summary, results.length, toRun);
    await tick();
  }
  // Arrive at the target race weekend (not past the end of the season)
  if (target <= total) advanceToWeekend(s);
  return { ok: true, results };
}
