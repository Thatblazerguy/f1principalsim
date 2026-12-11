import test from 'node:test';
import assert from 'node:assert/strict';
import { Driver } from '../game/driver.js';
import { processRaceDevelopment, computeOVRExact, DEV_ATTRIBUTE_KEYS, ensureDriverDev } from '../game/driverDevelopment.js';
import { progressDriver } from '../game/seasonRollover.js';
import { buildPaceProfile } from '../game/paceModel.js';
import { state, getSerializedState, hydrateState } from '../state.js';
import {
  baseOVR, baseOVRExact, effectiveOVR, potentialRating, formModifier, ratingSummary, ensureRatingState,
  updateForm, regressForm, updateDynamicPotential, enforceBaseCap, toUnits, toRating,
  BASE_OVR_MAX, UNIT_CAP, juniorPotentialReview, potentialTrend,
} from '../game/driverRatings.js';

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Driver whose Base OVR is `rating` (rating scale), every attribute equal. */
const mk = (name, rating = 80, age = 22, potential = null) => {
  const u = toUnits(rating);
  const d = new Driver(name, u, u, u, u, u, u, 70, 5, age, 'F1');
  d.overtaking = u; d.defending = u;
  d.hiddenTraits = { workEthic: 75, professionalism: 75, pressureResistance: 70 };
  d.potentialCeiling = toUnits(potential ?? Math.min(99, rating + 4));
  ensureDriverDev(d);
  ensureRatingState(d);
  return d;
};

const perf = (overall, extra = {}) => ({ overall, raceScore: overall, mateScore: overall, win: false, podium: false, faultDnf: false, ...extra });

/** Fill one season of graded races into the driver's development history. */
function season(d, year, p, { races = 20, wins = 0, podiums = 0 } = {}) {
  for (let i = 0; i < races; i++) {
    d.dev.history.push({ kind: 'race', season: year, round: i + 1, ovr: computeOVRExact(d), perf: perf(p, { win: i < wins, podium: i < Math.max(wins, podiums) }) });
    updateForm(d, perf(p), `${year}:${i + 1}`);
  }
}

/** A full career season: races, potential review, then the offseason development. */
function careerSeason(d, year, p, { position = null, wins = 0, podiums = 0, percentile = 0.5 } = {}) {
  season(d, year, p, { wins, podiums });
  const review = updateDynamicPotential(d, year, { position, field: 22 });
  progressDriver(d, { percentile, rng: () => 0.5 });
  return review;
}

const fullForm = (d, p = 1.2, n = 10) => { for (let i = 0; i < n; i++) updateForm(d, perf(p), `F${i}`); };

// ─── 1–3: Base OVR cap and Effective OVR ─────────────────────────────────────

test('1. a 95 Base OVR driver reaches 100 Effective OVR in exceptional form', () => {
  const d = mk('Peak Driver', 95, 28, 97);
  assert.equal(baseOVR(d), 95);
  fullForm(d);
  assert.equal(d.ratingState.form.tier, 'exceptional');
  assert.equal(formModifier(d), 5);
  assert.equal(effectiveOVR(d), 100);
  assert.equal(baseOVR(d), 95, 'form never touches Base OVR');
});

test('2. Base OVR can never be pushed permanently above 95', () => {
  const d = mk('Capped Driver', 95, 20, 99);
  for (let y = 1; y <= 6; y++) careerSeason(d, y, 0.9, { position: 1, wins: 10, percentile: 1 });
  assert.ok(baseOVRExact(d) <= BASE_OVR_MAX);
  assert.ok(computeOVRExact(d) <= UNIT_CAP + 0.01);
  // Direct attribute inflation is trimmed back by the cap
  DEV_ATTRIBUTE_KEYS.forEach((k) => { d[k] += 5; });
  enforceBaseCap(d);
  assert.ok(baseOVRExact(d) <= BASE_OVR_MAX);
});

