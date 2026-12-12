/**
 * Season rollover: everything that happens between the last race of one
 * season and round 1 of the next, as plain functions so it can be tested
 * outside React.
 *
 * Order (see screens/offseason.tsx):
 *   1. runSeasonEnd(state)          — once, when the offseason screen opens.
 *      Snapshots the final classification, pays prize money / TV rights,
 *      sets ATR allowances, then runs the driver market's season end
 *      (contracts of race/reserve drivers tick down there).
 *      Season-end awards (game/awards) are judged first, on the season as raced.
 *   2. applySeasonRollover(state)   — once, when the player starts the next
 *      season, BEFORE standings are cleared. AI car development, driver
 *      progression (age curve + results), permanent award rewards, academy
 *      development (academy contracts tick down there) and AI facility
 *      development all use the final classification of the season just finished.
 *
 * Contract ownership (each contract decrements exactly once per rollover):
 *   - Race and reserve drivers on any team (player + AI):
 *       game/transferMarket.js processMarketSeasonEnd (guarded by market.seasonEnd)
 *   - Academy prospects and academy drivers out on loan:
 *       game/development.js processSeasonDevelopment (guarded by academy.lastProcessedYear)
 *   An academy driver is never on a team roster at the same time (promotion
 *   removes them from the academy), so the two sets do not overlap.
 */
import { hadInSeasonDevelopment, recordSeasonEndDevelopment } from "./driverDevelopment.js";
import { constructorEntries, driverEntries } from "../utils/championshipModel.js";
import { careerAge, enforceBaseCap, processSeasonRatings, potentialPush } from "./driverRatings.js";
import { getDevelopmentConvergenceMult } from "../utils/raceBalance.js";
import { processMarketSeasonEnd } from "./transferMarket.js";
import { processSeasonDevelopment } from "./development.js";
import { drivers as DRIVER_POOL } from "../data/drivers.js";
import { SPONSOR_SLOTS, SLOT_BY_KEY } from "../data/sponsors.js";
import { paySeasonBonuses } from "./sponsorship/bonuses.js";
import { recordSeasonPositions } from "./sponsorship/registry.js";
import { processSeasonAwards, applySeasonAwardRewards } from "./awards/index.js";
import { openChampionDecision } from "./driverNumbers.js";
import { assessSeasonCompliance } from "./rookieFp1.js";

// ─── Tuning ──────────────────────────────────────────────────────────────────
/** AI car OVR never goes above this in the offseason step. */
export const AI_OVR_CAP = 97;
export const AI_OVR_FLOOR = 70;
const SPEC_CAP = 99;
const SPEC_FLOOR = 40;
/** A sub-spec (aero/chassis/reliability) may sit at most this far above OVR after offseason growth. */
const SPEC_ABOVE_OVR = 5;

export const DRIVER_STAT_KEYS = ["pace", "quali", "racecraft", "consistency", "tyre", "wet", "overtaking", "defending"];
export const DRIVER_STAT_MIN = 40;
export const DRIVER_STAT_MAX = 99;

export const PRIZE_MONEY = [68.0, 58.0, 50.0, 43.0, 37.0, 31.0, 25.0, 20.0, 15.0, 10.0];
export const TV_RIGHTS_SHARE = [33.0, 28.6, 26.4, 24.2, 22.0, 19.8, 17.6, 15.4, 13.2, 11.0];

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const r1 = (v) => Math.round(v * 10) / 10;
const r2 = (v) => Math.round(v * 100) / 100;

// ─── Final classification ────────────────────────────────────────────────────
const allTeams = (state) => [state.team, ...(state.aiTeams || [])].filter(Boolean);

/**
 * Constructors in official order (count-back included) for the season that is
 * ending. Teams missing from the championship table are appended by points.
 */
export function getFinalConstructorOrder(state) {
  const ordered = constructorEntries(state).map(([name]) => name);
  const seen = new Set(ordered);
  const pts = state.standings?.teams || {};
  const missing = allTeams(state).map((t) => t.name).filter((n) => !seen.has(n))
    .sort((a, b) => (pts[b] || 0) - (pts[a] || 0));
  const live = new Set(allTeams(state).map((t) => t.name));
  return [...ordered, ...missing].filter((n) => live.has(n));
}

