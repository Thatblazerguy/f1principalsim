/**
 * circuitIntel.js
 * ───────────────
 * Circuit-specific strategy intelligence from the historical lap dataset
 * (strategy_ml/race_intel/circuit_stats.py → data/circuitStrategyStats.js).
 *
 * Two outputs per circuit:
 *
 *   evidence     what actually happened there (stint lengths, degradation,
 *                pit-lane loss, stop counts, sequences, safety cars, weather,
 *                undercut success). Raw numbers with their sample sizes.
 *
 *   calibration  what the simulation uses: per-compound wear multipliers,
 *                pit-lane loss and safety-car / VSC rates. Every value is the
 *                circuit's figure relative to the all-circuit average, shrunk
 *                toward 1 by its sample size (empirical Bayes), so two races
 *                of data nudge the game rather than overrule it. The game's
 *                own constants (PIT_LOSS_BASE, the calendar's tyreWear, the
 *                0.28 safety-car rate) stay the anchor; the data moves them.
 *
 * Pure: no game state, no randomness. Imported by the pace model, so it must
 * not import anything that imports paceModel.js.
 */

import { CIRCUIT_STRATEGY_STATS } from "../../data/circuitStrategyStats.js";

const STATS = CIRCUIT_STRATEGY_STATS || null;
const DRY = ["Soft", "Medium", "Hard"];

/** Calendar circuit / race name keywords → event name in the lap dataset. */
const EVENT_KEYS = [
  ["bahrain", "Sakhir"], ["sakhir", "Sakhir"],
  ["jeddah", "Jeddah"], ["saudi", "Jeddah"],
  ["albert park", "Melbourne"], ["australia", "Melbourne"], ["melbourne", "Melbourne"],
  ["suzuka", "Suzuka"], ["japan", "Suzuka"],
  ["shanghai", "Shanghai"], ["chinese", "Shanghai"],
  ["miami", "Miami"],
  ["imola", "Imola"], ["emilia", "Imola"],
  ["monaco", "Monte Carlo"],
  ["gilles villeneuve", "Montreal"], ["canad", "Montreal"],
  ["catalunya", "Catalunya"], ["barcelona", "Catalunya"],
  ["red bull ring", "Spielberg"], ["austria", "Spielberg"],
  ["silverstone", "Silverstone"], ["british", "Silverstone"],
  ["hungaroring", "Hungaroring"], ["hungar", "Hungaroring"],
  ["francorchamps", "Spa-Francorchamps"], ["belgian", "Spa-Francorchamps"],
  ["zandvoort", "Zandvoort"], ["dutch", "Zandvoort"],
  ["monza", "Monza"], ["italian", "Monza"],
  ["baku", "Baku"], ["azerbaijan", "Baku"],
  ["marina bay", "Singapore"], ["singapore", "Singapore"],
  ["circuit of the americas", "Austin"], ["united states", "Austin"],
  ["hermanos", "Mexico City"], ["mexic", "Mexico City"],
  ["carlos pace", "Interlagos"], ["interlagos", "Interlagos"], ["paulo", "Interlagos"],
  ["las vegas", "Las Vegas"],
  ["lusail", "Lusail"], ["qatar", "Lusail"],
  ["yas marina", "Yas Marina Circuit"], ["abu dhabi", "Yas Marina Circuit"],
];

// Shrinkage strengths: pseudo-observations of the all-circuit average
const K_LIFE = 25;   // stints
const K_DEG = 30;    // stints with a fitted slope
const K_PIT = 15;    // green-flag stops
const K_SC = 3;      // races
const K_UNDERCUT = 8; // attempts

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const fin = (v) => typeof v === "number" && Number.isFinite(v);

/** Shrink a ratio toward 1 in log space: weight n / (n + k). */
function shrinkRatio(ratio, n, k, lo = 0.4, hi = 2.5) {
  if (!fin(ratio) || ratio <= 0 || !n) return { value: 1, weight: 0 };
  const w = n / (n + k);
  return { value: Math.exp(w * Math.log(clamp(ratio, lo, hi))), weight: w };
}

/** Shrink a rate toward the prior with `k` pseudo-observations. */
const shrinkRate = (hits, n, prior, k) => (hits + prior * k) / (n + k);

const cache = new Map();

/** Dataset event for a calendar track (or null). */
export function matchCircuitEvent(track) {
  if (!STATS?.events) return null;
  const find = (hay) => {
    if (!hay.trim()) return null;
    for (const [key, ev] of EVENT_KEYS) if (hay.includes(key) && STATS.events[ev]) return ev;
    return null;
  };
  // The circuit name decides first. The race name is only a fallback for the
  // current calendar: a returning venue's race name ("Japanese Grand Prix
  // (Fuji)", "Australian Grand Prix (Adelaide)") names the country, not the
  // circuit the lap data came from.
  return find(String(track?.circuit || "").toLowerCase())
    || (track?.classic ? null : find(String(track?.name || "").toLowerCase()));
}

