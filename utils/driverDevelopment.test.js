import test from 'node:test';
import assert from 'node:assert/strict';
import { Driver } from '../game/driver.js';
import {
  computeOVRExact, ensureDriverDev, evaluateRacePerformance, processRaceDevelopment,
  startTraining, cancelTraining, quoteTraining, recordSeasonEndDevelopment,
  RACE_GROWTH_SEASON_CAP, TRAINING_GROWTH_SEASON_CAP, DEV_ATTRIBUTES,
  expectedResults, experienceGrowthFactor, resultsModelInfo,
} from '../game/driverDevelopment.js';
import {
  setRaceIntelModel, resetRaceIntelModel, raceIntelActive, decideAiRace, getRaceIntelStatus, pitCall,
} from '../game/ai/raceIntelligence.js';

const mk = (name, rating = 82, age = 21, extra = {}) => {
  const d = new Driver(name, rating, rating, rating, rating, rating, rating, 70, 5, age, 'F1');
  d.potentialCeiling = extra.potential ?? 92;
  d.hiddenTraits = { workEthic: 75, professionalism: 75, pressureResistance: 70 };
  return d;
};

function world() {
  const a1 = mk('Alpha One', 84, 20), a2 = mk('Alpha Two', 80, 30);
  const b1 = mk('Beta One', 86, 26), b2 = mk('Beta Two', 83, 34);
  const team = { name: 'Alpha', drivers: [a1, a2], budget: 20 };
  const ai = { name: 'Beta', drivers: [b1, b2] };
  return { team, aiTeams: [ai], season: { year: 1, round: 1 }, notifications: [], a1, a2, b1, b2 };
}

function record(round, order, { weather = 'dry', grid = null } = {}) {
  return {
    round, season: 1, name: `GP ${round}`, weather,
    driverResults: order.map((d, i) => ({ name: d.name, team: d._team, finishPos: i + 1, gridPos: grid ? grid.indexOf(d) + 1 : i + 1, points: [25, 18, 15, 12][i] || 0, retired: false, classified: true })),
    teamResults: [{ team: 'Alpha', carPerformance: 84 }, { team: 'Beta', carPerformance: 90 }],
  };
}

const tag = (s) => { s.a1._team = s.a2._team = 'Alpha'; s.b1._team = s.b2._team = 'Beta'; return s; };

test('OVR weights sum to 1 and legacy drivers get overtaking/defending without changing their rating much', () => {
  const sum = DEV_ATTRIBUTES.reduce((s, a) => s + a.weight, 0);
  assert.ok(Math.abs(sum - 1) < 1e-9);
  const legacy = { name: 'Old Save', pace: 88, quali: 86, racecraft: 85, consistency: 84, tyre: 83, wet: 80, age: 28 };
  const oldAvg = (88 + 86 + 85 + 84 + 83 + 80) / 6;
  ensureDriverDev(legacy);
  assert.ok(Number.isFinite(legacy.overtaking) && Number.isFinite(legacy.defending));
  assert.ok(Math.abs(computeOVRExact(legacy) - oldAvg) < 1.5);
  // Deterministic: the same name always derives the same values
  const again = { ...legacy, overtaking: undefined, defending: undefined, dev: undefined };
  ensureDriverDev(again);
  assert.equal(again.overtaking, legacy.overtaking);
});

test('a race is processed once, deterministically', () => {
  const run = () => {
    const s = tag(world());
    const rec = record(1, [s.a1, s.b1, s.b2, s.a2]);
    const first = processRaceDevelopment(s, rec, null);
    const second = processRaceDevelopment(s, rec, null);
    return { s, first, second };
  };
  const x = run(), y = run();
  assert.equal(x.first.processed, true);
  assert.equal(x.second.processed, false, 'duplicate boost blocked');
  assert.equal(x.s.a1.dev.history.length, 1);
  assert.deepEqual(x.s.a1.dev.history, y.s.a1.dev.history, 'same inputs, same development');
});

test('a young driver winning in a slower car improves; a poor race costs confidence but no rating', () => {
  const s = tag(world());
  const before = computeOVRExact(s.a1);
  processRaceDevelopment(s, record(1, [s.a1, s.b1, s.b2, s.a2]), null);
  assert.ok(computeOVRExact(s.a1) > before);
  assert.ok(s.a1.dev.confidence > 60);

  const vet = computeOVRExact(s.a2);
  const conf = s.a2.dev.confidence;
  processRaceDevelopment(s, record(2, [s.b1, s.b2, s.a1, s.a2]), null);
  assert.ok(computeOVRExact(s.a2) >= vet, 'poor results never take rating away mid-season');
  assert.ok(s.a2.dev.confidence < conf);
});

test('race growth is capped per season and stops at potential', () => {
  const s = tag(world());
  for (let r = 1; r <= 60; r++) processRaceDevelopment(s, record(r, [s.a1, s.b1, s.b2, s.a2]), null);
  assert.ok(s.a1.dev.seasonGain['1'].race <= RACE_GROWTH_SEASON_CAP + 1e-9);
  const capped = mk('At Ceiling', 90, 20, { potential: 90 });
  capped._team = 'Alpha';
  const s2 = { team: { name: 'Alpha', drivers: [capped] }, aiTeams: [], season: { year: 1 } };
  const ovr = computeOVRExact(capped);
  processRaceDevelopment(s2, { round: 1, season: 1, name: 'X', driverResults: [{ name: capped.name, team: 'Alpha', finishPos: 1, gridPos: 1, points: 25, retired: false, classified: true }], teamResults: [{ team: 'Alpha', carPerformance: 80 }] });
  assert.equal(computeOVRExact(capped), ovr);
});

