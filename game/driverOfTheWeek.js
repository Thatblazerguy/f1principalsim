/**
 * driverOfTheWeek.js
 * ──────────────────
 * Driver of the Week: after every Grand Prix the driver with the most
 * impressive all-round performance is named, and earns a temporary rating
 * boost for the NEXT race weekend only.
 *
 * Scoring (every weight, scale and threshold lives in DOTW_CONFIG):
 *
 *   score = 100 × (0.25·R + 0.25·A + 0.20·B + 0.15·C + 0.08·D + 0.07·E), each in [0, 1]
 *
 *   R. Race result    the one absolute part: points the finishing position
 *                     earns, √(points / 25), so P10 ≈ 0.2, P6 ≈ 0.49, a win = 1
 *                     and outside the points 0. The winner must finish in the
 *                     points (requirePoints) unless nobody eligible did.
 *
 *   A. Expectations   finishing order vs the expected order (car pace rank,
 *                     grid slot, rating vs the field). tanh soft cap; finishing
 *                     where predicted (or worse) scores 0.
 *   B. Dominance      race control: for the winner, the winning margin scaled by
 *                     the share of laps led and discounted when faster rivals
 *                     retired; for anyone, a clean-air pace edge over the best
 *                     rival. Margin and pace are the same advantage measured two
 *                     ways, so the stronger of the two counts, never both. Lap
 *                     consistency nudges it; pace vs the teammate (normal laps
 *                     only) adds a car-neutral part.
 *   C. Racecraft      defensive spells logged by the race simulation (failed
 *                     overtaking attempts by the same attacker): how long they
 *                     lasted, how much quicker the attacker was, and whether the
 *                     place was kept. Plus the quality of on-track passes (how
 *                     unlikely the overtaking model rated each one), so a pass
 *                     on a much slower car is worth little. No attempts, no
 *                     credit: a faster car merely sitting behind earns nothing.
 *   D. Places gained  (grid − finish) / 10, capped, never negative.
 *   E. Conditions     only laps that were genuinely hard (wet, a weather change
 *                     or crossover, safety-car restarts): pace on those laps
 *                     against the car's expected pace and the driver's own
 *                     normal-lap baseline, the teammate gap on those laps
 *                     against the normal-lap gap, and places won in short
 *                     difficult windows. Scaled by how much of the race was
 *                     difficult. Rain alone scores nothing.
 *
 * Double counting is avoided by partitioning the evidence: B's teammate pace
 * uses normal laps, E's uses difficult laps; C counts the difficulty of passes
 * while D counts net places; E ignores difficult windows that span most of the
 * race (A and D already cover the whole-race result). Heavy traffic is covered
 * by C (it is where battles happen), not E.
 *
 * Data: race records from game/raceHistory.js. Lap times, per-lap positions,
 * stints, safety-car windows and weather come from the quick race simulation's
 * replay data; `battle` stats per driver come from its overtaking model
 * (game/raceSimulator.js). Older records without them simply score 0 on the
 * parts that need them; nothing is inferred after the fact.
 *
 * DNF / DSQ / unclassified drivers are not eligible. Sprints never count.
 *
 * Storage: state.driverAwards = { v, history: Award[], boosts: Boost[], … }
 *   Shared with the other awards (game/awards/): every award record carries a
 *   `type` ("dotw" when missing, for older saves). Boosts are kept apart from
 *   driver attributes. A DOTW boost targets one { season, round }; it is active
 *   only while state.season is on that round (the whole weekend: practice,
 *   qualifying, sprint, race), so it applies once and lapses on its own when the
 *   round advances. When several awards' boosts are live the strongest counts,
 *   never the sum (game/awards/awardBoosts.js). Base ratings are never touched.
 */
import { expectedResults } from "./driverDevelopment.js";
import { baseOVR, formModifier } from "./driverRatings.js";
import { roundKey, strongestBoost, boostExpired, weekendsLeft } from "./awards/awardBoosts.js";
import { getRoundRaceDay } from "../utils/seasonCalendar.js";

