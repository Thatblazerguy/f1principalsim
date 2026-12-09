/**
 * sectorModel.js
 * ──────────────
 * Splits a simulated lap time into three sectors. The lap time itself always
 * comes from the pace model; this only decides how it divides up, so the
 * three sectors always add up to the lap.
 *
 * Each circuit gets a fixed sector length split and a character per sector
 * (power, aero or mechanical, weighted by what the circuit demands). A car
 * strong in that area is a little quicker there and slower elsewhere,
 * relative to the field. Small per-sector scatter comes from a separate RNG so
 * splitting a lap never changes the race itself.
 */

import { extractCarFeatures, extractTrackFeatures, getCircuitRecord, hashString, mulberry32 } from "../setup/carSetup.js";

const TRAIT = { power: "power", aero: "aero", mech: "chassis" };
const SECTOR_SWING = 0.3; // seconds between the strongest and weakest car in a sector of that character

/**
 * @param {object} track calendar round
 * @param {Array}  teams all teams (to find the field average)
 */
export function makeSectorModel(track, teams = []) {
  const key = `${track?.circuit || track?.name || "circuit"}`;
  const rng = mulberry32(hashString(`sectors:${key}`));
  const a = 0.29 + rng() * 0.08;
  const b = 0.31 + rng() * 0.08;
  const weights = [a, b, 1 - a - b];

  const tf = extractTrackFeatures(getCircuitRecord(track));
  const demand = { power: 0.4 + tf.engine * 0.6, aero: 0.4 + tf.downforce * 0.6, mech: 0.4 + tf.mech * 0.6 };
  const order = ["power", "aero", "mech"];
  const shift = hashString(`sector-types:${key}`) % 3;
  const types = [0, 1, 2].map((i) => order[(i + shift) % 3]);

  const feats = new Map();
  (teams || []).forEach((t) => feats.set(t.name, extractCarFeatures(t)));
  const mean = (k) => {
    const vals = [...feats.values()].map((f) => f[k]);
    return vals.length ? vals.reduce((s, v) => s + v, 0) / vals.length : 0.6;
  };
  const fieldMean = { power: mean("power"), aero: mean("aero"), chassis: mean("chassis") };

  /** Seconds each sector gains (negative) or loses for this team, summing to zero. */
  function sectorBias(team) {
    const f = feats.get(team?.name) || extractCarFeatures(team);
    const raw = types.map((type) => -(f[TRAIT[type]] - fieldMean[TRAIT[type]]) * SECTOR_SWING * 2 * demand[type]);
    const avg = raw.reduce((s, v) => s + v, 0) / 3;
    return raw.map((v) => v - avg);
  }

  /** Split one lap. `scatterRng` must be a separate RNG from the race's. */
  function split(lapTime, team, scatterRng = null, scatter = 0.04) {
    const bias = sectorBias(team);
    const noise = [0, 1, 2].map(() => (scatterRng ? (scatterRng() - 0.5) * 2 * scatter : 0));
    const nAvg = noise.reduce((s, v) => s + v, 0) / 3;
    return weights.map((w, i) => lapTime * w + bias[i] + noise[i] - nAvg);
  }

  return { weights, types, split, sectorBias };
}

export const SECTOR_LABEL = { power: "Power", aero: "High-speed", mech: "Low-speed" };
