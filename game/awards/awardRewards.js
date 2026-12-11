/**
 * awardRewards.js
 * ───────────────
 * Permanent award rewards: Base OVR and potential, applied once at season
 * rollover through the existing rating architecture.
 *
 * Base OVR is a weighted mean of eight attributes whose weights sum to 1
 * (game/driverDevelopment.js). Adding the same amount to every attribute
 * therefore moves Base OVR by exactly that amount and leaves the driver's
 * attribute profile (strengths, weaknesses, their gaps) untouched. The amount
 * is converted from the rating scale to attribute units (game/driverRatings.js)
 * and the usual limits still apply: 99 per attribute, Base OVR 95, potential 99.
 *
 * Every reward is written to state.driverAwards.rewards under its id before it
 * counts as applied, so a second rollover call, a reload or a re-run of the
 * awards can never apply it again.
 */
import { DEV_ATTRIBUTE_KEYS, ATTR_MAX, attr, computeOVRExact, ensureDriverDev } from "../driverDevelopment.js";
import { BASE_OVR_MAX, baseOVRExact, enforceBaseCap, ensureRatingState, potentialRating, ratingDeltaToUnits, toRating, toUnits, POTENTIAL_MAX } from "../driverRatings.js";

const r2 = (v) => Math.round(v * 100) / 100;
const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);

/** Raise Base OVR by `points` (rating scale) evenly across attributes. Returns the rise achieved. */
export function raiseBaseOvr(driver, points) {
  if (!driver || !(points > 0)) return 0;
  ensureDriverDev(driver);
  // Measured on the unrounded rating: baseOVRExact rounds to 0.1, and the gap of two rounded values can read 1.1 for a 1.0 rise
  const exact = () => Math.min(BASE_OVR_MAX, toRating(computeOVRExact(driver)));
  const before = exact();
  const units = ratingDeltaToUnits(points);
  for (const k of DEV_ATTRIBUTE_KEYS) driver[k] = Math.min(ATTR_MAX, r2(attr(driver, k) + units));
  enforceBaseCap(driver);
  return Math.round((exact() - before) * 10) / 10;
}

/** Raise potential by `points` (rating scale), never above 99 nor below Base OVR. Returns the rise achieved. */
export function raisePotential(driver, points, from = null) {
  if (!driver || !(points > 0)) return 0;
  ensureRatingState(driver);
  const before = from ?? potentialRating(driver);
  // Same floor potentialRating applies (rounded Base OVR), so the floor itself never adds a point
  const target = Math.min(POTENTIAL_MAX, Math.max(before + points, Math.round(baseOVRExact(driver))));
  driver.potentialCeiling = Math.ceil(toUnits(target) * 100) / 100;
  return potentialRating(driver) - before;
}

/**
 * Apply one permanent reward to a driver, once. `reward` = { id, ovr, potential,
 * label, season, awardId? }. Returns the ledger entry (existing one when it was
 * already applied).
 */
export function applyPermanentReward(state, driver, reward) {
  const ledger = state.driverAwards.rewards;
  if (ledger[reward.id]) return { ...ledger[reward.id], already: true };
  ensureDriverDev(driver);
  const ovrBefore = baseOVRExact(driver);
  const potBefore = potentialRating(driver);
  const unitsBefore = computeOVRExact(driver);
  const ovrGain = raiseBaseOvr(driver, num(reward.ovr, 0));
  const potGain = raisePotential(driver, num(reward.potential, 0), potBefore);

  // The next season's starting point includes the award, so in-season growth is measured after it
  const rs = ensureRatingState(driver);
  const next = rs.seasons?.[String(num(reward.season, 0) + 1)];
  if (next && ovrGain > 0) next.ovrStart = baseOVRExact(driver);

  const dev = driver.dev;
  if (ovrGain > 0 || potGain > 0) {
    dev.history.push({
      kind: "award", key: `award:${reward.id}`, season: reward.season, round: "award", race: reward.label,
      ovr: computeOVRExact(driver), delta: r2(computeOVRExact(driver) - unitsBefore), changes: {},
      notes: [`${reward.label}: ${ovrGain > 0 ? `+${ovrGain} OVR` : ""}${ovrGain > 0 && potGain > 0 ? ", " : ""}${potGain > 0 ? `+${potGain} potential` : ""}`],
    });
  }
  const entry = {
    id: reward.id, awardId: reward.awardId ?? null, type: reward.type ?? null, driver: driver.name, season: reward.season, label: reward.label,
    ovr: { intended: num(reward.ovr, 0), applied: ovrGain, before: ovrBefore, after: baseOVRExact(driver) },
    potential: { intended: num(reward.potential, 0), applied: potGain, before: potBefore, after: potentialRating(driver) },
  };
  ledger[reward.id] = entry;
  return entry;
}