test('3. a driver with 99 potential develops towards 95 Base OVR', () => {
  const d = mk('Wonderkid', 84, 19, 99);
  const start = baseOVR(d);
  for (let y = 1; y <= 8; y++) careerSeason(d, y, 0.5, { position: 3, podiums: 8, percentile: 0.9 });
  assert.ok(baseOVR(d) >= 92, `reached ${baseOVR(d)} from ${start}`);
  assert.ok(baseOVR(d) <= 95);
});

// ─── 4–6, 12: Dynamic potential ──────────────────────────────────────────────

test('4. an 85-potential driver can rise to 90, then 95 potential and beyond', () => {
  const d = mk('Late Bloomer', 78, 21, 85);
  assert.equal(potentialRating(d), 85);
  careerSeason(d, 1, 0.55, { podiums: 6, percentile: 0.8 });
  careerSeason(d, 2, 0.6, { wins: 3, podiums: 10, position: 3, percentile: 0.9 });
  assert.ok(potentialRating(d) >= 90, `after two exceptional seasons: ${potentialRating(d)}`);
  careerSeason(d, 3, 0.65, { wins: 8, podiums: 14, position: 1, percentile: 1 });
  careerSeason(d, 4, 0.65, { wins: 8, podiums: 14, position: 1, percentile: 1 });
  assert.ok(potentialRating(d) >= 95, `after titles: ${potentialRating(d)}`);
  const r = ratingSummary(d);
  assert.equal(r.originalPotential, 85);
  assert.ok(r.potentialChange >= 10);
});

test('5. a young driver with sustained exceptional results becomes a generational talent', () => {
  const d = mk('Rookie Phenom', 78, 19, 85);
  for (let y = 1; y <= 7; y++) careerSeason(d, y, 0.65, { wins: y > 2 ? 8 : 1, podiums: 12, position: y > 2 ? 1 : 4, percentile: y > 2 ? 1 : 0.85 });
  assert.ok(baseOVR(d) >= 93, `Base OVR ${baseOVR(d)}`);
  assert.ok(potentialRating(d) >= 97, `potential ${potentialRating(d)}`);
});

test('6. consistently poor seasons lower potential', () => {
  const d = mk('Fading Hope', 82, 23, 92);
  const before = potentialRating(d);
  for (let y = 1; y <= 3; y++) careerSeason(d, y, -0.45, { percentile: 0.1 });
  assert.ok(potentialRating(d) <= before - 4, `${before} → ${potentialRating(d)}`);
  assert.ok(potentialRating(d) >= baseOVR(d), 'never below Base OVR');
  assert.equal(ratingSummary(d).potentialTrend, 'down');
});

test('12. potential does not guarantee development', () => {
  const d = mk('Wasted Talent', 80, 33, 97);
  const start = baseOVRExact(d);
  for (let y = 1; y <= 3; y++) careerSeason(d, y, -0.3, { percentile: 0.15 });
  assert.ok(baseOVRExact(d) <= start, `stayed at or below ${start}: ${baseOVRExact(d)}`);
  assert.ok(potentialRating(d) < 97);
});

test('potential grows gradually: one great race moves nothing, one season is capped', () => {
  const d = mk('One Hit', 80, 22, 85);
  d.dev.history.push({ kind: 'race', season: 1, round: 1, ovr: computeOVRExact(d), perf: perf(1.2, { win: true, podium: true }) });
  assert.equal(updateDynamicPotential(d, 1, {}).delta, 0, 'one race is not a season');
  const e = mk('Big Year', 80, 22, 85);
  season(e, 1, 1.2, { wins: 20 });
  assert.ok(updateDynamicPotential(e, 1, { position: 1 }).delta <= 5);
});

// ─── 7–10: Form ──────────────────────────────────────────────────────────────

const track = { name: 'Test', baseTime: 90, tyreWear: 1.2 };
const team = { name: 'Team', carPerformance: 88, specs: { ovr: 88, aero: 88, chassis: 88, reliability: 88 } };

