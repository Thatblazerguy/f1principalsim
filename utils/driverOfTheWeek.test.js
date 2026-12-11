import test from 'node:test';
import { ratingDeltaToUnits, baseOVR } from '../game/driverRatings.js';
import assert from 'node:assert/strict';
import { Driver } from '../game/driver.js';
import { buildPaceProfile } from '../game/paceModel.js';
import { state, resetAiTeams } from '../state.js';
import { calendar } from '../data/calendar.js';
import { simulateRaceEvent } from '../game/raceSimulator.js';
import { recordRaceHistory } from '../game/raceHistory.js';
import {
  scoreDriverOfTheWeek, processDriverOfTheWeek, getActiveBoost, driverBoost, effectiveOverall,
  awardHistory, nextWeekend, DOTW_CONFIG, DOTW_CATEGORIES,
} from '../game/driverOfTheWeek.js';

// 20-car field: 10 teams, car performance falling from team T0 (fastest) to T9.
const TEAMS = Array.from({ length: 10 }, (_, i) => ({ team: `T${i}`, carPerformance: 95 - i * 1.5, points: 0 }));

/**
 * Results-only race record (no lap data). `rows` overrides specific drivers;
 * everyone else finishes where they started. Driver i drives for team floor(i/2).
 */
function race(rows = {}, { round = 1, season = 1, weather = 'dry' } = {}) {
  const base = Array.from({ length: 20 }, (_, i) => ({ name: `D${i + 1}`, team: `T${Math.floor(i / 2)}`, gridPos: i + 1, finishPos: i + 1, retired: false, classified: true }));
  for (const [name, o] of Object.entries(rows)) Object.assign(base.find((r) => r.name === name), o);
  const fixed = new Set(Object.values(rows).map((o) => o.finishPos).filter(Boolean));
  const free = Array.from({ length: 20 }, (_, i) => i + 1).filter((p) => !fixed.has(p));
  base.filter((r) => !rows[r.name]?.finishPos).sort((a, b) => a.gridPos - b.gridPos).forEach((r) => { r.finishPos = free.shift(); });
  return { round, season, name: `GP ${round}`, circuit: 'Test', weather, driverResults: base.sort((a, b) => a.finishPos - b.finishPos), teamResults: TEAMS };
}

// ─── Lap-by-lap fixture ──────────────────────────────────────────────────────

const LAPS = 50;
const NAMES = Array.from({ length: 20 }, (_, i) => `D${i + 1}`);
const noBattle = () => ({ attempts: 0, pressureLaps: 0, passes: 0, passQuality: 0, passOdds: [], lostOnTrack: 0, spells: [] });
const inR = (r, l) => Array.isArray(r) && r.length === 2 && l >= r[0] && l <= r[1];

/**
 * A full race record shaped like game/raceHistory.js output from the quick sim:
 * lap times, replay snapshots (positions per lap), race times, gaps, battles.
 * By default the field runs in grid order, 0.01 s/lap apart, so nobody stands out.
 *  pace     { name: s/lap }               underlying pace
 *  lapFn    { name: (lap, t, laps) => t } per-lap override (may read earlier drivers' laps)
 *  target   { name: finishPos }           shift a driver's pace so they finish exactly there
 *  retire   { name: lap }                 retires at the start of that lap
 *  dsq      [name]                        disqualified after the flag
 *  battle   { name: battle stats }        what the sim's overtaking model logged
 */