export const DOTW_CONFIG = {
  /** Category weights. They sum to 1, so the score is out of 100. */
  weights: { result: 0.25, expectations: 0.25, dominance: 0.2, racecraft: 0.15, placesGained: 0.08, conditions: 0.07 },

  /** Race result: points by finishing position (Grand Prix scale). P11 and below score 0. */
  result: { points: [25, 18, 15, 12, 10, 8, 6, 4, 2, 1] },
  /** The award goes to a points finisher; only if no eligible driver scored is everyone considered. */
  requirePoints: true,

  expectations: {
    /** Expected-finish shift per OVR point above/below the field average (places). 0 disables. */
    abilityPlacesPerOvr: 0.1,
    /** Rain makes results noisier, so a given margin over expectation counts for less. */
    wetSpreadMult: 1.2,
    /** Softness of the cap: tanh(delta / (spread × this)). */
    softness: 1.5,
    /** Share of laps that must be wet for the wet spread to apply. */
    wetShare: 0.3,
  },

  dominance: {
    /** Winning margin (s) for ~63% of the margin score; 1 − e^(−margin/scale). */
    marginScale: 12,
    /** Margin score kept with zero laps led (the rest scales with the share led). */
    ledBase: 0.4,
    /** Clean-lap pace edge over the best rival (s/lap) for a full pace score. */
    paceEdgeScale: 0.6,
    /** Most a pace edge alone (without a winning margin) can be worth. */
    paceOnlyCap: 0.75,
    /** A retired/penalised rival this much quicker (s/lap) wipes the margin down to minCompetition. */
    rivalPaceScale: 0.4,
    minCompetition: 0.25,
    /** Race control × (floor + (1 − floor) × consistency). */
    consistencyFloor: 0.85,
    /** Pace edge over the teammate (s/lap, normal laps) for a full teammate score. */
    teammateScale: 0.5,
    controlShare: 0.7,
    teammateShare: 0.3,
  },

  racecraft: {
    /** Spells shorter than this are jostling, not a defence. */
    minAttempts: 3,
    /** Credit per spell: 1 − e^(−(attempts − minAttempts + 1)/scale). */
    attemptScale: 8,
    /** Attacker pace advantage (s/lap) for full credit; credit starts at deficitBase for an equal car. */
    deficitFull: 0.6,
    deficitBase: 0.25,
    /** Credit for holding off a slower attacker. */
    deficitFloor: 0.1,
    /** Credit kept for a long defence that eventually fell. */
    lostSpellCredit: 0.3,
    /** A pass counts for (1 − its probability) − easyPass, so routine passes on slower cars earn nothing
     *  (the places themselves are already counted in A and D). Summed for full credit: passQualityScale. */
    easyPass: 0.4,
    passQualityScale: 1.5,
    lostOnTrackPenalty: 0.03,
    lostOnTrackMaxPenalty: 0.15,
  },

  placesGained: { cap: 10 },

  conditions: {
    /** Difficult laps as a share of the race for full exposure. */
    exposureFull: 0.25,
    /** Laps after a safety car / VSC that count as a restart. */
    restartLaps: 2,
    /** Laps either side of a weather change or crossover that count as changing conditions. */
    transitionLaps: 3,
    /** Track wetness from which a lap counts as wet. */
    wetThreshold: 0.25,
    /** Pace percentile gain over the car's expected rank for a full pace score. */
    pctScale: 0.25,
    /** Teammate gap gain on difficult laps (s/lap) for a full teammate score. */
    teammateScale: 0.4,
    /** Places won inside short difficult windows for a full score. */
    windowScale: 4,
    /** Longer windows are most of the race: A and D already judge them. */
    windowMaxLaps: 10,
    /** Fewest difficult laps a driver needs before their pace there is judged. */
    minLaps: 2,
    paceShare: 0.45,
    teammateShare: 0.3,
    windowShare: 0.25,
  },

  /** Lap comparisons: fewest shared clean laps, and the share trimmed from each end. */
  laps: { minMatched: 8, trim: 0.1 },

  /** No award if the winner's performance score (the score without the race result) is below this. */
  minScore: 5,
  /** OVR points granted. Applied to every rated attribute, which moves OVR by exactly this. */
  boost: 2,
  /** How many following race weekends the boost covers. */
  durationWeekends: 1,
  /** Weekly award records kept in full; older ones are compacted (card data kept, race details dropped). */
  historyLimit: 240,
};

export const DOTW_CATEGORIES = [
  { key: "result", label: "Race result" },
  { key: "expectations", label: "Expectations" },
  { key: "dominance", label: "Race dominance" },
  { key: "racecraft", label: "Racecraft" },
  { key: "placesGained", label: "Places gained" },
  { key: "conditions", label: "Difficult conditions" },
];

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const r1 = (v) => Math.round(v * 10) / 10;
const r2 = (v) => Math.round(v * 100) / 100;
const r3 = (v) => Math.round(v * 1000) / 1000;
const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
/** Saturating 0..1 curve. */
const sat = (x, k) => (k > 0 ? 1 - Math.exp(-Math.max(0, x) / k) : 0);
const mean = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : null);

/** Config overrides merge one level deep, so { racecraft: { attemptScale: 8 } } keeps the rest. */
function mergeConfig(config) {
  const out = { ...DOTW_CONFIG };
  for (const [k, v] of Object.entries(config || {})) {
    const base = DOTW_CONFIG[k];
    out[k] = v && typeof v === "object" && !Array.isArray(v) && base && typeof base === "object" ? { ...base, ...v } : v;
  }
  return out;
}

function trimmedMean(values, trim) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const k = Math.floor(s.length * trim);
  const kept = s.slice(k, s.length - k);
  return mean(kept.length ? kept : s);
}

// ─── State ───────────────────────────────────────────────────────────────────

/**
 * The shared awards store. Safe on every save: missing parts get defaults and
 * existing history (DOTW records from older versions included) is kept as is.
 *   history       award records, all types
 *   boosts        temporary rating boosts (game/awards/awardBoosts.js)
 *   devBoosts     temporary race-development multipliers
 *   weekly        per-Grand Prix DOTW scores for every classified driver (monthly / season awards)
 *   skipped       award ids evaluated with no winner (so they are not re-run every day)
 *   seasons       { [season]: { processed, ids, ceremonySeen } } season-end awards
 *   rewards       { [rewardId]: applied permanent reward } ledger: each applies once
 *   pending       award ids waiting for their announcement pop-up
 *   monthlySince  { season, day } monthly awards start here (older saves never get months awarded retroactively)
 */
