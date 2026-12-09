/**
 * conditions.js
 * ─────────────
 * Per-session track conditions from the weekend forecast
 * (state.raceWeekend.weather, utils/raceObjectives.js getWeekendWeather):
 * air and track temperature by time of day, and track grip (rubber) that
 * builds through the weekend and within each session (regulations.js).
 */

import { REGULATIONS, sessionGrip } from "./regulations.js";

/** [air, track] °C offsets from the forecast by session time of day. */
const TEMP_OFFSET = {
  FP1: [1, 3], FP2: [-1, -4], FP3: [0, 1], SQ: [-1, -3], SPRINT: [1, 2], Q: [-1, -2], RACE: [0, 0],
};

export function sessionConditions(weather, sessionId, isWet = false) {
  const [da, dt] = TEMP_OFFSET[sessionId] || [0, 0];
  const air = Math.round((weather?.airTemperature ?? 24) + da);
  const track = Math.round((weather?.trackTemperature ?? 34) + dt);
  const grip0 = sessionGrip(sessionId);
  const grip1 = gripAt(grip0, 1);
  return {
    air,
    track,
    isWet: Boolean(isWet),
    label: isWet ? "Wet" : track >= 45 ? "Hot, dry" : track <= 25 ? "Cool, dry" : "Dry",
    gripStart: grip0,
    gripEnd: grip1,
  };
}

/** Grip at a point through a session (0 = start, 1 = chequered flag). */
export function gripAt(startGrip, progress, gain = REGULATIONS.trackEvolution.inSessionGain) {
  const p = Math.max(0, Math.min(1, progress));
  return startGrip + (1 - startGrip) * gain * p;
}

/** Seconds per lap lost to green track at a given grip level. */
export function gripPenalty(grip) {
  return (1 - grip) * REGULATIONS.trackEvolution.secondsAtZeroGrip;
}