/** Drivers in official order for the season that is ending. */
export function getFinalDriverOrder(state) {
  return driverEntries(state).map(([name]) => name);
}

/**
 * Snapshot of the final classification, stored on the season so later steps
 * (which may run after other screens touched state) use the same order.
 */
export function snapshotFinalClassification(state) {
  const year = state.season?.year || 1;
  const existing = state.season?.finalClassification;
  if (existing && existing.year === year) return existing;
  const snap = { year, teams: getFinalConstructorOrder(state), drivers: getFinalDriverOrder(state) };
  if (state.season) state.season.finalClassification = snap;
  return snap;
}

const teamPoints = (state, name) => { const v = state.standings?.teams?.[name]; return typeof v === "number" ? v : Number(v?.points) || 0; };

/** Team of the drivers' champion for the season that is ending. */
function getChampionTeam(state) {
  const champ = (state.season?.finalClassification?.drivers || getFinalDriverOrder(state))[0];
  if (!champ) return null;
  return allTeams(state).find((t) => (t.drivers || []).some((d) => d?.name === champ) || t.reserveDriver?.name === champ)?.name || null;
}

// ─── ATR (wind tunnel / CFD allowance) ───────────────────────────────────────
/**
 * Aerodynamic testing allowance for a finishing position (0-based index).
 * P1 gets 70%, each place below adds 5% (P10 115%, P11 120%), capped at 125%
 * so a very large grid still gets a defined, non-decreasing value.
 */
export function getAtrMultiplier(index, teamCount = 10) {
  const last = Math.max(0, (teamCount || 1) - 1);
  const i = clamp(Number.isFinite(index) ? index : last, 0, last);
  return r2(Math.min(1.25, 0.70 + 0.05 * i));
}

// ─── AI car development ──────────────────────────────────────────────────────
/**
 * Offseason OVR change for one AI car. Raw development is scaled by the ATR
 * allowance and by getDevelopmentConvergenceMult (diminishing returns) and
 * tapers to zero near the cap. A team that climbs well above its own
 * long-run level (`baseline`, its rating when the save first rolled over)
 * loses ground as rivals copy its ideas, so the field compresses and drifts
 * up slowly but keeps a spread instead of piling up at the cap.
 */
export function computeAiCarGain(ovr, atrMultiplier = 1, rng = Math.random, baseline = ovr) {
  const base = 0.8 + rng() * 2.4;                              // 0.8–3.2 raw development
  const conv = getDevelopmentConvergenceMult(ovr);             // 0.40–1.35
  const headroom = clamp((AI_OVR_CAP - ovr) / 10, 0, 1);       // 0 at the cap
  const erosion = Math.max(0, ovr - (baseline + 2)) * 0.25;
  return base * atrMultiplier * conv * headroom - erosion;
}

/** Apply offseason development to one AI team, keeping carPerformance and specs in step. */
export function developAiCar(team, atrMultiplier = 1, rng = Math.random) {
  const ovr = Number(team.carPerformance) || Number(team.specs?.ovr) || 85;
  if (!Number.isFinite(team.devBaseline)) team.devBaseline = ovr;
  const next = r1(clamp(ovr + computeAiCarGain(ovr, atrMultiplier, rng, team.devBaseline), AI_OVR_FLOOR, AI_OVR_CAP));
  const delta = next - ovr;
  team.carPerformance = next;
  if (!team.specs || typeof team.specs !== "object") team.specs = {};
  for (const key of ["aero", "chassis", "reliability"]) {
    const cur = Number(team.specs[key]);
    if (!Number.isFinite(cur)) { team.specs[key] = next; continue; }
    const ceiling = Math.max(Math.min(cur, SPEC_CAP), Math.min(SPEC_CAP, next + SPEC_ABOVE_OVR));
    team.specs[key] = r1(clamp(cur + delta, SPEC_FLOOR, ceiling));
  }
  team.specs.ovr = next;
  return delta;
}

/**
 * Offseason car development for every AI team, by finishing position.
 * @param {object} state
 * @param {string[]} finalOrder constructor names in official order
 */