test('7–8. form gives a measurable but controlled simulation edge', () => {
  const neutral = mk('Form Test', 88, 27);
  const hot = mk('Form Test', 88, 27);
  const cold = mk('Form Test', 88, 27);
  fullForm(hot, 1.2);
  fullForm(cold, -1);
  const pn = buildPaceProfile({ team, driver: neutral, track });
  const ph = buildPaceProfile({ team, driver: hot, track });
  const pc = buildPaceProfile({ team, driver: cold, track });
  assert.ok(ph.driverDelta < pn.driverDelta, 'exceptional form is faster');
  assert.ok(pc.driverDelta > pn.driverDelta, 'poor form is slower');
  assert.ok(ph.consistency > pn.consistency && pc.consistency < pn.consistency, 'form moves error-proneness too');
  // Controlled: +5 form is worth less than 4 car OVR points
  const gain = pn.driverDelta - ph.driverDelta;
  assert.ok(gain > 0.1 && gain < 4 * 0.075, `form gain ${gain.toFixed(3)}s/lap`);
});

test('9. form updates after every race weekend', () => {
  const a1 = mk('Alpha One', 85, 24), a2 = mk('Alpha Two', 85, 24), b1 = mk('Beta One', 85, 24), b2 = mk('Beta Two', 85, 24);
  a1._team = a2._team = 'Alpha'; b1._team = b2._team = 'Beta';
  const s = { team: { name: 'Alpha', drivers: [a1, a2] }, aiTeams: [{ name: 'Beta', drivers: [b1, b2] }], season: { year: 1, round: 1 } };
  const rec = (round, order) => ({
    round, season: 1, name: `GP ${round}`, weather: 'dry',
    driverResults: order.map((d, i) => ({ name: d.name, team: d._team, finishPos: i + 1, gridPos: i + 1, points: [25, 18, 15, 12][i], retired: false, classified: true })),
    teamResults: [{ team: 'Alpha', carPerformance: 85 }, { team: 'Beta', carPerformance: 85 }],
  });
  // Same car: Alpha One wins every time, their teammate trails home last
  for (let r = 1; r <= 4; r++) processRaceDevelopment(s, rec(r, [a1, b1, b2, a2]));
  assert.equal(a1.ratingState.form.history.length, 4);
  assert.ok(a1.ratingState.form.score > 0, `winner ${a1.ratingState.form.score}`);
  assert.ok(a2.ratingState.form.score < 0, `beaten teammate ${a2.ratingState.form.score}`);
  assert.ok(formModifier(a1) > formModifier(a2));
  assert.equal(a1.ratingState.form.lastKey, '1:4');
  processRaceDevelopment(s, rec(4, [a1, b1, b2, a2]));
  assert.equal(a1.ratingState.form.history.length, 4, 'same weekend is not counted twice');
});

test('10. form regresses toward neutral, and one bad weekend does not wreck good form', () => {
  const d = mk('Steady', 85, 26);
  fullForm(d, 0.9);
  const peak = d.ratingState.form.score;
  updateForm(d, perf(-1), 'bad');
  assert.ok(formModifier(d) >= 0, `one bad race keeps form at ${d.ratingState.form.tier}`);
  let last = d.ratingState.form.score;
  for (let i = 0; i < 8; i++) {
    updateForm(d, perf(0), `n${i}`);
    assert.ok(Math.abs(d.ratingState.form.score) <= Math.abs(last) + 1e-9);
    last = d.ratingState.form.score;
  }
  assert.ok(Math.abs(last) < peak * 0.25);
  fullForm(d, 0.9);
  regressForm(d, 0.5);
  assert.ok(d.ratingState.form.score < peak);
});

// ─── 11: Individual trajectories ─────────────────────────────────────────────

test('11. drivers with identical ratings develop differently', () => {
  const names = ['Ava Stone', 'Ben Hart', 'Cleo Marsh', 'Dan Reyes', 'Eli Novak', 'Finn Duarte'];
  const finals = names.map((n) => {
    const d = mk(n, 80, 21, 92);
    for (let y = 1; y <= 4; y++) careerSeason(d, y, 0.2, { podiums: 2, percentile: 0.6 });
    return baseOVRExact(d);
  });
  assert.ok(new Set(finals.map((v) => v.toFixed(1))).size >= 3, `outcomes: ${finals.join(', ')}`);
});