export function ensureDriverAwards(state) {
  if (!state) return null;
  let a = state.driverAwards;
  if (!a || typeof a !== "object") a = state.driverAwards = { v: 2, history: [], boosts: [] };
  if (!Array.isArray(a.history)) a.history = [];
  if (!Array.isArray(a.boosts)) a.boosts = [];
  if (!Array.isArray(a.devBoosts)) a.devBoosts = [];
  if (!Array.isArray(a.weekly)) a.weekly = [];
  if (!Array.isArray(a.skipped)) a.skipped = [];
  if (!Array.isArray(a.pending)) a.pending = [];
  if (!a.seasons || typeof a.seasons !== "object") a.seasons = {};
  if (!a.rewards || typeof a.rewards !== "object") a.rewards = {};
  if (!a.monthlySince || typeof a.monthlySince !== "object") {
    a.monthlySince = { season: num(state.season?.year, 1), day: num(state.season?.currentDay, 1) };
  }
  a.v = Math.max(2, num(a.v, 1));
  return a;
}

/** Award type of a record ("dotw" for records from before the shared awards store). */
export const awardTypeOf = (h) => h?.type || "dotw";
const WEEKLY_TYPES = new Set(["dotw", "ydotw"]);

/**
 * Keep the newest `limit` weekly records in full. Older ones lose their race
 * details but keep everything their card needs, so no edition is ever lost.
 */
export function compactAwardHistory(a, limit = DOTW_CONFIG.historyLimit) {
  const weekly = a.history.filter((h) => WEEKLY_TYPES.has(awardTypeOf(h)) && !h.compact)
    .sort((x, y) => roundKey(x.season, x.round) - roundKey(y.season, y.round));
  for (const h of weekly.slice(0, Math.max(0, weekly.length - limit))) {
    delete h.details; delete h.runnersUp; delete h.components; delete h.weights;
    h.compact = true;
  }
}

/** The season clock "now": round for weekend boosts, day for calendar-window boosts. */
export const nowOf = (state) => ({ season: num(state?.season?.year, 1), round: num(state?.season?.round, 1), day: num(state?.season?.currentDay, null) });

/** Race day of a recorded Grand Prix. */
export const raceDayOf = (record) => (num(record?.day, 0) > 0 ? num(record.day, 0) : getRoundRaceDay(record?.round));

/** The weekend after `round` of `season` (rolls into round 1 of the next season). */
export function nextWeekend(state, season, round, steps = 1) {
  const total = num(state?.season?.totalRounds, 0) || (state?.season?.calendar || []).length || 24;
  let s = num(season, 1), r = num(round, 1);
  for (let i = 0; i < steps; i++) {
    r += 1;
    if (r > total) { s += 1; r = 1; }
  }
  return { season: s, round: r };
}

// ─── Race data ───────────────────────────────────────────────────────────────

const inRange = (range, lap) => Array.isArray(range) && range.length === 2 && lap >= range[0] && lap <= range[1];

/** Race-wide lap classification: neutralised, restart, wet, changing-weather and difficult laps. */
function raceContext(record, cfg) {
  const rd = record.replayData || {};
  const results = record.driverResults || [];
  const laps = num(rd.totalLaps, 0) || Math.max(0, ...results.map((r) => (r.lapTimes || []).length));
  const snaps = Array.isArray(rd.snapshots) ? rd.snapshots : [];
  const cc = cfg.conditions;
  const neutral = new Set(), restart = new Set(), wet = new Set(), transition = new Set();

  for (let lap = 1; lap <= laps; lap++) if (inRange(rd.scLaps, lap) || inRange(rd.vscLaps, lap)) neutral.add(lap);
  for (const range of [rd.scLaps, rd.vscLaps]) {
    if (!Array.isArray(range) || range.length !== 2) continue;
    for (let k = 1; k <= cc.restartLaps; k++) {
      const l = range[1] + k;
      if (l <= laps && !neutral.has(l)) restart.add(l);
    }
  }
  const change = rd.weatherChange || null;
  if (change) {
    for (const s of snaps) if (num(s.wetness, 0) >= cc.wetThreshold) wet.add(s.lap);
    for (const pivot of [change.lap, rd.crossoverLap]) {
      if (!Number.isFinite(pivot)) continue;
      for (let l = pivot - cc.transitionLaps; l <= pivot + cc.transitionLaps; l++) if (l >= 1 && l <= laps) transition.add(l);
    }
  } else if (record.weather === "wet") {
    for (let l = 1; l <= laps; l++) wet.add(l);
  }
  const difficult = new Set([...wet, ...transition, ...restart].filter((l) => !neutral.has(l)));
  // Per-lap car lookup from the replay snapshots
  const byLap = new Map(snaps.map((s) => [s.lap, new Map((s.cars || []).map((c) => [c.id, c]))]));
  return { laps, snaps, byLap, neutral, restart, wet, transition, difficult, allWet: laps > 0 && wet.size >= laps, wetShare: laps ? wet.size / laps : 0 };
}

