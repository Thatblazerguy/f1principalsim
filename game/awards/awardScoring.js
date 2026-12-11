/**
 * awardScoring.js
 * ───────────────
 * Eligibility and the scores behind the monthly and season awards. Pure: it
 * reads race records (game/raceHistory.js), driver objects and per-race DOTW
 * scores, and returns ranked candidates with a transparent breakdown.
 *
 * Every per-race input is an existing calculation, not a new one:
 *   dotw        Driver of the Week score (game/driverOfTheWeek.js), 0–100, for
 *               every classified driver: performance against expectations
 *   raceScore   finish vs what the car should achieve       } evaluateRacePerformance
 *   qualiScore  grid slot vs what the car should achieve    } (game/driverDevelopment.js),
 *   mateScore   result and grid vs the teammate             } the grading race
 *   overall     blended race grade (used for consistency)   } development uses
 *
 * Averages, not sums: a driver is never scored on how many weekly awards they
 * collected, so a month or season rewards sustained over-performance rather
 * than repeating the weekly winners. (The season award gives a small, capped
 * credit for DOTW wins as one listed criterion.)
 *
 * Breakdown values are points out of 100 (weights × 100 × component in 0..1),
 * minus penalties, so a score reads directly from its parts.
 */
import { evaluateRacePerformance } from "../driverDevelopment.js";
import { baseOVRExact } from "../driverRatings.js";
import { pointsFor } from "../weekend/regulations.js";
import { YOUNG_RULE } from "./awardDefinitions.js";

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
const r1 = (v) => Math.round(v * 10) / 10;
const r2 = (v) => Math.round(v * 100) / 100;
const mean = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);
const sat = (x, k) => (k > 0 ? 1 - Math.exp(-Math.max(0, x) / k) : 0);
/** −1..1 grade → 0..1 */
const unit = (v) => clamp((num(v, 0) + 1) / 2, 0, 1);

export const SCORING_CONFIG = {
  /**
   * Car-relative DOTW score (the DOTW score without its race-result part, at most
   * 75) that counts as a full "expectations" component.
   */
  dotwFull: 34,
  /** Points above the car's expected haul, per race, that move the points index from 0.5 to 1. */
  pointsSwingPerRace: 20,
  /** Spread of race grades that zeroes the consistency spread term. */
  consistencySd: 0.6,

  month: {
    /**
     * `scored` is the only absolute part: what was actually scored. The others
     * are car-relative, so a driver beating a slow car still competes, but
     * finishing outside the points can no longer outscore real results.
     */
    weights: { scored: 0.3, expectations: 0.2, finishing: 0.14, points: 0.1, qualifying: 0.1, consistency: 0.16 },
    penalties: { faultDnf: 8, dnf: 3, mistake: 1.5, cap: 20 },
    /** Share of the month's Grands Prix a driver must start. */
    minShare: 0.5,
    /** Points per race that count as a full results score (a win every race). */
    resultsFull: 25,
    /** A winner must have scored points in the month (waived only if nobody did). */
    requirePoints: true,
  },
  doty: {
    weights: { championship: 0.15, finishing: 0.18, expectations: 0.17, qualifying: 0.1, consistency: 0.1, results: 0.1, teammate: 0.12, dotw: 0.08 },
    penalties: { faultDnf: 3, dnf: 1, mistake: 0.5, cap: 12 },
    minShare: 0.5, minRaces: 4,
    /** Wins + this × other podiums, saturating at ~63% for `resultsScale`. */
    podiumValue: 0.35, resultsScale: 4,
    /** DOTW wins for ~63% of the DOTW criterion. */
    dotwScale: 3,
  },
  futurestar: {
    weights: { finishing: 0.22, expectations: 0.18, qualifying: 0.12, consistency: 0.1, teammate: 0.15, development: 0.1, ydotw: 0.08, results: 0.05 },
    penalties: { faultDnf: 3, dnf: 1, mistake: 0.5, cap: 12 },
    minShare: 0.5, minRaces: 4,
    /** Base OVR gained during the season for a full development score. */
    developmentFull: 1.5,
    podiumValue: 0.35, resultsScale: 3,
    ydotwScale: 3,
  },
};

export const COMPONENT_LABELS = {
  expectations: "Performance vs expectations",
  finishing: "Finishing vs the car",
  points: "Points vs opportunity",
  qualifying: "Qualifying",
  consistency: "Consistency",
  championship: "Championship",
  results: "Wins and podiums",
  scored: "Results (points scored)",
  teammate: "Teammate battle",
  dotw: "Driver of the Week awards",
  ydotw: "Young Driver of the Week awards",
  development: "Development",
};