function gp({ pace = {}, lapFn = {}, target = {}, retire = {}, dsq = [], battle = {}, weather = 'dry', scLaps = [], round = 1, season = 1 } = {}) {
  const stagger = (n) => (NAMES.indexOf(n)) * 0.25;
  const laps = {};
  NAMES.forEach((n, i) => {
    const count = retire[n] ? retire[n] - 1 : LAPS;
    laps[n] = Array.from({ length: count }, (_, k) => {
      const lap = k + 1;
      let t = (pace[n] ?? 90 + i * 0.01) + 0.02 * Math.sin(lap * 1.7 + i * 2.3) + (inR(scLaps, lap) ? 30 : 0);
      if (lapFn[n]) t = lapFn[n](lap, t, laps);
      return t;
    });
  });
  const total = (n) => stagger(n) + laps[n].reduce((s, v) => s + v, 0);
  for (const [n, pos] of Object.entries(target)) {
    const others = NAMES.filter((o) => o !== n && !retire[o] && !dsq.includes(o)).map(total).sort((a, b) => a - b);
    const desired = pos === 1 ? others[0] - 0.4 : pos > others.length ? others[others.length - 1] + 0.4 : (others[pos - 2] + others[pos - 1]) / 2;
    const c = (desired - total(n)) / laps[n].length;
    laps[n] = laps[n].map((t) => t + c);
  }
  const cum = (n, lap) => stagger(n) + laps[n].slice(0, lap).reduce((s, v) => s + v, 0);
  const snapshots = [];
  for (let lap = 1; lap <= LAPS; lap++) {
    const alive = NAMES.filter((n) => laps[n].length >= lap).sort((a, b) => cum(a, lap) - cum(b, lap));
    const out = NAMES.filter((n) => laps[n].length < lap).sort((a, b) => laps[b].length - laps[a].length);
    snapshots.push({ lap, cars: [...alive, ...out].map((n, i) => ({ id: n, pos: i + 1, retired: laps[n].length < lap, stops: 0, cumulativeTime: cum(n, Math.min(lap, laps[n].length)) })) });
  }
  const ok = NAMES.filter((n) => !retire[n] && !dsq.includes(n)).sort((a, b) => total(a) - total(b));
  const order = [...ok, ...NAMES.filter((n) => retire[n]).sort((a, b) => laps[b].length - laps[a].length), ...dsq];
  const driverResults = order.map((n, i) => ({
    name: n, team: `T${Math.floor(NAMES.indexOf(n) / 2)}`, gridPos: NAMES.indexOf(n) + 1, finishPos: i + 1,
    retired: Boolean(retire[n] || dsq.includes(n)), classified: !retire[n] && !dsq.includes(n), disqualified: dsq.includes(n),
    lapTimes: laps[n], raceTime: retire[n] || dsq.includes(n) ? null : +total(n).toFixed(3), penalty: false, stops: 0,
    stints: [{ compound: 'Medium', startLap: 1, endLap: laps[n].length }], battle: { ...noBattle(), ...(battle[n] || {}) },
  }));
  const timed = driverResults.filter((r) => r.raceTime != null);
  timed.forEach((r, i) => {
    r.gapToWinner = +(r.raceTime - timed[0].raceTime).toFixed(3);
    r.gapAhead = i > 0 ? +(r.raceTime - timed[i - 1].raceTime).toFixed(3) : null;
    r.gapBehind = i < timed.length - 1 ? +(timed[i + 1].raceTime - r.raceTime).toFixed(3) : null;
  });
  return {
    round, season, name: `GP ${round}`, circuit: 'Test', weather, driverResults, teamResults: TEAMS,
    replayData: { totalLaps: LAPS, weather, snapshots, scLaps, vscLaps: [], events: [] },
  };
}

const pick = (res, name) => res.candidates.find((c) => c.name === name);
const scoreOf = (rec, name) => pick(scoreDriverOfTheWeek(rec), name);

/** Range and bookkeeping invariants that must hold for every race. */
function assertWellFormed(res) {
  for (const c of res.candidates.filter((x) => x.eligible)) {
    assert.ok(c.score >= 0 && c.score <= 100, `${c.name} score ${c.score}`);
    let sum = 0;
    for (const { key } of DOTW_CATEGORIES) {
      const v = c.components[key];
      assert.ok(v >= 0 && v <= 1, `${c.name} ${key} = ${v}`);
      assert.ok(c.breakdown[key] <= DOTW_CONFIG.weights[key] * 100 + 1e-9, `${c.name} ${key} over its weight`);
      sum += c.breakdown[key];
    }
    assert.ok(Math.abs(sum - c.score) <= 0.3, `${c.name}: breakdown ${sum} vs score ${c.score}`);
  }
}

test('weights sum to 1, so the score is out of 100', () => {
  const total = Object.values(DOTW_CONFIG.weights).reduce((s, v) => s + v, 0);
  assert.ok(Math.abs(total - 1) < 1e-9);
});

