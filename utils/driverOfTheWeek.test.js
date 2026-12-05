import test from 'node:test';
import assert from 'node:assert/strict';
import { Driver } from '../game/driver.js';
import { computeOVR } from '../game/driverDevelopment.js';
import { buildPaceProfile } from '../game/paceModel.js';
import {
  scoreDriverOfTheWeek, processDriverOfTheWeek, getActiveBoost, driverBoost, effectiveOverall,
  awardHistory, nextWeekend, DOTW_CONFIG,
} from '../game/driverOfTheWeek.js';

// 20-car field: 10 teams, car performance falling from team T0 (fastest) to T9.
const TEAMS = Array.from({ length: 10 }, (_, i) => ({ team: `T${i}`, carPerformance: 95 - i * 1.5, points: 0 }));

/**
 * Build a race record. `rows` overrides specific drivers; everyone else
 * finishes where they started. Driver i drives for team floor(i/2).
 */
function race(rows = {}, { round = 1, season = 1, weather = 'dry' } = {}) {
  const base = Array.from({ length: 20 }, (_, i) => ({ name: `D${i + 1}`, team: `T${Math.floor(i / 2)}`, gridPos: i + 1, finishPos: i + 1, retired: false, classified: true }));
  for (const [name, o] of Object.entries(rows)) Object.assign(base.find((r) => r.name === name), o);
  // Make finishing positions a valid permutation: overridden finishers keep theirs, the rest fill the gaps in grid order
  const fixed = new Set(Object.values(rows).map((o) => o.finishPos).filter(Boolean));
  const free = Array.from({ length: 20 }, (_, i) => i + 1).filter((p) => !fixed.has(p));
  base.filter((r) => !rows[r.name]?.finishPos).sort((a, b) => a.gridPos - b.gridPos).forEach((r) => { r.finishPos = free.shift(); });
  return { round, season, name: `GP ${round}`, circuit: 'Test', weather, driverResults: base.sort((a, b) => a.finishPos - b.finishPos), teamResults: TEAMS };
}

const score = (rec, name) => scoreDriverOfTheWeek(rec).candidates.find((c) => c.name === name);

test('rewards beating expectations, not finishing first', () => {
  // Midfield car (T7, slow) from P15 to P6 vs front-row car from P1 to P2
  const rec = race({ D15: { gridPos: 15, finishPos: 6 }, D1: { gridPos: 1, finishPos: 2 } });
  const charge = score(rec, 'D15');
  const front = score(rec, 'D1');
  assert.ok(charge.score > 40, `P15→P6 should score strongly (got ${charge.score})`);
  assert.ok(front.score < 10, `P1→P2 should score little (got ${front.score})`);
  const { winner } = scoreDriverOfTheWeek(rec);
  assert.equal(winner.name, 'D15');
});

test('the brief\'s four examples order correctly', () => {
  const a = score(race({ D15: { gridPos: 15, finishPos: 6 } }), 'D15');
  const b = score(race({ D8: { gridPos: 8, finishPos: 3 } }), 'D8');
  const c = score(race({ D1: { gridPos: 1, finishPos: 2 } }), 'D1');
  const d = score(race({ D3: { gridPos: 3, finishPos: 12 } }), 'D3');
  assert.ok(a.score > c.score && b.score > c.score, 'big gains beat a P1→P2');
  assert.ok(b.score > 25, `P8→P3 is a strong score (got ${b.score})`);
  assert.ok(d.score < 0, `P3→P12 is negative (got ${d.score})`);
});

test('a race winner does not win automatically', () => {
  const rec = race({ D1: { gridPos: 1, finishPos: 1 }, D18: { gridPos: 18, finishPos: 7 } });
  assert.equal(scoreDriverOfTheWeek(rec).winner.name, 'D18');
});

test('starting at the back earns nothing without progress', () => {
  const s = score(race(), 'D20');
  assert.ok(Math.abs(s.score) < 15, `P20→P20 should be near zero (got ${s.score})`);
  assert.equal(s.components.difficulty, 0);
});