test('evaluateRacePerformance blames driver errors, not mechanical failures', () => {
  const s = tag(world());
  const rec = record(1, [s.b1, s.b2, s.a2, s.a1]);
  rec.driverResults[3].retired = true; rec.driverResults[3].classified = false;
  const mech = evaluateRacePerformance(rec, s.a1.name, { dnfReason: 'Engine failure', mistakes: 0 });
  const crash = evaluateRacePerformance(rec, s.a1.name, { dnfReason: 'Collision damage', mistakes: 0 });
  assert.equal(mech.raceScore, 0);
  assert.ok(crash.raceScore < 0);
});

test('training costs money, delivers gradually, respects the cap and can be stopped', () => {
  const s = tag(world());
  const q = quoteTraining(s.a1, 'quali-sim', 'standard', s);
  const res = startTraining(s, s.a1, 'quali-sim', 'standard');
  assert.equal(res.ok, true);
  assert.equal(s.team.budget, 20 - q.cost);
  assert.equal(startTraining(s, s.a1, 'tyre-clinic').ok, false, 'one programme at a time');
  assert.equal(startTraining(s, s.b1, 'tyre-clinic').ok, false, 'only own drivers');

  const quali = s.a1.quali;
  processRaceDevelopment(s, record(1, [s.b1, s.b2, s.a1, s.a2]), null);
  assert.ok(s.a1.quali > quali);
  assert.equal(s.a1.dev.training.racesDone, 1);
  for (let r = 2; r <= 3; r++) processRaceDevelopment(s, record(r, [s.b1, s.b2, s.a1, s.a2]), null);
  assert.equal(s.a1.dev.training, null, 'programme completes after its races');
  assert.equal(s.a1.dev.trainingLog[0].status, 'completed');
  assert.ok(s.a1.dev.seasonGain['1'].training <= TRAINING_GROWTH_SEASON_CAP);

  startTraining(s, s.a2, 'defending');
  assert.equal(cancelTraining(s, s.a2).ok, true);
  assert.equal(s.a2.dev.training, null);

  s.team.budget = 0.1;
  assert.equal(startTraining(s, s.a2, 'wet-days').ok, false, 'needs the budget');
});

test('season end records a history point once', () => {
  const s = tag(world());
  processRaceDevelopment(s, record(1, [s.a1, s.b1, s.b2, s.a2]), null);
  recordSeasonEndDevelopment(s, 1);
  recordSeasonEndDevelopment(s, 1);
  assert.equal(s.a1.dev.history.filter((h) => h.kind === 'season').length, 1);
});

test('race intelligence: bundled model loads, bad models are rejected, setting turns it off', () => {
  assert.equal(getRaceIntelStatus().available, true);
  assert.equal(setRaceIntelModel({ version: 99 }), false);
  assert.equal(raceIntelActive({ season: { rules: {} } }), true);
  assert.equal(raceIntelActive({ season: { rules: { mlStrategy: false } } }), false);
  const call = pitCall({ life_frac: 1.2, sc: 1, needs_compound: 1 });
  assert.ok(call.p > 0 && call.p < 1 && call.reasons.length > 0 && call.confidence >= 0);
  resetRaceIntelModel();
});

test('race intelligence never breaks the rulebook', () => {
  const profile = { tyreSkill: 85, racecraft: 85, consistency: 85, baseTime: 90, trackWear: 1, wearMult: 1, staticDelta: 0, isWet: false };
  const d = decideAiRace({ tyreAge: 10, life: 30, compound: 'Hard', usedCompounds: ['Hard'], position: 5, field: 20, gapAhead: 5, gapBehind: 5, profile },
    { lap: 50, totalLaps: 58, sc: false, vsc: false, isWet: false, difficulty: 0.5 });
  assert.equal(d.pit, true);
  assert.equal(d.kind, 'rule');
  const end = decideAiRace({ tyreAge: 40, life: 20, compound: 'Soft', usedCompounds: ['Hard', 'Soft'], position: 5, field: 20, gapAhead: 5, gapBehind: 5, profile },
    { lap: 57, totalLaps: 58, sc: false, vsc: false, isWet: false, difficulty: 0.5 });
  assert.equal(end.pit, false, 'no stop in the last two laps');
});

test('results models (real 1990–2022 results) grade races sensibly', () => {
  assert.ok(resultsModelInfo(), 'bundled results models load');
  const fast = expectedResults(0, 20), slow = expectedResults(1, 20);
  assert.ok(fast.learned && fast.finish < slow.finish && fast.grid < slow.grid);
  assert.ok(fast.finish >= 1 && slow.finish <= 20);
  // Starting further back lowers the expected finish for the same car
  assert.ok(expectedResults(0.5, 20, 3).fromGrid < expectedResults(0.5, 20, 15).fromGrid);
  // Fewer classified cars compress the expectation
  assert.ok(expectedResults(1, 20, null, 15).finish <= 15);
});

test('learning curve: debutants learn fastest, settled drivers at 1', () => {
  const f = [0, 5, 10, 40, 100, 300].map(experienceGrowthFactor);
  assert.ok(f[0] > 1.3 && f[0] <= 1.5);
  for (let i = 1; i < f.length; i++) assert.ok(f[i] <= f[i - 1] + 1e-9);
  assert.equal(f[5], 1);
});