// ─── The twelve scenarios ────────────────────────────────────────────────────

test('1. a 30-second win from pole is recognised through dominance alone', () => {
  const res = scoreDriverOfTheWeek(gp({ pace: { D1: 89.4 } }));
  assertWellFormed(res);
  const d1 = pick(res, 'D1');
  assert.ok(d1.details.margin > 28 && d1.details.margin < 33, `margin ${d1.details.margin}`);
  assert.equal(d1.components.expectations, 0, 'met expectations: nothing for A');
  assert.equal(d1.components.placesGained, 0, 'P1 → P1: nothing for D');
  assert.ok(d1.components.dominance >= 0.8, `dominance ${d1.components.dominance}`);
  assert.ok(d1.breakdown.dominance >= 100 * DOTW_CONFIG.weights.dominance * 0.8, `dominance points ${d1.breakdown.dominance}`);
  assert.equal(d1.components.result, 1, 'a win is a full race result');
  assert.equal(d1.details.lapsLed, LAPS);
  assert.equal(res.winner?.name, 'D1');
});

test('2. a win by under a second earns little dominance', () => {
  const res = scoreDriverOfTheWeek(gp());
  const d1 = pick(res, 'D1');
  assert.ok(d1.details.margin < 1, `margin ${d1.details.margin}`);
  assert.ok(d1.components.dominance < 0.1, `dominance ${d1.components.dominance}`);
  const big = scoreOf(gp({ pace: { D1: 89.4 } }), 'D1');
  assert.ok(big.components.dominance > d1.components.dominance * 5, 'a commanding win is worth far more than a narrow one');
});

test('3. P2 holding off a much faster car for 30 laps scores big for racecraft', () => {
  // D3 (quicker underlying pace) is stuck behind D2 from lap 21; the sim logged every failed attempt
  const stuck = (lap, t, laps) => (lap >= 21 ? laps.D2[lap - 1] + 0.003 : t);
  const spell = { by: 'D3', from: 21, to: 50, attempts: 30, deficit: 0.5, held: true, pos: 2 };
  const res = scoreDriverOfTheWeek(gp({ lapFn: { D3: stuck }, battle: { D2: { attempts: 30, pressureLaps: 30, spells: [spell] } } }));
  assertWellFormed(res);
  const d2 = pick(res, 'D2');
  assert.equal(d2.finishPos, 2);
  assert.equal(d2.components.placesGained, 0, 'no places gained');
  assert.ok(d2.components.racecraft >= 0.8, `racecraft ${d2.components.racecraft}`);
  assert.equal(d2.details.heldSpells, 1);
  assert.equal(res.winner?.name, 'D2');

  // The same faster car behind, but no attack ever logged: no credit
  const quiet = scoreOf(gp({ lapFn: { D3: stuck } }), 'D2');
  assert.equal(quiet.components.racecraft, 0);
  // Held off a SLOWER car: little credit
  const slow = scoreOf(gp({ battle: { D2: { spells: [{ ...spell, deficit: -0.3 }] } } }), 'D2');
  assert.ok(slow.components.racecraft < 0.15, `slower attacker ${slow.components.racecraft}`);
  // Defended for 30 laps, then lost the place: partial credit only
  const lost = scoreOf(gp({ battle: { D2: { spells: [{ ...spell, held: false }] } } }), 'D2');
  assert.ok(lost.components.racecraft < d2.components.racecraft * 0.5);
});

test('4. P16 to P6 is recognised substantially', () => {
  const res = scoreDriverOfTheWeek(gp({ target: { D16: 6 }, battle: { D16: { passes: 10, passOdds: [0.6, 0.5, 0.5, 0.4, 0.7, 0.8, 0.5, 0.45, 0.3, 0.6] } } }));
  assertWellFormed(res);
  const d16 = pick(res, 'D16');
  assert.equal(d16.finishPos, 6);
  assert.equal(d16.components.placesGained, 1, 'capped at 10 places');
  assert.ok(d16.components.expectations > 0.7, `expectations ${d16.components.expectations}`);
  assert.ok(d16.components.racecraft > 0.3, 'hard passes count as racecraft');
  assert.ok(d16.score > 45, `score ${d16.score}`);
  assert.equal(res.winner?.name, 'D16');
  // Easy passes on slower cars add nothing beyond the places themselves (already in A and D)
  const easy = scoreOf(gp({ target: { D16: 6 }, battle: { D16: { passes: 10, passOdds: Array(10).fill(0.85) } } }), 'D16');
  assert.equal(easy.components.racecraft, 0);
});