// ─── Eligibility ─────────────────────────────────────────────────────────────

/** Career starts before a given Grand Prix (the development system counts the race itself once processed). */
export function startsBeforeRace(driver, season, round) {
  const dev = driver?.dev;
  const starts = num(dev?.starts, 0);
  const key = `${season}:${round}`;
  const counted = dev?.lastRaceKey === key || (dev?.history || []).some((h) => h.kind === "race" && h.key === key);
  return Math.max(0, starts - (counted ? 1 : 0));
}

/** Career starts when a season began (season-long eligibility). */
export function startsAtSeasonStart(driver, season) {
  const dev = driver?.dev;
  const inSeason = (dev?.history || []).filter((h) => h.kind === "race" && String(h.season) === String(season)).length;
  return Math.max(0, num(dev?.starts, 0) - inSeason);
}

/** Young-driver rule: age ≤ 23 OR fewer than 35 career starts (either is enough). */
export function isYoungDriver(driver, starts) {
  if (!driver) return false;
  const age = num(driver.age, 99);
  return age <= YOUNG_RULE.maxAge || num(starts, Infinity) < YOUNG_RULE.startsBelow;
}

export function youngReason(driver, starts) {
  const age = num(driver?.age, null);
  if (age != null && age <= YOUNG_RULE.maxAge) return `Age ${age}`;
  return `${starts} career start${starts === 1 ? "" : "s"}`;
}

// ─── Per-race evaluation ─────────────────────────────────────────────────────

/**
 * Per-driver figures for one Grand Prix. `dotwScores` maps name → DOTW score
 * (classified drivers; missing = not classified).
 */
export function raceFigures(record, dotwScores = {}) {
  const out = new Map();
  for (const row of record?.driverResults || []) {
    // The record keeps mistakes and stops; that is all evaluateRacePerformance reads from a finisher
    const finisher = { mistakes: row.mistakes, stops: row.stops };
    const perf = evaluateRacePerformance(record, row.name, finisher);
    if (!perf) continue;
    const dnf = Boolean(row.retired && !row.classified) || Boolean(row.disqualified);
    out.set(row.name, {
      name: row.name, team: row.team, round: record.round,
      dotw: num(dotwScores[row.name], dnf ? 0 : null),
      raceScore: perf.raceScore, qualiScore: perf.qualiScore, mateScore: perf.mateScore, overall: perf.overall,
      points: num(row.points, 0),
      expectedPoints: pointsFor("grandPrix", Math.round(clamp(perf.expected, 1, 99))),
      finishPos: dnf ? null : row.finishPos, gridPos: num(row.gridPos, null),
      win: perf.win, podium: perf.podium, dnf, faultDnf: perf.faultDnf, mistakes: num(row.mistakes, 0),
    });
  }
  return out;
}

/** Fold per-race figures into per-driver totals. */
export function aggregateFigures(perRace) {
  const by = new Map();
  for (const race of perRace) {
    for (const f of race.values()) {
      let a = by.get(f.name);
      if (!a) by.set(f.name, (a = { name: f.name, teams: [], races: [] }));
      a.races.push(f);
      if (!a.teams.includes(f.team)) a.teams.push(f.team);
    }
  }
  for (const a of by.values()) {
    const rs = a.races;
    const dotw = rs.map((f) => f.dotw).filter((v) => v != null);
    const finishes = rs.map((f) => f.finishPos).filter((v) => v != null);
    const grids = rs.map((f) => f.gridPos).filter((v) => v != null);
    Object.assign(a, {
      team: a.teams[a.teams.length - 1],
      starts: rs.length,
      dotwAvg: dotw.length ? mean(dotw) : 0,
      raceAvg: mean(rs.map((f) => f.raceScore)),
      qualiAvg: mean(rs.map((f) => f.qualiScore)),
      mateAvg: mean(rs.map((f) => f.mateScore)),
      grades: rs.map((f) => f.overall),
      points: rs.reduce((s, f) => s + f.points, 0),
      expectedPoints: rs.reduce((s, f) => s + f.expectedPoints, 0),
      wins: rs.filter((f) => f.win).length,
      podiums: rs.filter((f) => f.podium).length,
      dnfs: rs.filter((f) => f.dnf).length,
      faultDnfs: rs.filter((f) => f.faultDnf).length,
      mistakes: rs.reduce((s, f) => s + f.mistakes, 0),
      avgFinish: finishes.length ? r1(mean(finishes)) : null,
      avgGrid: grids.length ? r1(mean(grids)) : null,
      bestFinish: finishes.length ? Math.min(...finishes) : null,
    });
  }
  return by;
}