/** One driver's usable laps (green flag, not lap 1, not a pit lap) and stints. */
function lapProfile(r, ctx) {
  const times = r.lapTimes || [];
  const pits = new Set();
  if (Array.isArray(r.stints) && r.stints.length > 1) {
    r.stints.slice(0, -1).forEach((s) => { if (Number.isFinite(s.endLap)) pits.add(s.endLap); });
  } else if (ctx.snaps.length) {
    let prev = 0;
    for (const s of ctx.snaps) {
      const c = ctx.byLap.get(s.lap)?.get(r.name);
      if (c && c.stops > prev) { pits.add(s.lap); prev = c.stops; }
    }
  }
  const usable = new Map();
  times.forEach((t, i) => {
    const lap = i + 1;
    if (lap >= 2 && Number.isFinite(t) && !ctx.neutral.has(lap) && !pits.has(lap)) usable.set(lap, t);
  });
  // Stint boundaries: from the record, or from the pit laps
  let stints = Array.isArray(r.stints) && r.stints.length ? r.stints.map((s) => [s.startLap, s.endLap ?? times.length]) : null;
  if (!stints) {
    stints = [];
    let start = 1;
    [...pits].sort((a, b) => a - b).forEach((p) => { stints.push([start, p]); start = p + 1; });
    stints.push([start, times.length]);
  }
  return { usable, stints, laps: times.length };
}

/**
 * Pace of `a` against `b` over the laps both ran cleanly (optionally filtered):
 * positive delta = `a` quicker, in seconds per lap. Null without enough shared laps.
 */
function pairDelta(a, b, cfg, filter = null, minN = cfg.laps.minMatched) {
  if (!a || !b) return null;
  const d = [];
  for (const [lap, t] of a.usable) {
    if (filter && !filter(lap)) continue;
    const o = b.usable.get(lap);
    if (o != null) d.push(o - t);
  }
  return d.length >= minN ? { delta: trimmedMean(d, cfg.laps.trim), n: d.length } : null;
}

/** Lap-time scatter within stints once tyre wear and fuel (a linear trend) are taken out. */
function stintNoise(p, ctx) {
  let ss = 0, dof = 0;
  for (const [from, to] of p.stints) {
    const pts = [];
    for (let l = from; l <= to; l++) {
      if (!p.usable.has(l)) continue;
      if (ctx.difficult.has(l) && !(ctx.allWet && !ctx.transition.has(l) && !ctx.restart.has(l))) continue;
      pts.push([l, p.usable.get(l)]);
    }
    if (pts.length < 4) continue;
    const mx = mean(pts.map((q) => q[0])), my = mean(pts.map((q) => q[1]));
    let sxy = 0, sxx = 0;
    for (const [x, y] of pts) { sxy += (x - mx) * (y - my); sxx += (x - mx) ** 2; }
    const slope = sxx ? sxy / sxx : 0;
    // Trim the single worst residual (one mistake should not define a stint)
    const res = pts.map(([x, y]) => (y - my - slope * (x - mx)) ** 2).sort((a, b) => a - b);
    const kept = res.length > 6 ? res.slice(0, -1) : res;
    ss += kept.reduce((s, v) => s + v, 0);
    dof += kept.length - 2;
  }
  return dof >= 4 ? Math.sqrt(ss / dof) : null;
}

const raceTimeOf = (r, ctx) => {
  if (r.retired || r.disqualified) return null;
  if (Number.isFinite(r.raceTime)) return r.raceTime;
  const t = r.lapTimes || [];
  return t.length && t.length >= ctx.laps ? t.reduce((s, v) => s + v, 0) : null;
};

// ─── Categories ──────────────────────────────────────────────────────────────

/** C. Racecraft from the simulation's battle log. */
function racecraftOf(battle, cfg) {
  const rc = cfg.racecraft;
  if (!battle) return { value: 0, defence: 0, attack: 0, heldSpells: 0, defendedLaps: 0, toughest: null };
  let spellSum = 0, heldSpells = 0, defendedLaps = 0, toughest = null, toughestV = 0;
  for (const sp of battle.spells || []) {
    const deficit = num(sp.deficit, 0);
    const deficitF = deficit <= 0 ? rc.deficitFloor : clamp(rc.deficitBase + (1 - rc.deficitBase) * (deficit / rc.deficitFull), rc.deficitFloor, 1);
    const attempts = num(sp.attempts, 0);
    if (attempts < rc.minAttempts) continue;
    const v = sat(attempts - rc.minAttempts + 1, rc.attemptScale) * deficitF * (sp.held ? 1 : rc.lostSpellCredit);
    spellSum += v;
    if (sp.held) { heldSpells += 1; defendedLaps += attempts; }
    if (v > toughestV) { toughestV = v; toughest = { by: sp.by, attempts: sp.attempts, from: sp.from, to: sp.to, deficit: r3(deficit), held: !!sp.held }; }
  }
  const defence = clamp(spellSum, 0, 1);
  const hard = Array.isArray(battle.passOdds)
    ? battle.passOdds.reduce((s, p) => s + Math.max(0, 1 - num(p, 1) - rc.easyPass), 0)
    : Math.max(0, num(battle.passQuality, 0) - num(battle.passes, 0) * rc.easyPass);
  const attack = clamp(hard / rc.passQualityScale, 0, 1);
  const penalty = Math.min(rc.lostOnTrackMaxPenalty, num(battle.lostOnTrack, 0) * rc.lostOnTrackPenalty);
  const value = clamp(1 - (1 - defence) * (1 - attack) - penalty, 0, 1);
  return { value, defence, attack, heldSpells, defendedLaps, toughest, passes: num(battle.passes, 0), lostOnTrack: num(battle.lostOnTrack, 0) };
}