test('5. winning in the wet earns difficult-conditions credit; rain alone does not', () => {
  const wet = scoreDriverOfTheWeek(gp({ weather: 'wet', pace: { D5: 89.7 } }));
  assertWellFormed(wet);
  const d5 = pick(wet, 'D5');
  assert.equal(d5.finishPos, 1);
  assert.ok(d5.components.conditions > 0.4, `wet conditions ${d5.components.conditions}`);
  // Same drive in the dry: no conditions score
  const dry = scoreOf(gp({ pace: { D5: 89.7 } }), 'D5');
  assert.equal(dry.components.conditions, 0);
  // The fastest car running where it should in the wet: next to nothing
  assert.ok(pick(wet, 'D1').components.conditions < 0.05);
  // Nobody is rewarded just because it rained
  const flatWet = scoreDriverOfTheWeek(gp({ weather: 'wet' }));
  for (const c of flatWet.candidates.filter((x) => x.eligible)) assert.ok(c.breakdown.conditions < 1.5, `${c.name} ${c.breakdown.conditions}`);
  // Teammate pace in an all-wet race is judged once, in E, not again in B
  assert.equal(d5.details.teammateEdge, null);
  assert.ok(dry.details.teammateEdge > 0);
});

test('a safety car on its own rewards nobody', () => {
  const res = scoreDriverOfTheWeek(gp({ scLaps: [20, 22] }));
  assertWellFormed(res);
  for (const c of res.candidates.filter((x) => x.eligible)) assert.ok(c.breakdown.conditions < 1.5, `${c.name} ${c.breakdown.conditions}`);
  assert.equal(res.winner, null);
});

test('6. a midfield driver beating faster cars wins it', () => {
  const spell = { by: 'D3', from: 30, to: 45, attempts: 14, deficit: 0.35, held: true, pos: 5 };
  const res = scoreDriverOfTheWeek(gp({ target: { D11: 5 }, battle: { D11: { spells: [spell], passes: 4, passOdds: [0.5, 0.4, 0.55, 0.6] } } }));
  assertWellFormed(res);
  const d11 = pick(res, 'D11');
  assert.equal(d11.team, 'T5');
  assert.ok(d11.components.expectations > 0.5);
  assert.ok(d11.components.racecraft > 0.4);
  assert.equal(res.winner?.name, 'D11');
});

test('7. a win handed over by faster rivals breaking down is discounted', () => {
  // D1 and D2 are much quicker and lead until both retire on lap 41
  const handed = scoreDriverOfTheWeek(gp({ pace: { D1: 89.4, D2: 89.45, D3: 89.8 }, retire: { D1: 41, D2: 41 } }));
  assertWellFormed(handed);
  const won = pick(handed, 'D3');
  assert.equal(won.finishPos, 1);
  assert.ok(won.details.margin > 8, `margin ${won.details.margin}`);
  assert.ok(won.details.competition < 0.5, `competition ${won.details.competition}`);
  assert.ok(won.details.lapsLed <= 10);
  // The same margin earned against rivals who were genuinely slower
  const earned = scoreOf(gp({ pace: { D3: 89.8 }, lapFn: { D1: (l, t) => t + 0.4, D2: (l, t) => t + 0.4 } }), 'D3');
  assert.ok(earned.components.dominance > won.components.dominance * 2, `${earned.components.dominance} vs ${won.components.dominance}`);
  assert.ok(won.components.dominance < 0.3, `dominance ${won.components.dominance}`);
});

test('8. pole then a poor race scores nothing', () => {
  const res = scoreDriverOfTheWeek(gp({ target: { D1: 12 } }));
  assertWellFormed(res);
  const d1 = pick(res, 'D1');
  assert.equal(d1.finishPos, 12);
  assert.ok(d1.score < 2, `score ${d1.score}`);
  assert.notEqual(res.winner?.name, 'D1');
});