export function developAiCars(state, finalOrder, rng = Math.random) {
  const teams = allTeams(state);
  const order = finalOrder?.length ? finalOrder : getFinalConstructorOrder(state);
  const n = Math.max(order.length, teams.length);
  for (const t of state.aiTeams || []) {
    const idx = order.indexOf(t.name);
    const atr = getAtrMultiplier(idx === -1 ? n - 1 : idx, n);
    t.atrMultiplier = atr;
    developAiCar(t, atr, rng);
  }
}

// ─── Driver progression ──────────────────────────────────────────────────────
/**
 * Expected rating change per season from age alone (age during the season
 * just finished). Young drivers improve, 26–31 is the peak plateau, decline
 * starts after 33 and speeds up after 36.
 */
export function ageCurveDelta(age) {
  const a = Number.isFinite(age) ? age : 27;
  if (a <= 20) return 2.0;
  if (a < 24) return 2.0 - (a - 20) * 0.3;   // 21: 1.7 … 23: 1.1
  if (a < 26) return 0.6;
  if (a <= 31) return 0.15;
  if (a <= 33) return -0.3;
  if (a <= 36) return -0.8 - (a - 34) * 0.2; // 34: -0.8 … 36: -1.2
  return Math.max(-3.0, -1.6 - (a - 37) * 0.35);
}

/** Results component: champion +0.6, median 0, last -0.6. Unranked drivers -0.2. */
export function performanceDelta(percentile) {
  if (percentile == null || !Number.isFinite(percentile)) return -0.2;
  return (clamp(percentile, 0, 1) - 0.5) * 1.2;
}

// Experience protects racecraft/consistency/tyre management from the age decline.
const DECLINE_WEIGHT = { pace: 1, quali: 1, wet: 0.8, racecraft: 0.6, consistency: 0.5, tyre: 0.5, overtaking: 0.8, defending: 0.5 };

/**
 * One season of progression for one driver. Mutates and returns the change.
 * @param {object} d driver
 * @param {{ percentile?: number|null, rng?: () => number, ageUp?: boolean }} opts
 */
export function progressDriver(d, { percentile = null, rng = Math.random, ageUp = true, perfScale = 1 } = {}) {
  const age = typeof d.age === "number" ? d.age : 27;
  // Each driver's own curve: some peak early, some late, some last longer
  const ageDelta = ageCurveDelta(careerAge(d));
  // perfScale < 1 when race-by-race development already rewarded this season's results
  const perf = performanceDelta(percentile) * perfScale;
  const ceiling = Number.isFinite(d.potentialCeiling) ? Math.max(d.potentialCeiling + 3, 0) : DRIVER_STAT_MAX;
  // Room to grow toward dynamic potential, used only after a season that earned it
  const push = potentialPush(d);
  let total = 0, count = 0;
  for (const k of DRIVER_STAT_KEYS) {
    if (typeof d[k] !== "number") continue;
    const ageK = ageDelta < 0 ? ageDelta * (DECLINE_WEIGHT[k] ?? 1) : ageDelta;
    let change = ageK + perf + push + (rng() - 0.5) * 0.8;
    // Growth slows near the driver's ceiling and the global max.
    if (change > 0) {
      const room = Math.min(ceiling, DRIVER_STAT_MAX) - d[k];
      change = room <= 0 ? 0 : change * clamp(room / 6, 0.15, 1);
    }
    const next = r1(clamp(d[k] + change, DRIVER_STAT_MIN, DRIVER_STAT_MAX));
    total += next - d[k]; count += 1;
    d[k] = next;
  }
  const removed = enforceBaseCap(d);
  const avg = count ? (total - removed * count) / count : 0;
  if (typeof d.market === "number") {
    const ageMarket = age >= 34 ? -1 : 0;
    d.market = r1(clamp(d.market + avg * 2 + ageMarket, 10, 99));
  }
  if (ageUp && typeof d.age === "number") d.age += 1;
  return avg;
}

/**
 * Progress every driver on a team roster (race + reserve, player + AI).
 * Drivers in `skip` were already aged and developed this offseason (the
 * market's season end does that for free agents) and are left alone.
 */