/** Rank of one car among `names` at the end of `lap` (0 = grid order). */
function rankAt(ctx, record, lap, name, names) {
  const posOf = (n) => {
    if (lap <= 0) return num(record.driverResults.find((r) => r.name === n)?.gridPos, 99);
    return num(ctx.byLap.get(lap)?.get(n)?.pos, 99);
  };
  const mine = posOf(name);
  return names.filter((n) => posOf(n) < mine).length + 1;
}

/** Contiguous runs of difficult laps. */
function windowsOf(set) {
  const laps = [...set].sort((a, b) => a - b);
  const out = [];
  for (const l of laps) {
    const last = out[out.length - 1];
    if (last && l === last[1] + 1) last[1] = l;
    else out.push([l, l]);
  }
  return out;
}

// ─── Scoring (pure) ──────────────────────────────────────────────────────────

/**
 * Score every driver in a Grand Prix record (game/raceHistory.js).
 * @param record      race record: driverResults (gridPos, finishPos, retired, classified, disqualified,
 *                    lapTimes, raceTime, stints, battle), teamResults (carPerformance), replayData
 * @param ratings     optional { [driverName]: overall } used for the ability adjustment
 * @param config      DOTW_CONFIG overrides
 * @returns {{ candidates: Candidate[], winner: Candidate|null, learned: boolean, context: object|null }}
 */