test('DNF and DSQ drivers are not eligible', () => {
  const rec = race({ D16: { gridPos: 16, finishPos: 5, disqualified: true }, D17: { gridPos: 17, finishPos: 4, retired: true, classified: false } });
  const { candidates, winner } = scoreDriverOfTheWeek(rec);
  assert.equal(candidates.find((c) => c.name === 'D16').eligible, false);
  assert.equal(candidates.find((c) => c.name === 'D16').status, 'DSQ');
  assert.equal(candidates.find((c) => c.name === 'D17').status, 'DNF');
  assert.ok(!['D16', 'D17'].includes(winner?.name));
});

test('no award when nobody beats expectations', () => {
  const { winner } = scoreDriverOfTheWeek(race(), {}, { minScore: 50 });
  assert.equal(winner, null);
});

test('sprints never produce an award', () => {
  assert.equal(scoreDriverOfTheWeek({ ...race(), type: 'sprint' }).winner, null);
});

// ─── Boost lifecycle ─────────────────────────────────────────────────────────

function world(totalRounds = 3) {
  const mk = (n, r) => new Driver(n, r, r, r, r, r, r, 70, 5, 26, 'F1');
  const teams = TEAMS.map((t, i) => ({ name: t.team, carPerformance: t.carPerformance, drivers: [mk(`D${i * 2 + 1}`, 88), mk(`D${i * 2 + 2}`, 86)] }));
  return { team: teams[7], aiTeams: teams.filter((_, i) => i !== 7), season: { year: 1, round: 1, totalRounds } };
}

test('boost applies to the next weekend only, then expires', () => {
  const st = world();
  const rec = race({ D15: { gridPos: 15, finishPos: 6 } }, { round: 1 });
  const award = processDriverOfTheWeek(st, rec);
  assert.equal(award.driver, 'D15');
  assert.deepEqual([award.appliesTo.season, award.appliesTo.round], [1, 2]);

  // Still on round 1 (the race just run): no boost retroactively
  assert.equal(driverBoost(st, 'D15'), 0);
  st.season.round = 2;
  assert.equal(driverBoost(st, 'D15'), DOTW_CONFIG.boost);
  assert.equal(driverBoost(st, 'D16'), 0, 'teammate unaffected');
  assert.equal(getActiveBoost(st, 'D15').weekendsLeft, 1);
  st.season.round = 3;
  assert.equal(driverBoost(st, 'D15'), 0, 'expired after its weekend');
});

test('base rating is never modified', () => {
  const st = world();
  const d15 = [st.team, ...st.aiTeams].flatMap((t) => t.drivers).find((d) => d.name === 'D15');
  const before = JSON.stringify(d15);
  processDriverOfTheWeek(st, race({ D15: { gridPos: 15, finishPos: 6 } }));
  st.season.round = 2;
  assert.equal(JSON.stringify(d15), before);
  const eff = effectiveOverall(st, d15);
  assert.equal(eff.base, computeOVR(d15));
  assert.equal(eff.effective, eff.base + DOTW_CONFIG.boost);
});

test('reprocessing a round replaces its award instead of stacking', () => {
  const st = world();
  const rec = race({ D15: { gridPos: 15, finishPos: 6 } });
  processDriverOfTheWeek(st, rec);
  processDriverOfTheWeek(st, rec);
  assert.equal(st.driverAwards.history.length, 1);
  assert.equal(st.driverAwards.boosts.length, 1);
  st.season.round = 2;
  assert.equal(driverBoost(st, 'D15'), DOTW_CONFIG.boost);
});

test('back-to-back awards do not stack', () => {
  const st = world(5);
  processDriverOfTheWeek(st, race({ D15: { gridPos: 15, finishPos: 6 } }, { round: 1 }));
  st.season.round = 2;
  processDriverOfTheWeek(st, race({ D15: { gridPos: 16, finishPos: 5 } }, { round: 2 }));
  assert.equal(driverBoost(st, 'D15'), DOTW_CONFIG.boost, 'round 2 still only +boost');
  st.season.round = 3;
  assert.equal(driverBoost(st, 'D15'), DOTW_CONFIG.boost, 'round 3 from the second award, not +2×');
});