// ─── Components ──────────────────────────────────────────────────────────────

function consistencyOf(grades, cfg = SCORING_CONFIG) {
  if (grades.length < 2) return 0.5; // one race says nothing about consistency
  const m = mean(grades);
  const sd = Math.sqrt(mean(grades.map((g) => (g - m) ** 2)));
  const spread = clamp(1 - sd / cfg.consistencySd, 0, 1);
  const floor = unit(Math.min(...grades));
  return 0.65 * spread + 0.35 * floor;
}

const pointsIndex = (a, cfg = SCORING_CONFIG) => clamp(0.5 + (a.points - a.expectedPoints) / (Math.max(1, a.starts) * cfg.pointsSwingPerRace), 0, 1);
const teammateIndex = (a) => clamp((a.mateAvg + 0.5) / 1.15, 0, 1); // mateScore spans about −0.5 … +0.65
const resultsIndex = (a, c) => sat(a.wins + c.podiumValue * Math.max(0, a.podiums - a.wins), c.resultsScale);

function penaltyOf(a, p) {
  return Math.min(p.cap, a.faultDnfs * p.faultDnf + Math.max(0, a.dnfs - a.faultDnfs) * p.dnf + a.mistakes * p.mistake);
}

/** Weighted points out of 100, a breakdown and the penalty. */
function weigh(parts, weights, penalty) {
  const breakdown = {};
  let total = 0;
  for (const [k, w] of Object.entries(weights)) {
    const pts = 100 * w * clamp(num(parts[k], 0), 0, 1);
    breakdown[k] = r1(pts);
    total += pts;
  }
  return { score: r1(Math.max(0, total - penalty)), breakdown, penalty: r1(penalty), components: Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, r2(v)])) };
}

const rank = (list) => list.sort((x, y) => y.score - x.score || y.components.expectations - x.components.expectations || (x.avgFinish ?? 99) - (y.avgFinish ?? 99));

const statsOf = (a) => ({
  starts: a.starts, points: a.points, expectedPoints: a.expectedPoints, wins: a.wins, podiums: a.podiums, dnfs: a.dnfs,
  faultDnfs: a.faultDnfs, avgFinish: a.avgFinish, avgGrid: a.avgGrid, bestFinish: a.bestFinish, dotwAvg: r1(a.dotwAvg),
});

// ─── Driver of the Month ─────────────────────────────────────────────────────

/**
 * Rank every driver over a calendar month's Grands Prix.
 * @param perRace  array of raceFigures maps, one per Grand Prix in the month
 */
export function scoreMonth(perRace, cfg = SCORING_CONFIG) {
  const c = cfg.month;
  const races = perRace.length;
  const need = Math.max(1, Math.ceil(races * c.minShare));
  const candidates = [];
  for (const a of aggregateFigures(perRace).values()) {
    if (a.starts < need) continue;
    const parts = {
      // Square root: the first points count most (P10 ≈ 0.2, P6 ≈ 0.49, P2 ≈ 0.85, a win = 1)
      scored: Math.sqrt(clamp(a.points / (a.starts * c.resultsFull), 0, 1)),
      expectations: clamp(a.dotwAvg / cfg.dotwFull, 0, 1),
      finishing: unit(a.raceAvg),
      points: pointsIndex(a, cfg),
      qualifying: unit(a.qualiAvg),
      consistency: consistencyOf(a.grades, cfg),
    };
    candidates.push({ name: a.name, team: a.team, ...weigh(parts, c.weights, penaltyOf(a, c.penalties)), avgFinish: a.avgFinish, stats: statsOf(a), races: a.races.map((f) => ({ round: f.round, finishPos: f.finishPos, gridPos: f.gridPos, points: f.points, dotw: f.dotw })) });
  }
  const ranked = rank(candidates);
  // Point scorers first: a pointless month cannot win while someone else scored
  const scorers = c.requirePoints ? ranked.filter((x) => x.stats.points > 0) : ranked;
  return { candidates: scorers.length ? [...scorers, ...ranked.filter((x) => !scorers.includes(x))] : ranked, races, minStarts: need };
}

// ─── Season awards ───────────────────────────────────────────────────────────

/**
 * Driver of the Year: the best driver of the season, not the champion by
 * default. The championship is one criterion of eight; the car-relative
 * criteria together outweigh it, so a midfield driver who beats their car all
 * year can win.
 * @param ctx { order: driver names in championship order, dotwWins: { name: count } }
 */