export function progressRosterDrivers(state, driverOrder, { rng = Math.random, skip = null } = {}) {
  const order = driverOrder?.length ? driverOrder : getFinalDriverOrder(state);
  const total = order.length;
  const done = new Set();
  for (const t of allTeams(state)) {
    for (const d of [...(t.drivers || []), ...(t.reserveDriver ? [t.reserveDriver] : [])]) {
      if (!d || done.has(d) || skip?.has(d)) continue;
      done.add(d);
      const idx = order.indexOf(d.name);
      const percentile = idx === -1 || !total ? null : (total - idx) / total;
      const perfScale = hadInSeasonDevelopment(d, state.season?.year || 1) ? 0.5 : 1;
      progressDriver(d, { percentile, rng, perfScale });
    }
  }
}

// ─── End-of-season finance ───────────────────────────────────────────────────
/**
 * Prize money, TV rights and ATR allowance by official classification, plus
 * the player's sponsor payouts. Money is paid once per season
 * (season.reportProcessed); the report is returned every call.
 * @returns {{ report: object|null, changed: boolean }}
 */
export function processEndOfSeasonFinancials(state) {
  if (!state.team) return { report: null, changed: false };
  const order = state.season?.finalClassification?.year === (state.season?.year || 1)
    ? state.season.finalClassification.teams
    : getFinalConstructorOrder(state);
  const byName = new Map(allTeams(state).map((t) => [t.name, t]));
  const teamList = order.map((n) => byName.get(n)).filter(Boolean);
  for (const t of allTeams(state)) if (!teamList.includes(t)) teamList.push(t);

  const alreadyProcessed = state.season.reportProcessed === state.season.year;
  const n = teamList.length;
  let playerReport = null;

  teamList.forEach((team, index) => {
    const pos = index + 1;
    const prize = PRIZE_MONEY[index] ?? PRIZE_MONEY[PRIZE_MONEY.length - 1];
    const tvRights = TV_RIGHTS_SHARE[index] ?? TV_RIGHTS_SHARE[TV_RIGHTS_SHARE.length - 1];
    const atrMultiplier = getAtrMultiplier(index, n);
    team.atrMultiplier = atrMultiplier;
    if (!alreadyProcessed) team.budget = r1((team.budget || 0) + prize + tvRights);

    // Sponsor contracts: season-end performance clauses (constructors' place,
    // points, drivers' title). Contracts from older saves keep the old renewal
    // payout instead, so nothing is paid twice. Per-race income is already in
    // the race reports; AI teams receive their contract value here.
    const contracts = SPONSOR_SLOTS.map((slot) => team.sponsorSlots?.[slot.key]).filter(Boolean);
    const champion = getChampionTeam(state);
    const points = teamPoints(state, team.name);
    const legacy = contracts.filter((c) => c.legacyPayout);
    const modern = contracts.filter((c) => !c.legacyPayout);
    const ctx = { year: state.season?.year || 1, position: pos, points, driversChampion: champion === team.name };
    const clauses = alreadyProcessed ? { total: 0, lines: [] } : paySeasonBonuses(modern, ctx);

    if (team !== state.team) {
      if (!alreadyProcessed) {
        const annual = modern.reduce((s, c) => s + (c.annualValue || 0), 0) + legacy.reduce((s, c) => s + (c.monthlyIncome || 0) * 24, 0);
        team.budget = r1((team.budget || 0) + annual + clauses.total);
      }
    }

    if (team === state.team) {
      let sponsorTotal = 0;
      const sponsorDetails = [];
      legacy.forEach((sponsor) => {
        const payout = r1((sponsor.monthlyIncome || 0) * 5 + (sponsor.performanceBonus || 0) * ((sponsor.relationshipLevel || 100) / 100) * 2);
        sponsorTotal += payout;
        sponsorDetails.push({ name: sponsor.name, slot: SLOT_BY_KEY[sponsor.slotKey]?.label || "Sponsor", payout });
        if (!alreadyProcessed) state.team.budget = r1(state.team.budget + payout);
      });
      clauses.lines.forEach((l) => {
        sponsorTotal += l.amount;
        sponsorDetails.push({ name: l.sponsor, slot: l.label, payout: l.amount });
      });
      if (!alreadyProcessed) state.team.budget = r1(state.team.budget + clauses.total);
      sponsorTotal = r1(sponsorTotal);
      const carRank = [...teamList].sort((a, b) => b.carPerformance - a.carPerformance).indexOf(team) + 1;
      const performanceEvaluation = pos < carRank ? "Overperformed car rank" : pos > carRank ? "Underperformed car rank" : "Met expectations";
      playerReport = { position: pos, carRank, performanceEvaluation, prize, tvRights, atrMultiplier, sponsorTotal, sponsorDetails };
    }
  });

  if (!alreadyProcessed) {
    recordSeasonPositions(state, teamList.map((t) => t.name));
    state.season.reportProcessed = state.season.year;
  }
  return { report: playerReport, changed: !alreadyProcessed };
}

