/**
 * grandPrixFinish.js
 * ──────────────────
 * Everything that happens once a Grand Prix has a final classification:
 * points, best finishes, the race record, driver development, strategy
 * reviews, weekly awards, race finance, the weekend's state machine, car
 * development, the round moving on, season awards and project deliveries.
 *
 * One function for both paths, so a race the player watched on the pit wall
 * and a race simulated from the calendar are processed identically.
 */

import { updateStandings } from "../standings.js";
import { recordRaceHistory } from "../raceHistory.js";
import { processGrandPrixAwards, processSeasonAwards } from "../awards/index.js";
import { processRaceDevelopment } from "../driverDevelopment.js";
import { logDevelopmentEntries } from "../../lib/developmentLog.js";
import { recordStrategyReviews } from "../../lib/strategyLog.js";
import { gainTeamXP, gainTeamCarXP } from "../../utils/teamState.js";
import { processProjectCompletions } from "../../utils/devProjects.js";
import { applyRoundCarDevelopmentAll } from "../../utils/carDevelopment.js";
import { processRaceFinance } from "../../utils/financeSystem.js";
import { completeGrandPrix, archiveWeekend } from "./sessionRunner.js";

/** Season tallies of best finish, wins and podiums (retirements don't count). */
export function updateBestFinishes(s, results) {
  if (!s.bestFinishes) s.bestFinishes = {};
  if (!s.driverWins) s.driverWins = {};
  if (!s.driverPodiums) s.driverPodiums = {};
  results.forEach((entry, idx) => {
    const finishPos = idx + 1;
    const name = entry.driver.name;
    if (entry.retired) return;
    const currentBest = s.bestFinishes[name];
    if (!currentBest || finishPos < currentBest) s.bestFinishes[name] = finishPos;
    if (finishPos === 1) s.driverWins[name] = (s.driverWins[name] || 0) + 1;
    if (finishPos <= 3) s.driverPodiums[name] = (s.driverPodiums[name] || 0) + 1;
  });
}

/** Freeze the sim's finishers into the official classification the pipeline expects. */
export function officialClassification(finishers) {
  const results = finishers.map((f, i) => Object.freeze({ ...f, position: i + 1 }));
  return Object.freeze({ results: Object.freeze(results) });
}

/**
 * Apply a finished Grand Prix to the game. Runs once per round: refuses when
 * the weekend's race is already complete.
 *
 * @param {object} s       game state
 * @param {object} ctx     { round, teams, wp } (game/weekend/sessionRunner.js)
 * @param {object} finalClassification  officialClassification(finishers)
 * @param {object} replayData           from QuickRaceSim.finish()
 * @returns {null | { res, historyRecord, standingsBefore, dotwAward, youngAward, strategyReviews, financeReport }}
 */
export function applyGrandPrixResult(s, ctx, finalClassification, replayData) {
  const { round, wp } = ctx;
  if (!round || wp?.raceComplete) return null;
  const res = finalClassification.results;
  gainTeamXP(s.team, 25);
  gainTeamCarXP(s.team, 20);

  const standingsBefore = JSON.parse(JSON.stringify(s.standings));
  s.standings = updateStandings(res, s.standings);
  updateBestFinishes(s, res);
  recordRaceHistory(round.round, round.name, round.circuit, res, s.standings, s, replayData, wp?.grid);
  const historyRecord = s.raceHistory[s.raceHistory.length - 1];

  const devResult = processRaceDevelopment(s, historyRecord, res);
  if (devResult.processed) logDevelopmentEntries(s, devResult.entries);
  const strategyReviews = recordStrategyReviews(s, wp, res, replayData, round);
  // Driver of the Week + Young Driver of the Week, from one scoring pass (game/awards)
  const { dotw: dotwAward, ydotw: youngAward } = processGrandPrixAwards(s, historyRecord);

  if (wp) {
    wp.raceComplete = true;
    wp.finalClassification = finalClassification;
  }
  const financeReport = processRaceFinance(s, historyRecord, round);
  if (wp) {
    completeGrandPrix(s, ctx, res, replayData);
    archiveWeekend(s, ctx);
  }
  applyRoundCarDevelopmentAll(s);
  s.season.round += 1;
  // After the final Grand Prix: the season awards are judged now, revealed in the offseason ceremony
  try { processSeasonAwards(s); } catch (err) { console.error("Season awards failed", err); }
  // Development projects arrive once their delivery round is reached
  try { processProjectCompletions(s); } catch (err) { console.error("Project completion failed", err); }

  return { res, historyRecord, standingsBefore, dotwAward, youngAward, strategyReviews, financeReport };
}