test('9. finishing exactly where predicted scores zero for A and D', () => {
  const res = scoreDriverOfTheWeek(gp());
  assertWellFormed(res);
  for (const c of res.candidates.filter((x) => x.eligible)) {
    assert.equal(c.components.expectations, 0, c.name);
    assert.equal(c.components.placesGained, 0, c.name);
  }
});

test('10. a DNF cannot win, however good the drive was', () => {
  const res = scoreDriverOfTheWeek(gp({ pace: { D16: 89.0 }, retire: { D16: 48 } }));
  const d16 = pick(res, 'D16');
  assert.equal(d16.eligible, false);
  assert.equal(d16.status, 'DNF');
  assert.notEqual(res.winner?.name, 'D16');
});

test('11. a disqualified driver cannot win', () => {
  const res = scoreDriverOfTheWeek(gp({ target: { D15: 3 }, dsq: ['D15'] }));
  const d15 = pick(res, 'D15');
  assert.equal(d15.eligible, false);
  assert.equal(d15.status, 'DSQ');
  assert.notEqual(res.winner?.name, 'D15');
});

test('12. a race with nothing outstanding gives no award', () => {
  const res = scoreDriverOfTheWeek(gp());
  assertWellFormed(res);
  // The winner still banks the race result, but nobody's drive stood out beyond it
  for (const c of res.candidates.filter((x) => x.eligible)) assert.ok(c.performance < DOTW_CONFIG.minScore, `${c.name} ${c.performance}`);
  assert.equal(res.winner, null);
});

// ─── Results-only records (older saves) and general rules ───────────────────

test('results-only records still score on expectations and places', () => {
  const rec = race({ D15: { gridPos: 15, finishPos: 6 }, D1: { gridPos: 1, finishPos: 2 } });
  const res = scoreDriverOfTheWeek(rec);
  assertWellFormed(res);
  assert.equal(res.winner.name, 'D15');
  assert.ok(pick(res, 'D15').score > 35);
  assert.ok(pick(res, 'D1').performance < 5, 'P2 from pole: only the result scores');
  // No lap or battle data: those categories are zero, never invented
  assert.equal(pick(res, 'D15').components.racecraft, 0);
  assert.equal(pick(res, 'D1').components.dominance, 0);
  assert.equal(res.context.hasBattleData, false);
});

test('a points finish is required: a huge drive to P17 never wins Driver of the Week', () => {
  // D20 (slowest car) climbs from P20 to P11 and D19 to P17: giant over-performances outside the points
  const lone = scoreDriverOfTheWeek(race({ D20: { gridPos: 20, finishPos: 11 }, D19: { gridPos: 19, finishPos: 17 } }));
  assert.ok(pick(lone, 'D20').score > pick(lone, 'D1').score - pick(lone, 'D1').breakdown.result, 'the best drive was D20');
  assert.equal(lone.winner, null, 'nobody in the points stood out: no award rather than a P11 or P17 winner');
  // With a standout drive in the points as well (D9: P9 → P5), that driver wins
  const rec = race({ D20: { gridPos: 20, finishPos: 11 }, D19: { gridPos: 19, finishPos: 17 }, D9: { gridPos: 9, finishPos: 5 } });
  const res = scoreDriverOfTheWeek(rec);
  assertWellFormed(res);
  assert.equal(res.winner?.name, 'D9');
  // Points finishers rank first, so the runners-up list reads in award order too
  const firstOut = res.candidates.findIndex((c) => c.eligible && c.finishPos > 10);
  assert.ok(res.candidates.slice(0, firstOut).every((c) => c.finishPos <= 10));
  assert.equal(pick(res, 'D20').components.result, 0, 'P11 scores no race result');
  assert.ok(pick(res, 'D20').performance > pick(res, 'D9').performance, 'its drive is still recognised in the breakdown');
});

test('the race result scores by points: P1 full, P10 a little, P11 nothing', () => {
  const res = scoreDriverOfTheWeek(race({}));
  assert.equal(pick(res, 'D1').components.result, 1);
  assert.ok(Math.abs(pick(res, 'D10').components.result - Math.sqrt(1 / 25)) < 0.01);
  assert.equal(pick(res, 'D11').components.result, 0);
});