test('the final round\'s boost carries into round 1 of next season', () => {
  const st = world(3);
  st.season.round = 3;
  const award = processDriverOfTheWeek(st, race({ D15: { gridPos: 15, finishPos: 6 } }, { round: 3 }));
  assert.deepEqual([award.appliesTo.season, award.appliesTo.round], [2, 1]);
  st.season = { year: 2, round: 1, totalRounds: 3 };
  assert.equal(driverBoost(st, 'D15'), DOTW_CONFIG.boost);
  assert.deepEqual(nextWeekend(st, 2, 3), { season: 3, round: 1 });
  assert.equal(awardHistory(st, { season: 1 }).length, 1);
  assert.equal(awardHistory(st, { season: 2 }).length, 0);
});

test('save and load preserve the active boost', () => {
  const st = world();
  processDriverOfTheWeek(st, race({ D15: { gridPos: 15, finishPos: 6 } }));
  st.season.round = 2;
  const loaded = JSON.parse(JSON.stringify(st));
  assert.equal(driverBoost(loaded, 'D15'), DOTW_CONFIG.boost);
  assert.equal(getActiveBoost(loaded, 'D15').award.driver, 'D15');
});

test('the race simulation reads the boost', () => {
  const st = world();
  const all = [st.team, ...st.aiTeams];
  const driver = all.flatMap((t) => t.drivers).find((d) => d.name === 'D15');
  const team = all.find((t) => t.drivers.includes(driver));
  const track = { name: 'Test', baseTime: 90, tyreWear: 1.2 };
  const before = buildPaceProfile({ team, driver, track, appState: st });
  processDriverOfTheWeek(st, race({ D15: { gridPos: 15, finishPos: 6 } }));
  st.season.round = 2;
  const after = buildPaceProfile({ team, driver, track, appState: st });
  assert.equal(after.formBoost, DOTW_CONFIG.boost);
  assert.ok(after.raceSkill > before.raceSkill);
  assert.ok(after.driverDelta < before.driverDelta, 'boosted driver is faster');
  assert.equal(driver.pace, 88, 'stored attribute unchanged');
  st.season.round = 3;
  assert.equal(buildPaceProfile({ team, driver, track, appState: st }).raceSkill, before.raceSkill);
});

test('two full seasons: one boost per weekend at most, never stacked, all expire, saves mid-way', () => {
  let st = world(6);
  const names = Array.from({ length: 20 }, (_, i) => `D${i + 1}`);
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const awardsBySeason = { 1: 0, 2: 0 };
  for (let season = 1; season <= 2; season++) {
    for (let round = 1; round <= 6; round++) {
      assert.deepEqual([st.season.year, st.season.round], [season, round]);
      // At most one boosted driver this weekend, never more than the configured amount
      const boosted = names.filter((n) => driverBoost(st, n) > 0);
      assert.ok(boosted.length <= 1, `S${season}R${round}: ${boosted.join(',')}`);
      for (const n of boosted) assert.equal(driverBoost(st, n), DOTW_CONFIG.boost);
      // A random charge through the field
      const g = 8 + Math.floor(rnd() * 12), f = Math.max(1, g - 3 - Math.floor(rnd() * 8));
      const award = processDriverOfTheWeek(st, race({ [`D${g}`]: { gridPos: g, finishPos: f } }, { round, season }));
      if (award) awardsBySeason[season] += 1;
      if (round === 3) st = JSON.parse(JSON.stringify(st)); // save + load mid-season
      if (round < 6) st.season.round += 1; else st.season = { year: season + 1, round: 1, totalRounds: 6 };
    }
  }
  assert.equal(awardHistory(st, { season: 1 }).length, awardsBySeason[1]);
  assert.equal(awardHistory(st, { season: 2 }).length, awardsBySeason[2]);
  assert.ok(awardsBySeason[1] > 0);
  // Season 3 round 2: only season 2's final award can still be live (it targets S3 R1), so nothing now
  st.season.round = 2;
  assert.equal(names.filter((n) => driverBoost(st, n) > 0).length, 0);
});