// ─── 13: Save compatibility ──────────────────────────────────────────────────

test('13. existing saves load: neutral form, original potential set, ratings untouched', () => {
  const d = new Driver('Legacy Driver', 90, 89, 88, 87, 86, 88, 80, 10, 27, 'F1');
  const t = { name: 'Legacy', drivers: [d], reserveDriver: null, budget: 50 };
  state.team = t;
  state.aiTeams = [];
  const saved = JSON.parse(getSerializedState());
  delete saved.team.drivers[0].ratingState; // a save from before this system
  const attrsBefore = DEV_ATTRIBUTE_KEYS.map((k) => saved.team.drivers[0][k]);
  assert.ok(hydrateState(saved));
  const loaded = state.team.drivers[0];
  assert.deepEqual(DEV_ATTRIBUTE_KEYS.map((k) => loaded[k]), attrsBefore);
  assert.equal(loaded.ratingState.form.tier, 'neutral');
  assert.equal(loaded.ratingState.originalPotential, potentialRating(loaded));
  // And the new fields survive a save/load round trip
  fullForm(loaded, 1);
  const again = JSON.parse(getSerializedState());
  hydrateState(again);
  assert.equal(state.team.drivers[0].ratingState.form.tier, loaded.ratingState.form.tier);
});

test('rating scale: 98 attribute units is 95, conversions round-trip', () => {
  assert.equal(Math.round(toRating(98)), 95);
  assert.ok(Math.abs(toRating(toUnits(87.3)) - 87.3) < 1e-9);
});

test('juniors: potential reacts to junior championship results', () => {
  const champ = mk('Junior Champ', 70, 18); champ.potentialCeiling = 85;
  const back = mk('Junior Back', 70, 22); back.potentialCeiling = 85;
  const a = juniorPotentialReview(champ, 1, { pos: 1, field: 20, wins: 5, podiums: 9, starts: 20, tier: 3, current: 70 });
  const b = juniorPotentialReview(back, 1, { pos: 19, field: 20, wins: 0, podiums: 0, starts: 20, tier: 3, current: 70 });
  assert.ok(a.delta > 0 && champ.potentialCeiling > 85, `champion ${a.delta}`);
  assert.ok(b.delta < 0 && back.potentialCeiling < 85, `back marker ${b.delta}`);
  assert.equal(potentialTrend(champ), 'up');
  assert.equal(potentialTrend(back), 'down');
  assert.equal(juniorPotentialReview(champ, 1, { pos: 1, field: 20, starts: 20 }), null, 'once per season');
});

test('F1 race drivers outrank F2/F3, apart from a few standouts at the bottom of the grid', async () => {
  const { drivers, JUNIOR_CEILING_RANK } = await import('../data/drivers.js');
  const race = drivers.filter((d) => d.category === 'F1' && / Race$/.test(d.roleLabel ?? '')).map(baseOVRExact).sort((a, b) => a - b);
  const juniors = drivers.filter((d) => d.category === 'F2').map(baseOVRExact).sort((a, b) => b - a);
  assert.ok(juniors[0] < race[JUNIOR_CEILING_RANK - 1], `best junior ${juniors[0]} must stay under race driver #${JUNIOR_CEILING_RANK} from the bottom`);
  const aboveWeakest = juniors.filter((v) => v > race[0]).length;
  assert.ok(aboveWeakest <= 3, `${aboveWeakest} juniors above the weakest race driver`);
  assert.ok(juniors[Math.floor(juniors.length / 2)] < race[0], 'the typical junior is below the whole grid');
  for (const d of drivers.filter((x) => x.category === 'F2')) assert.ok(potentialRating(d) >= baseOVR(d));
});
