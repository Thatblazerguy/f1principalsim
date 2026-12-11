/**
 * driverRatings.js
 * ────────────────
 * The single source of driver ratings: Base OVR, Effective OVR, form and
 * dynamic potential.
 *
 * Two scales
 *   Attributes (pace, quali … defending) are stored in "attribute units", the
 *   scale the race simulation is tuned on. Every rating the player sees, and
 *   every rule about ratings, uses the "rating scale": the same numbers
 *   compressed so the best driver in the game sits at 95.
 *
 *     rating = 60 + (units − 60) × 35/38        98 units → 95, 80 → 78.4
 *
 *   Stored attributes never change scale, so existing saves load untouched and
 *   the simulation keeps its balance. Convert with toRating / toUnits.
 *
 *   Base OVR        weighted attribute rating, on the rating scale, max 95
 *   Potential       the driver's projected ceiling (rating scale, max 99). It
 *                   moves every season with results (dynamic potential).
 *   Form            a temporary modifier from recent weekends, −5 … +5
 *   Effective OVR   Base OVR + form. Can pass 95; this is what races use.
 *
 * Determinism: no random numbers. Career traits are seeded from the driver's
 * name, form and potential follow results only.
 *
 * Storage: driver.ratingState (saved with the driver)
 *   { v, originalPotential, profile, form: { score, tier, streak, lastKey, history },
 *     potentialLog: [{ season, before, after, delta, reasons }],
 *     seasons: { [year]: { ovrStart } } }
 */

import { computeOVRExact, ensureDriverDev, DEV_ATTRIBUTE_KEYS, ATTR_MIN } from "./driverDevelopment.js";

// ─── Scale ───────────────────────────────────────────────────────────────────

const ANCHOR = 60;
const SCALE = 35 / 38;

export const BASE_OVR_MAX = 95;
export const POTENTIAL_MAX = 99;
/** Base OVR cap expressed in attribute units (98). */
export const UNIT_CAP = ANCHOR + (BASE_OVR_MAX - ANCHOR) / SCALE;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const r1 = (v) => Math.round(v * 10) / 10;
const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);

export const toRating = (units) => ANCHOR + (num(units, ANCHOR) - ANCHOR) * SCALE;
export const toUnits = (rating) => ANCHOR + (num(rating, ANCHOR) - ANCHOR) / SCALE;
/** A rating-scale difference (e.g. a form modifier) in attribute units. */
export const ratingDeltaToUnits = (delta) => num(delta, 0) / SCALE;

/** One attribute on the rating scale, for display. */
export const displayAttr = (driver, key) => Math.round(toRating(num(driver?.[key], num(driver?.pace, 70))));

// ─── Form ────────────────────────────────────────────────────────────────────

export const FORM_TIERS = [
  { id: "exceptional", label: "Exceptional", modifier: 5, min: 0.58, tone: "pos" },
  { id: "excellent", label: "Excellent", modifier: 3, min: 0.38, tone: "pos" },
  { id: "good", label: "Good", modifier: 2, min: 0.18, tone: "pos-soft" },
  { id: "neutral", label: "Neutral", modifier: 0, min: -0.18, tone: "neutral" },
  { id: "poor", label: "Poor", modifier: -2, min: -0.36, tone: "warn" },
  { id: "bad", label: "Bad", modifier: -3, min: -0.55, tone: "neg" },
  { id: "terrible", label: "Terrible", modifier: -5, min: -Infinity, tone: "neg" },
];
const tierFor = (score) => FORM_TIERS.find((t) => score >= t.min) || FORM_TIERS[3];
export const formTier = (id) => FORM_TIERS.find((t) => t.id === id) || FORM_TIERS[3];

/** Share of form lost each weekend, before the new result (×formRecovery). */
const FORM_DECAY = 0.12;
/** Weight of the newest weekend in the form average. */
const FORM_ALPHA = 0.35;
const FORM_HISTORY = 12;

// ─── Per-driver state ────────────────────────────────────────────────────────