test('losing places scores zero, never negative', () => {
  const d = scoreOf(race({ D3: { gridPos: 3, finishPos: 12 } }), 'D3');
  assert.equal(d.score, 0);
});

test('sprints never produce an award', () => {
  assert.equal(scoreDriverOfTheWeek({ ...gp(), type: 'sprint' }).winner, null);
});

test('config overrides merge per category', () => {
  const rec = gp({ pace: { D1: 89.4 } });
  const base = scoreOf(rec, 'D1');
  const res = scoreDriverOfTheWeek(rec, {}, { dominance: { marginScale: 40 } });
  assert.ok(pick(res, 'D1').components.dominance < base.components.dominance);
  assert.equal(scoreDriverOfTheWeek(rec, {}, { minScore: 99 }).winner, null);
});

// ─── Real races from the quick simulation ────────────────────────────────────

function simRecord(seed, track) {
  state.season = { year: 1, round: 1, rules: { weather: true } };
  resetAiTeams();
  const { finishers, replayData } = simulateRaceEvent(state.aiTeams, track, track.laps, null, {}, null, 'points', { seed });
  const st = { team: state.aiTeams[0], aiTeams: state.aiTeams.slice(1), season: { year: 1 }, raceHistory: [] };
  const grid = [...finishers].sort((a, b) => a.gridPos - b.gridPos);
  recordRaceHistory(1, track.name, track.circuit, finishers, { drivers: {}, teams: {} }, st, replayData, grid);
  return { rec: st.raceHistory[0], finishers };
}

test('simulated Grands Prix: battle data recorded, scores well formed, racecraft needs evidence', () => {
  const tracks = [calendar[3], calendar[7], calendar.find((t) => t.name === 'Belgian Grand Prix')];
  let spells = 0, awards = 0;
  for (let seed = 1; seed <= 9; seed++) {
    const { rec } = simRecord(seed, tracks[seed % 3]);
    assert.ok(rec.driverResults.every((r) => r.battle && Array.isArray(r.battle.spells)));
    assert.ok(rec.driverResults.filter((r) => r.raceTime != null).every((r) => Number.isFinite(r.gapToWinner)));
    spells += rec.driverResults.reduce((s, r) => s + r.battle.spells.length, 0);
    const res = scoreDriverOfTheWeek(rec);
    assertWellFormed(res);
    if (res.winner) awards += 1;
    for (const c of res.candidates.filter((x) => x.eligible)) {
      const b = rec.driverResults.find((r) => r.name === c.name).battle;
      const evidence = b.spells.some((s) => s.attempts >= DOTW_CONFIG.racecraft.minAttempts) || b.passes > 0;
      if (!evidence) assert.equal(c.components.racecraft, 0, `${c.name} has racecraft without a battle`);
    }
  }
  assert.ok(spells > 0, 'the simulation logs defensive spells');
  assert.ok(awards > 0);
});

test('battle tracking does not change the race: same seed, same result and same battles', () => {
  const a = simRecord(21, calendar[3]);
  const b = simRecord(21, calendar[3]);
  assert.deepEqual(a.rec.driverResults.map((r) => [r.name, r.raceTime, r.battle]), b.rec.driverResults.map((r) => [r.name, r.raceTime, r.battle]));
});

test('the award stores the breakdown, margin and runners-up', () => {
  const st = world();
  const award = processDriverOfTheWeek(st, gp({ pace: { D1: 89.4 } }));
  assert.equal(award.driver, 'D1');
  assert.ok(award.details.margin > 28);
  assert.deepEqual(Object.keys(award.breakdown), DOTW_CATEGORIES.map((c) => c.key));
  assert.ok(award.runnersUp.length <= 3);
  assert.ok(award.runnersUp.every((r) => r.breakdown));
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
  assert.equal(eff.base, baseOVR(d15));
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
  // +2 OVR on the rating scale, applied to attributes in attribute units
  assert.ok(Math.abs(after.formBoost - ratingDeltaToUnits(DOTW_CONFIG.boost)) < 1e-9);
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
