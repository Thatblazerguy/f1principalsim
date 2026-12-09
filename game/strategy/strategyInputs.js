/**
 * strategyInputs.js
 * ─────────────────
 * Builds the plain, serialisable inputs the strategy generator needs from the
 * live game: one pace profile per car (car, driver, weekend form, setup,
 * Driver of the Week boost, circuit calibration), the grid, the AI teams'
 * strategy options and the season rules. This is the only part of the
 * pipeline that reads game state; generateStrategies() itself is pure.
 */

import { buildPaceProfile, getOvertakingDifficulty, withAiAggression } from "../paceModel.js";
import { strategies as ROUND_STRATEGIES } from "../../data/strategies.js";
import { getRaceRules, aiStrategyWeights } from "../raceEvents.js";
import { getTrackWetProbability, getDNFPerLap } from "../../utils/raceBalance.js";
import { makeInputs } from "./strategyGenerator.js";

/**
 * Whether the race will be wet: known after qualifying (weather is decided
 * once per weekend), otherwise null with the circuit's rain probability.
 */
export function raceWeatherOutlook(track, weekendContext, appState) {
  const rules = getRaceRules(appState);
  const known = typeof weekendContext?.isWet === "boolean" ? weekendContext.isWet : null;
  const p = rules.weatherEnabled ? getTrackWetProbability(`${track?.name || ""} ${track?.circuit || ""}`) : 0;
  return { isWet: known, rainProbability: known == null ? p : known ? 1 : 0, weatherEnabled: rules.weatherEnabled };
}

/**
 * @param o.appState, o.teams (player team first), o.track, o.totalLaps,
 *        o.driverName, o.grid (qualifying grid entries or null), o.weekendContext,
 *        o.isWet (plan for wet or dry)
 */
export function buildStrategyInputs({ appState, teams, track, totalLaps, driverName, grid = null, weekendContext = null, isWet = false, playerTeamName = null }) {
  const rules = getRaceRules(appState);
  const roundStrats = track?.round ? ROUND_STRATEGIES[track.round] || [] : [];
  const field = [];
  teams.forEach((team) => {
    const isPlayerTeam = Boolean(team.isPlayerTeam) || team.name === playerTeamName;
    const weights = aiStrategyWeights(team, rules);
    const byRank = [1, 2, 3, 4].map((r) => roundStrats.find((s) => s.rank === r));
    const aiOptions = byRank.map((s, i) => (s ? { label: s.label, rank: s.rank, weight: weights[i], risk: s.riskModifier ?? 0 } : null)).filter(Boolean);
    (team.drivers || []).forEach((driver) => {
      let profile = buildPaceProfile({ team, driver, track, isWet, weekendContext, appState });
      if (!isPlayerTeam && rules.aiAggression) profile = withAiAggression(profile, rules);
      let dnfPerLap = 0;
      try { dnfPerLap = getDNFPerLap(team, driver) * rules.failureRate; } catch (_) { /* no reliability data */ }
      field.push({ id: driver.name, team: team.name, profile, aiOptions, dnfPerLap });
    });
  });
  const outlook = raceWeatherOutlook(track, weekendContext, appState);
  return makeInputs({
    track,
    totalLaps,
    driverName,
    field,
    grid: grid?.length ? grid.map((e) => e?.driver?.name).filter(Boolean) : null,
    isWet,
    rainProbability: outlook.rainProbability,
    rules,
    difficulty: getOvertakingDifficulty(track),
  });
}
