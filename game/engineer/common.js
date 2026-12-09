/**
 * common.js: shared helpers for the race strategy & engineering assistant.
 *
 * Every number the assistant shows carries a `basis` so the UI can say where it
 * came from:
 *   "sim"       read straight from the running simulation (gaps, tyre age,
 *               lap times, stops, positions, safety-car state)
 *   "model"     the game's own pace model applied to known attributes
 *               (expected lap times, tyre life, stint arithmetic)
 *   "estimate"  an inference the simulation does not model directly
 *               (rival intent, stops remaining, corner-type splits)
 */

import { DRY_COMPOUNDS } from "../paceModel.js";

export const BASIS = { sim: "sim", model: "model", estimate: "estimate", history: "history" };
export const BASIS_LABEL = { sim: "Simulated", model: "Pace model", estimate: "Estimate", history: "Race history" };

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
export const lastName = (n) => String(n || "").split(" ").pop();
export const carCode = (n) => lastName(n).normalize("NFD").replace(/[̀-ͯ]/g, "").slice(0, 3).toUpperCase();
export const round1 = (v) => Math.round(v * 10) / 10;
export const round2 = (v) => Math.round(v * 100) / 100;
export const sgn = (v, d = 2) => `${v > 0 ? "+" : v < 0 ? "−" : "±"}${Math.abs(v).toFixed(d)}`;
export const plural = (n, one, many = `${one}s`) => `${n} ${Math.abs(n) === 1 ? one : many}`;
export const lapsText = (n) => plural(Math.max(0, Math.round(n)), "lap");
export const fact = (label, value, basis = BASIS.sim) => ({ label, value, basis });

/** True when the car still owes the two-dry-compound rule. */
export const owesCompound = (usedCompounds, isWet) =>
  !isWet && new Set((usedCompounds || []).filter((c) => DRY_COMPOUNDS.includes(c))).size < 2;

/**
 * Confidence in a recommendation, 0–1, from how decisive the numbers are.
 *   margin   seconds (or equivalent) separating the recommended option from the next best
 *   noise    expected random spread over the horizon in seconds
 *   basis    where the deciding numbers come from (estimates are less certain)
 *   horizon  laps until the decision plays out
 *   agree    whether an independent check (strategy model / rollouts) agrees: true, false or null
 */
export function confidenceFrom({ margin = 0, noise = 0.6, basis = BASIS.model, horizon = 3, agree = null } = {}) {
  const z = Math.max(0, margin) / Math.max(0.25, noise);
  let v = 0.32 + 0.5 * Math.tanh(z / 1.4);
  if (basis === BASIS.estimate) v -= 0.1;
  else if (basis === BASIS.model) v -= 0.03;
  v -= Math.min(0.15, Math.max(0, horizon) * 0.01);
  if (agree === true) v += 0.08;
  if (agree === false) v -= 0.12;
  const value = round2(clamp(v, 0.15, 0.9));
  return { value, label: confidenceLabel(value) };
}

export const confidenceLabel = (v) => (v >= 0.68 ? "High" : v >= 0.45 ? "Medium" : "Low");

/** Least-squares slope of y over x (null with fewer than `min` points). */
export function slope(points, min = 3) {
  if (!points || points.length < min) return null;
  const n = points.length;
  const mx = points.reduce((s, p) => s + p.x, 0) / n;
  const my = points.reduce((s, p) => s + p.y, 0) / n;
  let num = 0;
  let den = 0;
  points.forEach((p) => { num += (p.x - mx) * (p.y - my); den += (p.x - mx) ** 2; });
  return den > 0 ? num / den : null;
}

export const median = (xs) => {
  const a = (xs || []).filter(Number.isFinite).slice().sort((p, q) => p - q);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};

export const mean = (xs) => {
  const a = (xs || []).filter(Number.isFinite);
  return a.length ? a.reduce((s, v) => s + v, 0) / a.length : null;
};

/** Team name aliases the player might type ("merc", "red bull", "rb"). */
const TEAM_ALIASES = {
  mercedes: ["merc", "mercedes", "silver arrows"],
  ferrari: ["ferrari", "scuderia", "maranello"],
  mclaren: ["mclaren", "papaya", "woking"],
  "red bull racing": ["red bull", "redbull", "rbr", "milton keynes"],
  haas: ["haas"],
  alpine: ["alpine", "enstone"],
  "racing bulls": ["racing bulls", "vcarb", "rb f1", "faenza", "visa cash app"],
  williams: ["williams", "grove"],
  audi: ["audi", "sauber", "hinwil"],
  cadillac: ["cadillac"],
  "aston martin": ["aston", "aston martin", "amr"],
};

/** Find a team (from `teams`) named in free text, by name, alias or one of its drivers. */
export function findTeamInText(text, teams) {
  const t = ` ${String(text || "").toLowerCase()} `;
  let best = null;
  for (const team of teams || []) {
    const name = String(team.name || "").toLowerCase();
    const aliases = [name, ...(TEAM_ALIASES[name] || [])];
    for (const a of aliases) {
      if (a && t.includes(a) && (!best || a.length > best.len)) best = { team, len: a.length };
    }
    for (const d of team.drivers || []) {
      const ln = lastName(d.name).toLowerCase();
      if (ln.length > 2 && new RegExp(`\\b${ln}\\b`).test(t) && (!best || ln.length > best.len)) best = { team, driver: d, len: ln.length };
    }
  }
  return best ? { team: best.team, driver: best.driver || null } : null;
}