export function scoreDriverOfTheWeek(record, ratings = {}, config = DOTW_CONFIG) {
  const cfg = mergeConfig(config);
  const results = record?.driverResults || [];
  if (!results.length || record?.type === "sprint") return { candidates: [], winner: null, learned: false, context: null };

  const ctx = raceContext(record, cfg);
  const field = results.length;
  const classified = results.filter((r) => !(r.retired && !r.classified) && !r.disqualified).length || field;
  const teams = [...(record.teamResults || [])].sort((a, b) => num(b.carPerformance, 80) - num(a.carPerformance, 80));
  const carRankOf = (team) => (teams.length > 1 ? Math.max(0, teams.findIndex((t) => t.team === team)) / (teams.length - 1) : 0.5);
  const rated = results.map((r) => num(ratings[r.name], NaN)).filter(Number.isFinite);
  const meanOvr = rated.length ? rated.reduce((s, v) => s + v, 0) / rated.length : null;
  const ex = cfg.expectations;
  const wet = record.weather === "wet" || ctx.wetShare >= ex.wetShare;
  let learned = false;

  // ── A. Expected finishing order ────────────────────────────────────────────
  const scored = results.map((r) => {
    const base = { name: r.name, team: r.team, gridPos: Number.isFinite(r.gridPos) && r.gridPos > 0 ? r.gridPos : null, finishPos: r.finishPos };
    if (r.disqualified) return { ...base, eligible: false, status: "DSQ", score: null };
    if (r.retired) return { ...base, eligible: false, status: r.classified ? "DNF (classified)" : "DNF", score: null };

    const exp = expectedResults(carRankOf(r.team), field, base.gridPos, classified);
    learned = learned || !!exp.learned;
    const grid = base.gridPos ?? Math.round(clamp(exp.grid, 1, field));
    let expected = exp.fromGrid != null ? exp.fromGrid : (grid + exp.finish) / 2;
    const ovr = num(ratings[r.name], NaN);
    if (meanOvr != null && Number.isFinite(ovr) && ex.abilityPlacesPerOvr) expected -= (ovr - meanOvr) * ex.abilityPlacesPerOvr;
    const spread = num(exp.sdFromGrid, num(exp.sdFinish, 3.4)) * (wet ? ex.wetSpreadMult : 1);
    return { ...base, grid, gridEstimated: base.gridPos == null, rawExpected: expected, spread, eligible: true, row: r };
  });
  // The results model is trained on real races, so its raw numbers carry average
  // attrition. Convert them to an expected finishing ORDER across the classified
  // field so that finishing where everyone was predicted scores zero.
  const live = scored.filter((c) => c.eligible).sort((a, b) => a.rawExpected - b.rawExpected);
  live.forEach((c, i) => { c.expectedRank = i + 1; });
  [...live].sort((a, b) => a.finishPos - b.finishPos).forEach((c, i) => { c.finishRank = i + 1; });

  // ── Lap data for the whole field (retired cars are still rivals) ───────────
  const prof = new Map(results.map((r) => [r.name, lapProfile(r, ctx)]));
  const hasLapData = [...prof.values()].some((p) => p.usable.size >= cfg.laps.minMatched);
  const hasBattleData = results.some((r) => r.battle);
  const normalLap = (l) => !ctx.difficult.has(l);
  const difficultLap = (l) => ctx.difficult.has(l);

  // Winner's margin, laps led and the strength of the competition
  const timed = results.filter((r) => raceTimeOf(r, ctx) != null).sort((a, b) => a.finishPos - b.finishPos);
  const winnerRow = results.find((r) => r.finishPos === 1 && !r.retired && !r.disqualified) || null;
  let margin = null;
  if (winnerRow && timed[0] === winnerRow && timed[1]) margin = Math.max(0, raceTimeOf(timed[1], ctx) - raceTimeOf(winnerRow, ctx));
  else if (winnerRow && Number.isFinite(winnerRow.gapBehind)) margin = winnerRow.gapBehind;
  const ledLaps = (name) => ctx.snaps.filter((s) => ctx.byLap.get(s.lap)?.get(name)?.pos === 1).length;

  // Consistency reference: the field's median stint scatter
  const noise = new Map();
  for (const c of live) noise.set(c.name, stintNoise(prof.get(c.name), ctx));
  const noises = [...noise.values()].filter((v) => v != null).sort((a, b) => a - b);
  const medianNoise = noises.length ? noises[Math.floor(noises.length / 2)] : null;

  // Difficult laps: every usable lap time ranked within that lap
  const lapPct = new Map(); // lap → Map(name → percentile 0 = fastest)
  for (const lap of ctx.difficult) {
    const rows = results.map((r) => [r.name, prof.get(r.name).usable.get(lap)]).filter(([, t]) => t != null).sort((a, b) => a[1] - b[1]);
    if (rows.length < 3) continue;
    lapPct.set(lap, new Map(rows.map(([n], i) => [n, i / (rows.length - 1)])));
  }
  // Normal-lap percentiles, for each driver's own baseline (only when difficult laps exist)
  const normalPct = new Map();
  if (ctx.difficult.size) {
    for (let lap = 2; lap <= ctx.laps; lap++) {
      if (ctx.difficult.has(lap) || ctx.neutral.has(lap)) continue;
      const rows = results.map((r) => [r.name, prof.get(r.name).usable.get(lap)]).filter(([, t]) => t != null).sort((a, b) => a[1] - b[1]);
      if (rows.length >= 3) normalPct.set(lap, new Map(rows.map(([n], i) => [n, i / (rows.length - 1)])));
    }
  }
  const windows = windowsOf(ctx.difficult).filter(([a, b]) => b - a + 1 <= cfg.conditions.windowMaxLaps);
  const exposure = ctx.laps ? clamp(ctx.difficult.size / (ctx.laps * cfg.conditions.exposureFull), 0, 1) : 0;

  const dm = cfg.dominance;
  const cc = cfg.conditions;
  const w = cfg.weights;

  const candidates = scored.map((c) => {
    if (!c.eligible) { const { row: _row, ...rest } = c; return rest; }
    const r = c.row;
    const me = prof.get(c.name);
    const mateRow = results.find((x) => x.team === c.team && x.name !== c.name) || null;
    const mate = mateRow ? prof.get(mateRow.name) : null;

    // A. Expectations
    const expectations = clamp(Math.tanh((c.expectedRank - c.finishRank) / (c.spread * ex.softness)), 0, 1);

    // B. Dominance
    let paceEdge = null;
    for (const o of results) {
      if (o.name === c.name) continue;
      const d = pairDelta(me, prof.get(o.name), cfg);
      if (d && (paceEdge == null || d.delta < paceEdge)) paceEdge = d.delta;
    }
    let marginTerm = 0, competition = 1, led = 0;
    if (winnerRow && winnerRow.name === c.name && margin != null) {
      led = ledLaps(c.name);
      const ledFrac = ctx.snaps.length ? led / ctx.snaps.length : 1;
      // Rivals that retired or were penalised: were they quicker? Then the margin flatters
      let rivalFaster = 0;
      for (const o of results) {
        if (o.name === c.name || !(o.retired || o.disqualified || o.penalty)) continue;
        const d = pairDelta(me, prof.get(o.name), cfg);
        if (d && -d.delta > rivalFaster) rivalFaster = -d.delta;
      }
      competition = clamp(1 - rivalFaster / dm.rivalPaceScale, dm.minCompetition, 1);
      marginTerm = sat(margin, dm.marginScale) * (dm.ledBase + (1 - dm.ledBase) * ledFrac) * competition;
    }
    const paceTerm = paceEdge != null ? clamp(paceEdge / dm.paceEdgeScale, 0, 1) * dm.paceOnlyCap : 0;
    const myNoise = noise.get(c.name);
    const consistency = myNoise != null && medianNoise ? clamp(1.5 - myNoise / medianNoise, 0, 1) : null;
    const control = Math.max(marginTerm, paceTerm) * (consistency == null ? 1 : dm.consistencyFloor + (1 - dm.consistencyFloor) * consistency);
    const mateNormal = pairDelta(me, mate, cfg, normalLap);
    const teammateEdge = mateNormal ? clamp(mateNormal.delta / dm.teammateScale, 0, 1) : 0;
    const dominance = clamp(dm.controlShare * control + dm.teammateShare * teammateEdge, 0, 1);

    // C. Racecraft
    const rc = racecraftOf(r.battle, cfg);

    // D. Places gained
    const placesGained = clamp((c.grid - c.finishPos) / cfg.placesGained.cap, 0, 1);

    // E. Difficult conditions
    let conditions = 0, condDetail = null;
    if (exposure > 0) {
      const carRank = carRankOf(c.team);
      const gainOver = (pcts) => {
        const g = [];
        for (const m of pcts.values()) if (m.has(c.name)) g.push(carRank - m.get(c.name));
        return g;
      };
      const dG = gainOver(lapPct);
      const nG = gainOver(normalPct);
      const baseline = nG.length >= cfg.laps.minMatched ? mean(nG) : 0;
      const pace = dG.length >= cc.minLaps ? clamp((mean(dG) - baseline) / cc.pctScale, 0, 1) : 0;
      const mateHard = pairDelta(me, mate, cfg, difficultLap, cc.minLaps);
      const mateBase = mateNormal ? mateNormal.delta : 0;
      const mateGain = mateHard ? clamp((mateHard.delta - mateBase) / cc.teammateScale, 0, 1) : 0;
      let placesWon = 0;
      if (ctx.snaps.length) {
        for (const [a, b] of windows) {
          const alive = results.filter((o) => ctx.byLap.get(b)?.get(o.name) && !ctx.byLap.get(b).get(o.name).retired).map((o) => o.name);
          if (!alive.includes(c.name)) continue;
          placesWon += rankAt(ctx, record, a - 1, c.name, alive) - rankAt(ctx, record, b, c.name, alive);
        }
      }
      const win = clamp(placesWon / cc.windowScale, 0, 1);
      conditions = exposure * clamp(cc.paceShare * pace + cc.teammateShare * mateGain + cc.windowShare * win, 0, 1);
      condDetail = { laps: dG.length, pace: r2(pace), teammate: r2(mateGain), placesWon };
    }

    // R. Race result (absolute)
    const resultPts = num(cfg.result.points[c.finishPos - 1], 0);
    const result = Math.sqrt(clamp(resultPts / cfg.result.points[0], 0, 1));

    const parts = { result, expectations, dominance, racecraft: rc.value, placesGained, conditions };
    const breakdown = {};
    let total = 0;
    for (const { key } of DOTW_CATEGORIES) {
      const pts = 100 * w[key] * parts[key];
      breakdown[key] = r1(pts);
      total += pts;
    }
    const components = Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, r2(v)]));
    return {
      name: c.name, team: c.team, finishPos: c.finishPos, gridPos: c.grid, gridEstimated: c.gridEstimated, eligible: true, status: "Classified",
      expectedPos: r1(c.expectedRank), score: r1(total), components, breakdown,
      // Everything but the race result: what "standing out" is judged on (minScore)
      performance: r1(total - breakdown.result),
      details: {
        margin: winnerRow?.name === c.name && margin != null ? r3(margin) : null,
        gapToWinner: Number.isFinite(r.gapToWinner) ? r.gapToWinner : (winnerRow && raceTimeOf(r, ctx) != null && raceTimeOf(winnerRow, ctx) != null ? r3(raceTimeOf(r, ctx) - raceTimeOf(winnerRow, ctx)) : null),
        gapAhead: Number.isFinite(r.gapAhead) ? r.gapAhead : null,
        gapBehind: Number.isFinite(r.gapBehind) ? r.gapBehind : null,
        lapsLed: led || (ctx.snaps.length ? ledLaps(c.name) : null),
        competition: r2(competition),
        paceEdge: paceEdge != null ? r3(paceEdge) : null,
        teammateEdge: mateNormal ? r3(mateNormal.delta) : null,
        consistency: consistency != null ? r2(consistency) : null,
        defence: r2(rc.defence), attack: r2(rc.attack),
        heldSpells: rc.heldSpells, defendedLaps: rc.defendedLaps, toughestDefence: rc.toughest,
        passes: rc.passes ?? 0, lostOnTrack: rc.lostOnTrack ?? 0,
        conditions: condDetail,
      },
    };
  });

  const byScore = candidates
    .filter((c) => c.eligible)
    .sort((a, b) => b.score - a.score || b.components.expectations - a.components.expectations || a.finishPos - b.finishPos);
  // A points finish is required: points finishers rank ahead of everyone else (waived if none)
  const inPoints = (c) => num(cfg.result.points[c.finishPos - 1], 0) > 0;
  const scorers = cfg.requirePoints ? byScore.filter(inPoints) : byScore;
  const ranked = scorers.length ? [...scorers, ...byScore.filter((c) => !scorers.includes(c))] : byScore;
  const top = ranked[0];
  // Finishing well is not enough on its own: the drive must stand out beyond the result
  const winner = top && top.performance >= cfg.minScore ? top : null;
  return {
    candidates: [...ranked, ...candidates.filter((c) => !c.eligible)],
    winner,
    learned,
    context: { laps: ctx.laps, wet, difficultLaps: ctx.difficult.size, exposure: r2(exposure), hasLapData, hasBattleData },
  };
}