export function circuitStatsSource() {
  return STATS ? { ...STATS.source, builtAt: STATS.builtAt } : null;
}

/**
 * Calibration + evidence for one track. Always returns an object; when the
 * circuit has no history (or the export is missing) every calibration value
 * is neutral and `historical` is false.
 */
export function getCircuitIntel(track) {
  const key = `${track?.circuit || ""}|${track?.name || ""}`;
  if (cache.has(key)) return cache.get(key);
  const out = buildIntel(track);
  cache.set(key, out);
  return out;
}

function buildIntel(track) {
  const event = matchCircuitEvent(track);
  const g = STATS?.global || null;
  const e = event ? STATS.events[event] : null;

  // ── Per-compound wear ────────────────────────────────────────────────────
  // Wear here vs the all-circuit average from two signals: how fast lap time
  // fell away per lap of tyre age (degradation slope) and how long stints
  // actually ran (85th percentile). Shorter stints and steeper slopes both
  // mean more wear. Half of the circuit's overall level is applied on top of
  // the calendar's tyreWear (which already encodes the overall level); the
  // relative spread between compounds is applied in full.
  // A compound with little data here takes the circuit's overall level rather
  // than looking "average" (which would make it look good next to the others).
  const raw = {};
  const weight = {};
  const parts = {};
  DRY.forEach((c) => {
    const ce = e?.compounds?.[c];
    const life = shrinkRatio(ce?.lifeVsAvg, ce?.stints || 0, K_LIFE);
    const deg = shrinkRatio(ce?.degVsAvg, ce?.degStints || 0, K_DEG);
    parts[c] = { life: life.value, deg: deg.value, lifeWeight: life.weight, degWeight: deg.weight };
    // Both signals are already shrunk toward 1, so raw is ~0 where there is no data
    raw[c] = 0.5 * Math.log(deg.value) - 0.5 * Math.log(life.value);
    weight[c] = (life.weight + deg.weight) / 2;
  });
  // Circuit level: mean of the compounds that have real evidence here
  const informed = DRY.filter((c) => weight[c] > 0.1);
  const level = informed.length ? informed.reduce((s, c) => s + raw[c], 0) / informed.length : 0;
  const compoundWear = {};
  DRY.forEach((c) => {
    const filled = raw[c] + (1 - weight[c]) * level;
    compoundWear[c] = round(clamp(Math.exp(filled - 0.5 * level), 0.75, 1.3), 3);
  });
  const wearLevel = round(Math.exp(level), 3);

  // ── Pit lane ─────────────────────────────────────────────────────────────
  const pitRatio = shrinkRatio(e && g ? e.pitLoss?.median / g.pitLoss : null, e?.pitLoss?.n || 0, K_PIT, 0.6, 1.6);
  const pitLossMult = round(clamp(pitRatio.value, 0.8, 1.3), 3);

  // ── Safety car / VSC ─────────────────────────────────────────────────────
  const n = e?.neutralisation?.races || 0;
  const scRate = g ? shrinkRate(e?.neutralisation?.scRaces || 0, n, g.scRaceRate, K_SC) : null;
  const vscRate = g ? shrinkRate(e?.neutralisation?.vscRaces || 0, n, g.vscRaceRate, K_SC) : null;
  const scMult = g && g.scRaceRate ? round(clamp(scRate / g.scRaceRate, 0.4, 2.2), 3) : 1;
  const vscMult = g && g.vscRaceRate ? round(clamp(vscRate / g.vscRaceRate, 0.4, 2.2), 3) : 1;

  // ── Undercut ─────────────────────────────────────────────────────────────
  const uc = e?.undercut;
  const undercut = g?.undercutSuccess != null
    ? round(shrinkRate((uc?.successRate || 0) * (uc?.attempts || 0), uc?.attempts || 0, g.undercutSuccess, K_UNDERCUT), 3)
    : null;

  return {
    event,
    historical: Boolean(e),
    years: e?.years || [],
    races: e?.races || 0,
    calibration: {
      compoundWear,
      wearLevel,
      wearParts: parts,
      pitLossMult,
      pitLossWeight: round(pitRatio.weight, 2),
      scMult,
      vscMult,
      scRate: scRate != null ? round(scRate, 3) : null,
      vscRate: vscRate != null ? round(vscRate, 3) : null,
      undercutSuccess: undercut,
    },
    evidence: e,
    global: g,
  };
}

function round(v, d = 2) {
  const f = 10 ** d;
  return Math.round(v * f) / f;
}

/** Human label for the data behind this circuit, e.g. "Sakhir 2023–2024 (2 races)". */
export function evidenceLabel(intel) {
  if (!intel?.historical) return "No race history for this circuit: all-circuit averages";
  const ys = intel.years;
  const span = ys.length > 1 ? `${ys[0]}–${ys[ys.length - 1]}` : `${ys[0]}`;
  return `${intel.event} ${span} (${intel.races} race${intel.races === 1 ? "" : "s"})`;
}