export function scoreDriverOfYear(perRace, ctx = {}, cfg = SCORING_CONFIG) {
  const c = cfg.doty;
  const races = perRace.length;
  const need = Math.max(Math.min(c.minRaces, races), Math.ceil(races * c.minShare));
  const order = ctx.order || [];
  const field = Math.max(2, order.length);
  const candidates = [];
  for (const a of aggregateFigures(perRace).values()) {
    if (a.starts < need) continue;
    const pos = order.indexOf(a.name);
    const parts = {
      championship: pos === -1 ? 0 : 1 - pos / (field - 1),
      finishing: unit(a.raceAvg),
      expectations: clamp(a.dotwAvg / cfg.dotwFull, 0, 1),
      qualifying: unit(a.qualiAvg),
      consistency: consistencyOf(a.grades, cfg),
      results: resultsIndex(a, c),
      teammate: teammateIndex(a),
      dotw: sat(num(ctx.dotwWins?.[a.name], 0), c.dotwScale),
    };
    const w = weigh(parts, c.weights, penaltyOf(a, c.penalties));
    // A part-season counts in proportion to the races started
    const share = Math.min(1, a.starts / Math.max(1, races));
    candidates.push({ name: a.name, team: a.team, ...w, score: r1(w.score * share), participation: r2(share), avgFinish: a.avgFinish, position: pos === -1 ? null : pos + 1, stats: { ...statsOf(a), position: pos === -1 ? null : pos + 1, dotwWins: num(ctx.dotwWins?.[a.name], 0) } });
  }
  return { candidates: rank(candidates), races, minStarts: need };
}

/**
 * Future Star: the best young or inexperienced driver of the season (same
 * eligibility as Young Driver of the Week). Car-relative performance,
 * teammate battle and growth over the season weigh most; the table not at all.
 * @param ctx { drivers: Map name → driver, season, order, ydotwWins: { name: count } }
 */
export function scoreFutureStar(perRace, ctx = {}, cfg = SCORING_CONFIG) {
  const c = cfg.futurestar;
  const races = perRace.length;
  const need = Math.max(Math.min(c.minRaces, races), Math.ceil(races * c.minShare));
  const order = ctx.order || [];
  const candidates = [];
  for (const a of aggregateFigures(perRace).values()) {
    if (a.starts < need) continue;
    const d = ctx.drivers?.get(a.name);
    const starts = startsAtSeasonStart(d, ctx.season);
    if (!isYoungDriver(d, starts)) continue;
    const ovrStart = num(d?.ratingState?.seasons?.[String(ctx.season)]?.ovrStart, null);
    const gain = ovrStart == null ? 0 : baseOVRExact(d) - ovrStart;
    const parts = {
      finishing: unit(a.raceAvg),
      expectations: clamp(a.dotwAvg / cfg.dotwFull, 0, 1),
      qualifying: unit(a.qualiAvg),
      consistency: consistencyOf(a.grades, cfg),
      teammate: teammateIndex(a),
      development: clamp(gain / c.developmentFull, 0, 1),
      ydotw: sat(num(ctx.ydotwWins?.[a.name], 0), c.ydotwScale),
      results: resultsIndex(a, c),
    };
    const w = weigh(parts, c.weights, penaltyOf(a, c.penalties));
    const share = Math.min(1, a.starts / Math.max(1, races));
    const pos = order.indexOf(a.name);
    candidates.push({
      name: a.name, team: a.team, ...w, score: r1(w.score * share), participation: r2(share), avgFinish: a.avgFinish,
      eligibility: { age: num(d?.age, null), startsAtSeasonStart: starts, reason: youngReason(d, starts) },
      stats: { ...statsOf(a), position: pos === -1 ? null : pos + 1, ovrGain: r1(gain), ydotwWins: num(ctx.ydotwWins?.[a.name], 0) },
    });
  }
  return { candidates: rank(candidates), races, minStarts: need };
}

/** The two or three strongest parts of a breakdown, as readable reasons. */
export function topReasons(candidate, weights, n = 3) {
  return Object.entries(candidate.breakdown || {})
    .map(([k, pts]) => ({ k, pts, share: weights[k] ? pts / (100 * weights[k]) : 0 }))
    .filter((x) => x.pts > 0)
    .sort((a, b) => b.share - a.share || b.pts - a.pts)
    .slice(0, n)
    .map((x) => COMPONENT_LABELS[x.k] || x.k);
}