// ─── Awards and boosts ───────────────────────────────────────────────────────

/** Every driver object on a team roster (player and AI, race and reserve), by name. */
export function gameDrivers(state) {
  const teams = [state?.team, ...(state?.aiTeams || [])].filter(Boolean);
  const out = new Map();
  for (const t of teams) {
    for (const d of [...(t.drivers || []), t.reserveDriver].filter(Boolean)) out.set(d.name, d);
  }
  return out;
}

/** Remove rating and growth boosts whose window has passed. */
export function pruneBoosts(state) {
  const a = ensureDriverAwards(state);
  const now = nowOf(state);
  a.boosts = a.boosts.filter((b) => !boostExpired(b, now));
  a.devBoosts = a.devBoosts.filter((b) => !boostExpired(b, now));
  return a.boosts;
}

/**
 * Score every driver in a Grand Prix with the ratings they raced on (base +
 * form + any boost live that weekend). Shared by Driver of the Week and the
 * awards built on its methodology (game/awards/), so a race is scored once.
 */
export function scoreGrandPrix(state, record, config = DOTW_CONFIG) {
  const cfg = mergeConfig(config);
  const season = num(record?.season, num(state?.season?.year, 1));
  const round = num(record?.round, num(state?.season?.round, 1));
  const day = raceDayOf(record);
  const drivers = gameDrivers(state);
  const ratings = {};
  for (const r of record?.driverResults || []) {
    const d = drivers.get(r.name);
    if (d) ratings[r.name] = baseOVR(d) + formModifier(d) + boostAmountAt(state, r.name, season, round, day);
  }
  return { ...scoreDriverOfTheWeek(record, ratings, cfg), ratings, season, round, day, cfg };
}