// ─── Step 1: season end (offseason screen opens) ─────────────────────────────
function knownDrivers(state) {
  const list = [...DRIVER_POOL];
  for (const t of allTeams(state)) list.push(...(t.drivers || []), ...(t.reserveDriver ? [t.reserveDriver] : []));
  return list.filter(Boolean);
}

/**
 * Season-end processing. Safe to call any number of times: each part is
 * guarded per season. Call it from an event/navigation handler, never from
 * inside a React render.
 * @returns {{ report: object|null, changed: boolean }} changed → caller should save
 */
export function runSeasonEnd(state) {
  const year = state.season?.year || 1;
  snapshotFinalClassification(state);
  // Season awards are judged on the season as raced: before the market ages or moves anyone
  const awards = processSeasonAwards(state);
  const fin = processEndOfSeasonFinancials(state);
  // The World Champion decides on number 1 (an AI champion decides now)
  const championBefore = state.driverNumbers?.champion?.season === year;
  const champion = openChampionDecision(state, state.season?.finalClassification?.drivers?.[0] || null);
  // Rookie FP1 outings still owed are fined, once per season
  const rookieAssessedBefore = Boolean(state.rookieFp1?.seasons?.[year]?.assessed);
  const rookieFines = assessSeasonCompliance(state, year);

  // The market's season end ages and develops free agents/prospects. Record
  // who it touched so the rollover does not age them a second time if they
  // are signed during the offseason.
  const before = new Map(knownDrivers(state).map((d) => [d, d.age]));
  const market = processMarketSeasonEnd(state);
  if (market.processed) {
    const aged = state.season.marketAgedDrivers || [];
    for (const [d, age] of before) if (typeof age === "number" && d.age > age && !aged.includes(d.name)) aged.push(d.name);
    state.season.marketAgedDrivers = aged;
  }
  const changed = fin.changed || market.processed || Boolean(awards?.processed) || (!championBefore && Boolean(champion)) || !rookieAssessedBefore;
  return { report: fin.report, changed, year, awards, rookieFines };
}

// ─── Step 2: rollover (player starts the next season) ────────────────────────
/**
 * Development and progression for the season just finished. Must run before
 * standings are reset. Guarded so it runs once per season.
 * @param {object} state
 * @param {{ upcomingCalendar?: any[], rng?: () => number }} [opts]
 * @returns {{ processed: boolean }}
 */
export function applySeasonRollover(state, { upcomingCalendar = null, rng = Math.random } = {}) {
  const year = state.season?.year || 1;
  if (state.seasonRolloverYear === year) return { processed: false };
  const snap = snapshotFinalClassification(state);

  developAiCars(state, snap.teams, rng);

  const marketAged = new Set(state.season?.marketAgedDrivers || []);
  const skip = new Set();
  for (const t of allTeams(state)) {
    for (const d of [...(t.drivers || []), ...(t.reserveDriver ? [t.reserveDriver] : [])]) {
      if (d && marketAged.has(d.name)) skip.add(d);
    }
  }
  // Dynamic potential is reviewed on the season just finished, before aging and development
  const review = processSeasonRatings(state, year, snap.drivers || []);
  if (state.season) state.season.potentialReview = review;
  progressRosterDrivers(state, snap.drivers, { rng, skip });
  recordSeasonEndDevelopment(state, year);
  // Permanent award rewards (World Champion, Driver of the Year, Future Star, Young DOTW
  // milestones) land after the age curve, once each (ledger in state.driverAwards.rewards)
  if (state.season) state.season.awardRewards = applySeasonAwardRewards(state, year);

  processSeasonDevelopment(state, { finalOrder: snap.teams, upcomingCalendar });

  state.seasonRolloverYear = year;
  return { processed: true };
}