function hash(str) {
  let h = 2166136261;
  for (const c of String(str)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
const seeded = (name, salt) => (hash(`${name}:${salt}`) % 10000) / 10000;

/**
 * Career traits, seeded from the name so every save gives a driver the same
 * personality. They shape the age curve and how form and potential move.
 */
function makeProfile(name) {
  return {
    // Years earlier (−) or later (+) than the typical driver they mature
    peakShift: Math.round((seeded(name, "peak") * 5 - 2) * 10) / 10,
    // Years earlier (−) or later (+) than typical their decline starts
    longevity: Math.round((seeded(name, "long") * 5 - 2) * 10) / 10,
    // How fast form returns to neutral; high = bounces back from slumps
    formRecovery: r1(0.8 + seeded(name, "rec") * 0.4),
    // How strongly results move their potential
    potentialGrowth: r1(0.75 + seeded(name, "pot") * 0.5),
  };
}

export function ensureRatingState(driver) {
  if (!driver) return null;
  let rs = driver.ratingState;
  if (!rs || typeof rs !== "object") {
    rs = driver.ratingState = { v: 1 };
  }
  if (!rs.profile) rs.profile = makeProfile(driver.name);
  if (!Number.isFinite(rs.originalPotential)) rs.originalPotential = potentialRating(driver);
  if (!rs.form || typeof rs.form !== "object") rs.form = { score: 0, tier: "neutral", streak: 0, lastKey: null, history: [] };
  if (!Array.isArray(rs.form.history)) rs.form.history = [];
  rs.form.score = num(rs.form.score, 0);
  rs.form.streak = num(rs.form.streak, 0);
  if (!Array.isArray(rs.potentialLog)) rs.potentialLog = [];
  if (!rs.seasons || typeof rs.seasons !== "object") rs.seasons = {};
  return rs;
}

/**
 * Starting potential for a driver with no projection of their own: room to
 * grow shrinks with age, with a seeded spread so equal drivers differ.
 * Rating scale.
 */
export function initialPotential(driver) {
  const base = baseOVRExact(driver);
  const age = num(driver?.age, 27);
  const room = age <= 19 ? 9 : age <= 21 ? 7 : age <= 23 ? 5 : age <= 25 ? 3 : age <= 28 ? 1.5 : age <= 31 ? 0.5 : 0;
  const spread = room ? seeded(driver?.name, "ip") * Math.max(2, room * 0.5) - 1 : 0;
  return clamp(Math.round(base + room + spread), Math.round(base), POTENTIAL_MAX);
}

// ─── Ratings ─────────────────────────────────────────────────────────────────

/** Base OVR to one decimal on the rating scale. Never above 95. */
export function baseOVRExact(driver) {
  if (!driver) return 0;
  ensureDriverDev(driver);
  return Math.min(BASE_OVR_MAX, r1(toRating(computeOVRExact(driver))));
}
export const baseOVR = (driver) => Math.round(baseOVRExact(driver));

/** Dynamic potential on the rating scale (never below Base OVR). */
export function potentialRating(driver) {
  if (!driver) return 0;
  const base = baseOVRExact(driver);
  const p = Number(driver.potentialCeiling);
  const pot = Number.isFinite(p) ? toRating(p) : base + 3;
  return Math.round(clamp(Math.max(pot, base), 0, POTENTIAL_MAX));
}

/** Current form modifier in rating points (−5 … +5). */
export function formModifier(driver) {
  const f = driver?.ratingState?.form;
  return f ? formTier(f.tier).modifier : 0;
}

export function effectiveOVR(driver) {
  return baseOVR(driver) + formModifier(driver);
}

/**
 * Everything a screen needs to show a driver's rating. `boost` is any other
 * temporary modifier active this weekend (Driver of the Week).
 */
export function ratingSummary(driver, { boost = 0 } = {}) {
  if (!driver) return null;
  const rs = ensureRatingState(driver);
  const base = baseOVR(driver);
  const tier = formTier(rs.form.tier);
  const potential = potentialRating(driver);
  const original = Math.round(rs.originalPotential);
  const last = rs.potentialLog[rs.potentialLog.length - 1];
  const recentDev = devTrend(driver);
  return {
    base,
    baseExact: baseOVRExact(driver),
    effective: base + tier.modifier + num(boost, 0),
    form: { id: tier.id, label: tier.label, modifier: tier.modifier, tone: tier.tone, score: r1(rs.form.score * 100) / 100 },
    boost: num(boost, 0),
    potential,
    originalPotential: original,
    potentialChange: potential - original,
    potentialTrend: !last ? "stable" : last.delta > 0.4 ? "up" : last.delta < -0.4 ? "down" : "stable",
    lastPotentialChange: last || null,
    development: recentDev,
    atCap: base >= BASE_OVR_MAX,
  };
}

/** Base OVR change over the driver's recent history (rating points). */
function devTrend(driver) {
  const hist = driver?.dev?.history || [];
  if (hist.length < 2) return { delta: 0, since: null };
  const from = hist[Math.max(0, hist.length - 6)];
  const delta = r1(toRating(hist[hist.length - 1].ovr) - toRating(from.ovr));
  return { delta, since: from.race || null };
}

// ─── Base OVR cap ────────────────────────────────────────────────────────────

/**
 * Keep Base OVR at or below 95: any rating above the cap is taken off every
 * attribute equally (the weights sum to 1, so OVR drops by exactly that much).
 * Call after anything that can raise attributes. Returns the amount removed.
 */
export function enforceBaseCap(driver) {
  if (!driver) return 0;
  ensureDriverDev(driver);
  const excess = computeOVRExact(driver) - UNIT_CAP;
  if (!(excess > 0.001)) return 0;
  for (const k of DEV_ATTRIBUTE_KEYS) {
    if (Number.isFinite(Number(driver[k]))) driver[k] = Math.max(ATTR_MIN, Math.floor((driver[k] - excess) * 100) / 100);
  }
  return excess;
}

/** OVR points (attribute units) a driver may still gain before the cap. */
export const headroomToCap = (driver) => Math.max(0, UNIT_CAP - computeOVRExact(driver));

// ─── Career age ──────────────────────────────────────────────────────────────

/**
 * The age the age curves should read for this driver: early developers count
 * as older while growing, long-lasting drivers as younger once past their peak.
 */
export function careerAge(driver) {
  const age = num(driver?.age, 27);
  const p = ensureRatingState(driver)?.profile || {};
  if (age <= 28) return age - num(p.peakShift, 0);
  return Math.max(28, age - num(p.longevity, 0));
}

/**
 * Extra offseason growth (attribute units, per attribute) for a driver whose
 * potential sits well above their current level and whose season backed it
 * up. Potential sets the room; results decide whether it is used. Scaled down
 * with career age. 0 for poor seasons, so potential alone guarantees nothing.
 */
export function potentialPush(driver) {
  const rs = ensureRatingState(driver);
  const last = rs.potentialLog[rs.potentialLog.length - 1];
  const score = num(last?.score, null);
  if (score == null) return 0;
  const room = potentialRating(driver) - baseOVRExact(driver);
  const perfF = clamp(0.5 + score, 0, 1.5);
  const ca = careerAge(driver);
  const ageF = ca <= 24 ? 1 : ca <= 28 ? 0.7 : ca <= 31 ? 0.4 : 0.15;
  return clamp((room - 2) * 0.15, 0, 2.5) * perfF * ageF;
}

// ─── Form updates ────────────────────────────────────────────────────────────

/**
 * Fold one race weekend into the driver's form. `perf` is the graded race
 * from driverDevelopment.evaluateRacePerformance: it already measures the
 * result against the car, the teammate, qualifying, mistakes and driver-fault
 * DNFs. Recent weekends weigh most; form decays toward neutral every weekend;
 * a run of results in the same direction builds momentum.
 */
export function updateForm(driver, perf, key) {
  if (!driver || !perf) return null;
  const rs = ensureRatingState(driver);
  const f = rs.form;
  if (key && f.lastKey === key) return f;
  const p = clamp(num(perf.overall, 0), -1, 1.2);
  const direction = p > 0.15 ? 1 : p < -0.15 ? -1 : 0;
  f.streak = direction === 0 ? 0 : Math.sign(f.streak) === direction ? f.streak + direction : direction;
  const alpha = FORM_ALPHA + Math.min(0.1, Math.abs(f.streak) * 0.025);
  const decayed = f.score * (1 - FORM_DECAY * num(rs.profile.formRecovery, 1));
  f.score = Math.round(clamp(decayed * (1 - alpha) + p * alpha, -1, 1) * 1000) / 1000;
  const before = f.tier;
  f.tier = tierFor(f.score).id;
  f.lastKey = key || null;
  f.history.push({ key: key || null, perf: Math.round(p * 100) / 100, score: f.score, tier: f.tier });
  if (f.history.length > FORM_HISTORY) f.history.splice(0, f.history.length - FORM_HISTORY);
  return { ...f, changed: before !== f.tier };
}

/** Pull form toward neutral (season breaks, drivers not racing). */
export function regressForm(driver, share = 0.5) {
  const rs = ensureRatingState(driver);
  rs.form.score = Math.round(rs.form.score * (1 - clamp(share, 0, 1)) * 1000) / 1000;
  rs.form.tier = tierFor(rs.form.score).id;
  rs.form.streak = 0;
}

/** Development speed multiplier from form: 0.85 (terrible) … 1.2 (exceptional). */
export function formGrowthFactor(driver) {
  const s = num(driver?.ratingState?.form?.score, 0);
  return clamp(1 + s * (s > 0 ? 0.3 : 0.2), 0.8, 1.25);
}

// ─── Simulation modifier ─────────────────────────────────────────────────────

/**
 * The temporary modifier the race and qualifying simulation adds to every
 * driver attribute, in attribute units. Form plus any other weekend boost.
 */
export function simModifierUnits(driver, extraRatingBoost = 0) {
  return ratingDeltaToUnits(formModifier(driver) + num(extraRatingBoost, 0));
}

// ─── Dynamic potential ───────────────────────────────────────────────────────

/** Note the Base OVR a driver starts a season with (for the stagnation check). */
export function markSeasonStart(driver, season) {
  const rs = ensureRatingState(driver);
  const k = String(season);
  if (!rs.seasons[k]) rs.seasons[k] = { ovrStart: baseOVRExact(driver) };
  const keys = Object.keys(rs.seasons).sort((a, b) => Number(a) - Number(b));
  while (keys.length > 8) delete rs.seasons[keys.shift()];
}

/**
 * Score a driver's season from their graded races (driver dev history).
 * Returns null when they raced too little to judge.
 */
export function seasonPerformance(driver, season) {
  const races = (driver?.dev?.history || []).filter((h) => h.kind === "race" && String(h.season) === String(season) && h.perf);
  if (races.length < 4) return null;
  const avg = (k) => races.reduce((s, h) => s + num(h.perf[k], 0), 0) / races.length;
  const overall = avg("overall");
  const mate = avg("mateScore");
  const car = avg("raceScore");
  return {
    races: races.length,
    overall,
    mate,
    car,
    wins: races.filter((h) => h.perf.win).length,
    podiums: races.filter((h) => h.perf.podium).length,
    faultDnfs: races.filter((h) => h.perf.faultDnf).length,
    score: overall * 0.6 + mate * 0.25 + car * 0.15,
  };
}

/**
 * Season-end potential review. Sustained results raise the ceiling, poor
 * seasons, losing to the teammate, stagnation, mistakes and age lower it.
 * Changes are gradual (−4 … +5 a season) and never push potential below
 * Base OVR or above 99. Base OVR itself is untouched.
 *
 * @param ctx { position: 1-based championship position | null, field: number }
 */
export function updateDynamicPotential(driver, season, ctx = {}) {
  if (!driver) return null;
  const rs = ensureRatingState(driver);
  if (rs.potentialLog.some((e) => String(e.season) === String(season))) return null;
  const perf = seasonPerformance(driver, season);
  const before = potentialRating(driver);
  const base = baseOVRExact(driver);
  const age = num(driver.age, 27);
  const prof = rs.profile;
  const reasons = [];
  let up = 0;
  let down = 0;

  if (perf) {
    if (perf.score > 0.1) { up += (perf.score - 0.1) * 5; reasons.push("Strong season against the car's expectations"); }
    if (perf.score < -0.1) { down += (-0.1 - perf.score) * 5; reasons.push("Season below the car's expectations"); }
    if (perf.mate > 0.25) { up += 0.4; reasons.push("Beat their teammate"); }
    if (perf.mate < -0.2) { down += 0.5; reasons.push("Lost the teammate battle"); }
    if (perf.wins) { up += Math.min(1.5, perf.wins * 0.25); reasons.push(`${perf.wins} win${perf.wins === 1 ? "" : "s"}`); }
    if (perf.podiums) up += Math.min(0.8, perf.podiums * 0.08);
    if (perf.faultDnfs >= 3) { down += 0.3 * (perf.faultDnfs - 2); reasons.push("Repeated driver errors"); }
    const pos = num(ctx.position, null);
    if (pos === 1) { up += 2; reasons.push("World champion"); }
    else if (pos && pos <= 3) { up += 0.6; reasons.push("Championship contender"); }

    // Sustained excellence compounds; one good year is only a start
    rs.goodSeasons = perf.score > 0.2 ? num(rs.goodSeasons, 0) + 1 : 0;
    rs.poorSeasons = perf.score < -0.1 ? num(rs.poorSeasons, 0) + 1 : 0;
    if (rs.goodSeasons > 1) { up *= 1 + 0.15 * Math.min(3, rs.goodSeasons - 1); reasons.push(`${rs.goodSeasons} strong seasons in a row`); }
    if (rs.poorSeasons > 1) { down *= 1 + 0.2 * Math.min(3, rs.poorSeasons - 1); reasons.push(`${rs.poorSeasons} poor seasons in a row`); }
  }

  // Stagnation: no Base OVR gain over three seasons, without strong results
  const years = Object.keys(rs.seasons).map(Number).filter((y) => y <= Number(season) && y > Number(season) - 3);
  if (years.length >= 3 && age >= 24 && (!perf || perf.score < 0.1)) {
    const start = rs.seasons[String(Math.min(...years))].ovrStart;
    if (base - start < 0.5) { down += 0.8; reasons.push("No progress in three seasons"); }
  }

  // Age: past their decline point the ceiling closes in on current ability
  const declineAge = 32 + num(prof.longevity, 0);
  if (age >= declineAge) {
    down += Math.max(0, before - base) * 0.3 + (age - declineAge) * 0.3;
    reasons.push("Age-related decline");
  }

  const delta = clamp(up * num(prof.potentialGrowth, 1) - down, -4, 5);
  const after = clamp(before + delta, base, POTENTIAL_MAX);
  driver.potentialCeiling = Math.round(toUnits(after) * 10) / 10;
  const entry = { season, before, after: potentialRating(driver), delta: Math.round(delta * 10) / 10, reasons, score: perf ? Math.round(perf.score * 100) / 100 : null };
  rs.potentialLog.push(entry);
  if (rs.potentialLog.length > 20) rs.potentialLog.splice(0, rs.potentialLog.length - 20);
  return entry;
}

/**
 * Season-end potential review for a junior (academy, loan or rival junior),
 * from their junior championship result. Juniors are rated on the academy's
 * own scale, so this works on `potentialCeiling` directly and `current` is
 * the academy overall. Titles and top-three finishes raise the ceiling, the
 * back of the field and juniors who stay too long in one series lower it.
 * Recorded once per season in the same potential log the F1 review uses.
 *
 * @param r { pos, field, wins, podiums, starts, tier (0 karting … 4 F2), current }
 */
export function juniorPotentialReview(driver, season, r = {}) {
  if (!driver || !num(r.starts, 0)) return null;
  const rs = ensureRatingState(driver);
  if (rs.potentialLog.some((e) => String(e.season) === String(season))) return null;
  const field = Math.max(2, num(r.field, 20));
  const pos = num(r.pos, field);
  const pct = 1 - (pos - 1) / (field - 1); // 1 = champion, 0 = last
  const age = num(driver.age, 18);
  const current = num(r.current, 50);
  const before = num(driver.potentialCeiling, current + 3);
  const reasons = [];
  let delta = 0;
  if (pos === 1) { delta += 2; reasons.push("Junior champion"); }
  else if (pos <= 3) { delta += 1; reasons.push("Top three in the championship"); }
  else if (pct >= 0.5) delta += 0.3;
  if (pct < 0.25) { delta -= 1; reasons.push("Back of the junior field"); }
  if (num(r.wins, 0) >= 3) { delta += 0.5; reasons.push(`${r.wins} wins`); }
  // Ready for the next step earlier than most: success in a higher series while young
  if (pct >= 0.5 && num(r.tier, 0) >= 3 && age <= 19) { delta += 0.5; reasons.push("Competitive young for the level"); }
  // Too old for the level without results: the ceiling closes in
  const lateAge = 17 + num(r.tier, 0) * 1.5;
  if (age > lateAge + 2 && pct < 0.5) { delta -= 0.6; reasons.push("Old for this level"); }
  delta *= num(rs.profile.potentialGrowth, 1);
  delta = clamp(delta, -3, 3);
  const after = clamp(before + delta, current, toUnits(POTENTIAL_MAX));
  driver.potentialCeiling = Math.round(after * 10) / 10;
  const entry = { season, before: Math.round(before), after: Math.round(after), delta: Math.round((after - before) * 10) / 10, reasons, score: Math.round((pct - 0.5) * 100) / 100, junior: true };
  rs.potentialLog.push(entry);
  if (rs.potentialLog.length > 20) rs.potentialLog.splice(0, rs.potentialLog.length - 20);
  return entry;
}

/** Direction of the latest potential review: "up", "down" or "stable". */
export function potentialTrend(driver) {
  const log = driver?.ratingState?.potentialLog || [];
  const last = log[log.length - 1];
  return !last ? "stable" : last.delta > 0.4 ? "up" : last.delta < -0.4 ? "down" : "stable";
}

/**
 * Season-end review for every driver on a team roster: potential, then form
 * cools over the winter. `driverOrder` is the final championship order.
 */
export function processSeasonRatings(state, season, driverOrder = []) {
  const teams = [state?.team, ...(state?.aiTeams || [])].filter(Boolean);
  const out = [];
  const seen = new Set();
  for (const t of teams) {
    for (const d of [...(t.drivers || []), ...(t.reserveDriver ? [t.reserveDriver] : [])]) {
      if (!d || seen.has(d)) continue;
      seen.add(d);
      const idx = driverOrder.indexOf(d.name);
      const entry = updateDynamicPotential(d, season, { position: idx === -1 ? null : idx + 1, field: driverOrder.length });
      regressForm(d, 0.5);
      markSeasonStart(d, Number(season) + 1);
      if (entry) out.push({ driver: d.name, ...entry });
    }
  }
  return out;
}

/** Drivers outside a race seat: only age moves their ceiling. */
export function agePotentialDrift(driver, season) {
  const rs = ensureRatingState(driver);
  const age = num(driver.age, 27);
  const declineAge = 32 + num(rs.profile.longevity, 0);
  regressForm(driver, 0.6);
  if (age < declineAge) return null;
  const before = potentialRating(driver);
  const base = baseOVRExact(driver);
  const after = clamp(before - Math.max(0, before - base) * 0.3 - (age - declineAge) * 0.3, base, POTENTIAL_MAX);
  driver.potentialCeiling = Math.round(toUnits(after) * 10) / 10;
  const entry = { season, before, after: potentialRating(driver), delta: Math.round((after - before) * 10) / 10, reasons: ["Age-related decline"], score: null };
  rs.potentialLog.push(entry);
  return entry;
}