/**
 * Score a finished Grand Prix and record the award. Idempotent: processing the
 * same season + round again replaces the earlier award and its boost.
 * Call while state.season.round is still the round just raced.
 */
export function processDriverOfTheWeek(state, record, config = DOTW_CONFIG, scored = null) {
  if (!state || !record || record.type === "sprint") return null;
  const a = ensureDriverAwards(state);
  const { candidates, winner, learned, context, season, round, cfg } = scored || scoreGrandPrix(state, record, config);
  const id = `dotw-s${season}-r${round}`;
  const drivers = gameDrivers(state);

  a.history = a.history.filter((h) => h.id !== id);
  a.boosts = a.boosts.filter((b) => b.awardId !== id);
  pruneBoosts(state);
  if (!winner) return null;

  const first = nextWeekend(state, season, round, 1);
  const last = nextWeekend(state, season, round, Math.max(1, cfg.durationWeekends));
  const d = drivers.get(winner.name);
  const award = {
    id, type: "dotw", season, round,
    raceName: record.name || `Round ${round}`,
    circuit: record.circuit || null,
    driver: winner.name,
    team: winner.team,
    gridPos: winner.gridPos,
    gridEstimated: !!winner.gridEstimated,
    expectedPos: winner.expectedPos,
    finishPos: winner.finishPos,
    score: winner.score,
    components: winner.components,
    breakdown: winner.breakdown,
    details: winner.details,
    weights: { ...cfg.weights },
    conditions: { wet: !!context?.wet, difficultLaps: context?.difficultLaps ?? 0 },
    baseOvr: d ? baseOVR(d) : null,
    boost: cfg.boost,
    appliesTo: { season: first.season, round: first.round, lastSeason: last.season, lastRound: last.round, weekends: Math.max(1, cfg.durationWeekends) },
    learnedModel: learned,
    runnersUp: candidates.filter((c) => c.eligible && c.name !== winner.name).slice(0, 3)
      .map((c) => ({ name: c.name, team: c.team, gridPos: c.gridPos, expectedPos: c.expectedPos, finishPos: c.finishPos, score: c.score, breakdown: c.breakdown })),
    day: state.season?.currentDay ?? null,
  };
  a.history.push(award);
  compactAwardHistory(a, cfg.historyLimit);

  a.boosts.push({
    awardId: id, type: "dotw", driver: winner.name, amount: cfg.boost,
    season: first.season, round: first.round,
    lastSeason: last.season, lastRound: last.round,
  });
  return award;
}

function boostAt(state, name, season, round, day = null) {
  return strongestBoost(state?.driverAwards?.boosts, name, { season, round, day });
}
const boostAmountAt = (state, name, season, round, day = null) => num(boostAt(state, name, season, round, day)?.amount, 0);

/**
 * The strongest boost active for this driver on the current weekend, with its
 * award, or null. `type` says which award it comes from.
 */
export function getActiveBoost(state, name) {
  const now = nowOf(state);
  const b = boostAt(state, name, now.season, now.round, now.day);
  if (!b) return null;
  const award = state.driverAwards.history.find((h) => h.id === b.awardId) || null;
  const total = num(state?.season?.totalRounds, 0) || (state?.season?.calendar || []).length || 24;
  const left = weekendsLeft(b, now, total);
  const capped = award?.appliesTo?.weekends ? Math.min(Math.max(1, left), award.appliesTo.weekends) : Math.max(left, b.window === "days" ? 0 : 1);
  return { amount: num(b.amount, 0), type: b.type || awardTypeOf(award), award, weekendsLeft: capped, until: b.window === "days" ? { season: b.season, day: b.toDay } : null };
}

/**
 * Attribute points to add for the current weekend. Used by the race
 * simulation (paceModel, qualifying, practice). 0 when no boost applies.
 */
export function driverBoost(state, name) {
  const now = nowOf(state);
  return boostAmountAt(state, name, now.season, now.round, now.day);
}

/** { base, form, boost, effective } overall for display (rating scale). */
export function effectiveOverall(state, driver) {
  const base = baseOVR(driver);
  const form = formModifier(driver);
  const boost = driverBoost(state, driver?.name);
  return { base, form, boost, effective: base + form + boost };
}

/**
 * Award records, newest first. `type` defaults to Driver of the Week (what
 * every existing caller means); pass a type, a list of types or "all".
 */
export function awardHistory(state, { season = null, driver = null, type = "dotw" } = {}) {
  const list = state?.driverAwards?.history || [];
  const types = type === "all" ? null : new Set(Array.isArray(type) ? type : [type]);
  return list
    .filter((h) => (season == null || h.season === season) && (driver == null || h.driver === driver) && (!types || types.has(awardTypeOf(h))))
    .sort((a, b) => roundKey(b.season, b.round ?? 99) - roundKey(a.season, a.round ?? 99) || num(b.day, 0) - num(a.day, 0));
}

export function awardFor(state, season, round) {
  return (state?.driverAwards?.history || []).find((h) => awardTypeOf(h) === "dotw" && h.season === season && h.round === round) || null;
}
