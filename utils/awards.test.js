import test from 'node:test';
import assert from 'node:assert/strict';
import { Driver } from '../game/driver.js';
import { baseOVR, baseOVRExact, potentialRating } from '../game/driverRatings.js';
import { DEV_ATTRIBUTE_KEYS, RACE_GROWTH_SEASON_CAP, applyRaceDevelopment, ensureDriverDev, processRaceDevelopment } from '../game/driverDevelopment.js';
import { driverBoost, getActiveBoost, awardHistory, ensureDriverAwards, processDriverOfTheWeek, DOTW_CONFIG } from '../game/driverOfTheWeek.js';
import { devMultiplierAt } from '../game/awards/awardBoosts.js';
import {
  processGrandPrixAwards, processMonthlyAwards, processSeasonAwards, applySeasonAwardRewards, seasonAwards,
  featuredAward, driverAwardList, isAwardActive, pendingAnnouncements, dismissAnnouncement, AWARDS,
} from '../game/awards/index.js';
import { raceFigures, scoreMonth } from '../game/awards/awardScoring.js';
import { pointsFor } from '../game/weekend/regulations.js';
import { getRoundRaceDay, getSeasonDate } from './seasonCalendar.js';
import { hydrateState, state as liveState } from '../state.js';

// ─── Fixtures ────────────────────────────────────────────────────────────────

// 20-car field: 10 teams, car performance falling from T0 (fastest) to T9. Driver i drives for team floor(i/2).
const TEAMS = Array.from({ length: 10 }, (_, i) => ({ team: `T${i}`, carPerformance: 95 - i * 1.5, points: 0 }));

/** Results-only race record. `rows` overrides drivers; everyone else finishes in grid order in the free places. */
function race(rows = {}, { round = 1, season = 1 } = {}) {
  const base = Array.from({ length: 20 }, (_, i) => ({ name: `D${i + 1}`, team: `T${Math.floor(i / 2)}`, gridPos: i + 1, finishPos: i + 1, retired: false, classified: true }));
  for (const [name, o] of Object.entries(rows)) Object.assign(base.find((r) => r.name === name), o);
  const fixed = new Set(Object.values(rows).map((o) => o.finishPos).filter(Boolean));
  const free = Array.from({ length: 20 }, (_, i) => i + 1).filter((p) => !fixed.has(p));
  base.filter((r) => !rows[r.name]?.finishPos).sort((a, b) => a.gridPos - b.gridPos).forEach((r) => { r.finishPos = free.shift(); });
  base.forEach((r) => { r.points = r.retired && !r.classified ? 0 : pointsFor('grandPrix', r.finishPos); });
  return { round, season, name: `GP ${round}`, circuit: 'Test', weather: 'dry', day: getRoundRaceDay(round), driverResults: base.sort((a, b) => a.finishPos - b.finishPos), teamResults: TEAMS };
}

/** 10 teams × 2 drivers, all aged 26 with ~117 estimated starts (not young) unless changed. */
function world(totalRounds = 6) {
  const mk = (n, r) => { const d = new Driver(n, r, r, r, r, r, r, 70, 5, 26, 'F1'); ensureDriverDev(d); return d; };
  const teams = TEAMS.map((t, i) => ({ name: t.team, carPerformance: t.carPerformance, drivers: [mk(`D${i * 2 + 1}`, 88), mk(`D${i * 2 + 2}`, 86)] }));
  return { team: teams[7], aiTeams: teams.filter((_, i) => i !== 7), season: { year: 1, round: 1, totalRounds, currentDay: 1 }, raceHistory: [], standings: { drivers: {}, teams: {} } };
}
const drv = (st, name) => [st.team, ...st.aiTeams].flatMap((t) => t.drivers).find((d) => d.name === name);
const makeYoung = (st, name, age = 21) => { drv(st, name).age = age; };

/** Run a Grand Prix the way the weekend screen does: record → development → awards → next round. */
function runGP(st, rec) {
  st.season.currentDay = rec.day;
  st.raceHistory = st.raceHistory.filter((r) => !(r.season === rec.season && r.round === rec.round));
  st.raceHistory.push(rec);
  processRaceDevelopment(st, rec, null);
  const out = processGrandPrixAwards(st, rec);
  st.season.round += 1;
  return out;
}

/** A whole season where `rowsFor(round)` gives each race's overrides. Ends with round > totalRounds. */
function playSeason(st, rowsFor, rounds = st.season.totalRounds) {
  for (let r = 1; r <= rounds; r++) runGP(st, race(rowsFor(r), { round: r, season: st.season.year }));
  return st;
}

// ─── 1–2. Weekly awards ──────────────────────────────────────────────────────

test('1. a young driver can win Driver of the Week and Young Driver of the Week in the same Grand Prix', () => {
  const st = world();
  makeYoung(st, 'D15', 21);
  const { dotw, ydotw } = runGP(st, race({ D15: { gridPos: 15, finishPos: 6 } }));
  assert.equal(dotw.driver, 'D15');
  assert.equal(ydotw.driver, 'D15');
  assert.equal(ydotw.type, 'ydotw');
  assert.equal(ydotw.alsoDotw, true);
  assert.equal(ydotw.score, dotw.score, 'same DOTW methodology, same score');
  // Next weekend: +2 and +1 are both live, the strongest counts: +2, not +3
  assert.equal(driverBoost(st, 'D15'), 2);
});

test('2. a young driver in a backmarker beats a higher-finishing young driver in a top team', () => {
  const st = world();
  makeYoung(st, 'D1', 22);  // T0, fastest car: wins from pole, exactly as expected
  makeYoung(st, 'D19', 22); // T9, slowest car: P19 → P11
  const { ydotw } = runGP(st, race({ D19: { gridPos: 19, finishPos: 11 } }));
  assert.equal(ydotw.driver, 'D19');
  assert.ok(ydotw.finishPos > 1, 'not the highest-finishing young driver');
  assert.equal(ydotw.eligibility.reason, 'Age 22');
});

test('young eligibility: age 23 or under OR fewer than 35 starts (OR, not AND)', () => {
  const st = world();
  drv(st, 'D15').age = 29; drv(st, 'D15').dev.starts = 20; // experienced age, few starts → eligible
  const { ydotw } = runGP(st, race({ D15: { gridPos: 15, finishPos: 6 } }));
  assert.equal(ydotw.driver, 'D15');
  assert.equal(ydotw.eligibility.starts, 20, 'starts counted before this race');
  const st2 = world();
  const { ydotw: none } = runGP(st2, race({ D15: { gridPos: 15, finishPos: 6 } })); // age 26, ~117 starts
  assert.notEqual(none?.driver, 'D15');
});

// ─── 3–4. Young DOTW development and potential ──────────────────────────────

test('3. the Young DOTW 1.25× development boost covers exactly the next 3 rounds', () => {
  const st = world(10);
  makeYoung(st, 'D15', 21);
  runGP(st, race({ D15: { gridPos: 15, finishPos: 6 } }, { round: 2 }));
  const m = (r) => devMultiplierAt(st.driverAwards, 'D15', 1, r).mult;
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(m), [1, 1, 1.25, 1.25, 1.25, 1]);
  assert.equal(devMultiplierAt(st.driverAwards, 'D16', 1, 3).mult, 1, 'teammate unaffected');
});

test('the growth boost multiplies race growth only, and never lifts the season cap', () => {
  const perf = { overall: 0.8, raceScore: 0.8, qualiScore: 0.5, mateScore: 0.5, tyreScore: 0.2, overtakeScore: 0.5, defenceScore: 0.2, consistencyScore: 0.3, wet: false, win: false, podium: true, notes: [], rating: 8.5 };
  const young = () => { const d = new Driver('Y', 75, 75, 75, 75, 75, 75, 70, 5, 20, 'F1'); d.potentialCeiling = 95; ensureDriverDev(d); d.dev.starts = 5; return d; };
  const a = young();
  const b = Object.assign(Object.create(Object.getPrototypeOf(a)), structuredClone(a)); // identical twin: Driver randomises some traits
  const ea = applyRaceDevelopment(a, perf, { season: 1, round: 1, raceKey: '1:1' });
  const eb = applyRaceDevelopment(b, perf, { season: 1, round: 1, raceKey: '1:1', growthMult: 1.25 });
  assert.ok(Math.abs(eb.delta - ea.delta * 1.25) <= 0.02, `${eb.delta} vs ${ea.delta}`);
  // Many boosted races: the season total still stops at the cap
  const c = young();
  for (let r = 1; r <= 60; r++) applyRaceDevelopment(c, perf, { season: 1, round: r, raceKey: `1:${r}`, growthMult: 1.5 });
  assert.ok(c.dev.seasonGain['1'].race <= RACE_GROWTH_SEASON_CAP + 1e-9);
});

test('4. three Young DOTW awards in a season give exactly +1 potential, at rollover only', () => {
  const st = world(6);
  makeYoung(st, 'D15', 21);
  const before = potentialRating(drv(st, 'D15'));
  playSeason(st, (r) => (r <= 3 ? { D15: { gridPos: 15, finishPos: 6 } } : {}));
  assert.equal(awardHistory(st, { driver: 'D15', type: 'ydotw' }).length, 3);
  const midSeason = potentialRating(drv(st, 'D15'));
  assert.equal(midSeason, before, 'not granted when the third award is won');
  const potBeforeRollover = potentialRating(drv(st, 'D15'));
  applySeasonAwardRewards(st, 1);
  const ms = st.driverAwards.rewards['ydotw-milestone-s1-D15'];
  assert.equal(ms.potential.applied, 1);
  // D15 may also have won a season award (Future Star): only the milestone part is checked here
  const seasonPot = Object.values(st.driverAwards.rewards).filter((r) => r.driver === 'D15').reduce((s, r) => s + r.potential.applied, 0);
  assert.equal(potentialRating(drv(st, 'D15')) - potBeforeRollover, seasonPot);
  applySeasonAwardRewards(st, 1);
  assert.equal(potentialRating(drv(st, 'D15')) - potBeforeRollover, seasonPot, 'never twice');
});

test('two Young DOTW awards give no potential; the counter is per season', () => {
  const st = world(4);
  makeYoung(st, 'D15', 21);
  playSeason(st, (r) => (r <= 2 ? { D15: { gridPos: 15, finishPos: 6 } } : {}));
  applySeasonAwardRewards(st, 1);
  assert.equal(st.driverAwards.rewards['ydotw-milestone-s1-D15'], undefined);
  // Season 2: one more award does not combine with last season's two
  st.season = { year: 2, round: 1, totalRounds: 4, currentDay: 1 };
  playSeason(st, (r) => (r === 1 ? { D15: { gridPos: 15, finishPos: 6 } } : {}));
  applySeasonAwardRewards(st, 2);
  assert.equal(st.driverAwards.rewards['ydotw-milestone-s2-D15'], undefined);
});

// ─── 5–7. Driver of the Month ───────────────────────────────────────────────

/** March 2026 holds rounds 1–3 (days 1, 15, 29); round 4 is 12 April (day 43). */
function marchSeason(rowsFor = () => ({ D15: { gridPos: 15, finishPos: 6 } })) {
  const st = world(10);
  for (let r = 1; r <= 3; r++) runGP(st, race(rowsFor(r), { round: r }));
  return st;
}

test('5. Driver of the Month is announced on the first day of the next calendar month', () => {
  const st = marchSeason();
  st.season.currentDay = 31; // 31 March
  assert.equal(getSeasonDate(1, 31).getUTCDate(), 31);
  assert.deepEqual(processMonthlyAwards(st), [], 'not before the month is over');
  st.season.currentDay = 32; // 1 April
  const [award] = processMonthlyAwards(st);
  assert.equal(award.type, 'dotm');
  assert.equal(award.driver, 'D15');
  assert.equal(award.month, '2026-03');
  assert.equal(award.announcedMonth, '2026-04');
  assert.deepEqual(award.rounds, [1, 2, 3]);
  assert.ok(award.breakdown && award.reasons.length);
  assert.deepEqual(pendingAnnouncements(st).map((a) => a.id), [award.id], 'queued for the pop-up');
  dismissAnnouncement(st, award.id);
  assert.equal(pendingAnnouncements(st).length, 0);
  assert.deepEqual(processMonthlyAwards(st), [], 'awarded once');
});

test('a month without a Grand Prix gets no award', () => {
  const st = world(10);
  st.season.currentDay = 100; // June: no races recorded at all
  assert.deepEqual(processMonthlyAwards(st), []);
  assert.equal(awardHistory(st, { type: 'dotm' }).length, 0);
});

test('Driver of the Month rewards consistency, not the most wins', () => {
  const st = world(10);
  // D1 (fastest car) wins twice as expected and crashes out once; D11 (midfield) is P4, P4, P4 from P6
  const rows = (r) => ({ D1: r === 2 ? { retired: true, classified: false, finishPos: 20 } : {}, D11: { gridPos: 6, finishPos: 4 } });
  for (let r = 1; r <= 3; r++) runGP(st, race(rows(r), { round: r }));
  st.season.currentDay = 32;
  const [award] = processMonthlyAwards(st);
  assert.equal(award.driver, 'D11');
  assert.equal(award.stats.wins, 0);
});

test('Driver of the Month needs real results: P11s from the back of the grid never beat point scorers', () => {
  const st = world(10);
  // D19 (slowest car) qualifies P18 and finishes P11 every race: a big over-performance, zero points
  for (let r = 1; r <= 3; r++) runGP(st, race({ D19: { gridPos: 18, finishPos: 11 } }, { round: r }));
  st.season.currentDay = 32;
  const [award] = processMonthlyAwards(st);
  assert.notEqual(award.driver, 'D19');
  assert.ok(award.stats.points > 0, `${award.driver} scored ${award.stats.points}`);
  assert.ok(award.breakdown.scored > 0, 'points scored are part of the breakdown');
  // Even when D19's car-relative score is the best, the pointless driver ranks below every scorer
  const perRace = st.raceHistory.map((rec) => raceFigures(rec, {}));
  const { candidates } = scoreMonth(perRace);
  const d19 = candidates.findIndex((c) => c.name === 'D19');
  assert.ok(candidates.slice(0, d19).every((c) => c.stats.points > 0));
  assert.ok(candidates.slice(d19 + 1).every((c) => c.stats.points === 0));
});

test('Driver of the Month: a midfield driver beating the car still beats a front-runner who merely matches it', () => {
  const st = world(10);
  // D11 (car #6) finishes P3 three times; D1 (best car) finishes where expected (P1), D3 drops to P8
  for (let r = 1; r <= 3; r++) runGP(st, race({ D11: { gridPos: 5, finishPos: 3 }, D3: { gridPos: 3, finishPos: 8 } }, { round: r }));
  st.season.currentDay = 32;
  const [award] = processMonthlyAwards(st);
  assert.equal(award.driver, 'D11');
  assert.equal(award.runnersUp[0].name, 'D1', 'the expected winner is still close behind');
  assert.equal(award.stats.points, 45);
});

test('6. the monthly boost lasts for the whole announcement month and then expires', () => {
  const st = marchSeason();
  st.season.currentDay = 32;
  const [award] = processMonthlyAwards(st);
  assert.deepEqual([award.appliesTo.fromDay, award.appliesTo.toDay], [32, 61]); // 1–30 April
  // Round 4 (12 April): D15 also won round 3's DOTW: +2 and +1 are live, the strongest counts
  st.season.round = 4; st.season.currentDay = 43;
  assert.equal(driverBoost(st, 'D15'), 2);
  assert.equal(getActiveBoost(st, 'D15').type, 'dotw');
  // Round 5 (26 April): the DOTW has lapsed, the monthly boost carries on
  st.season.round = 5; st.season.currentDay = 57;
  assert.equal(driverBoost(st, 'D15'), AWARDS.dotm.rewards.ratingBoost);
  assert.equal(getActiveBoost(st, 'D15').type, 'dotm');
  assert.equal(getActiveBoost(st, 'D15').weekendsLeft, 1, 'round 5 is the last April race');
  st.season.round = 6; st.season.currentDay = 61; // 30 April, between races
  assert.equal(driverBoost(st, 'D15'), 1);
  st.season.currentDay = 62; // 1 May
  assert.equal(driverBoost(st, 'D15'), 0);
  st.season.currentDay = 71; // round 6 race day, 10 May
  assert.equal(driverBoost(st, 'D15'), 0);
});

test('7. back-to-back monthly awards and a DOTW on top never stack', () => {
  const st = world(10);
  const rows = { D15: { gridPos: 15, finishPos: 6 } };
  for (let r = 1; r <= 3; r++) runGP(st, race(rows, { round: r }));
  st.season.currentDay = 32;
  processMonthlyAwards(st); // March → boost in April
  for (let r = 4; r <= 6; r++) runGP(st, race(rows, { round: r })); // April
  // Round 7 weekend is 7 June? No: day 85 = 24 May. The April award boosts May.
  st.season.currentDay = 62;
  const [april] = processMonthlyAwards(st);
  assert.equal(april.driver, 'D15');
  assert.equal(awardHistory(st, { type: 'dotm', driver: 'D15' }).length, 2);
  // Round 7 (24 May): DOTW from round 6 (+2) and April's DOTM (+1) both live → +2
  st.season.round = 7; st.season.currentDay = getRoundRaceDay(7);
  assert.equal(driverBoost(st, 'D15'), 2);
  // Round 8 (7 June): the DOTW has lapsed, the May window has ended too: nothing
  st.season.round = 8; st.season.currentDay = getRoundRaceDay(8);
  assert.equal(driverBoost(st, 'D15'), 0);
});

// ─── 8–14. Season awards ────────────────────────────────────────────────────

test('8. the World Champion and Driver of the Year can be different drivers', () => {
  const st = playSeason(world(6), () => ({ D11: { gridPos: 5, finishPos: 3 } })); // D1 wins all from pole; D11 (6th-fastest car) P3 every race
  const res = processSeasonAwards(st);
  const by = Object.fromEntries(res.awards.map((a) => [a.type, a]));
  assert.equal(by.wdc.driver, 'D1');
  assert.equal(by.doty.driver, 'D11');
  assert.ok(by.doty.why.length > 0 && by.doty.reasons.length > 0, 'explains the win');
  assert.deepEqual(res.awards.map((a) => a.type), ['doty', 'wdc'], 'no eligible young driver: no Future Star; ceremony order kept');
});

test('9. the same driver can be World Champion and Driver of the Year', () => {
  const st = playSeason(world(6), () => ({ D11: { gridPos: 5, finishPos: 1 } }));
  const by = Object.fromEntries(processSeasonAwards(st).awards.map((a) => [a.type, a]));
  assert.equal(by.wdc.driver, 'D11');
  assert.equal(by.doty.driver, 'D11');
  assert.equal(by.wdc.alsoDoty, true);
});

test('10. a young driver can win Future Star and Driver of the Year', () => {
  const st = world(6);
  makeYoung(st, 'D11', 22);
  playSeason(st, () => ({ D11: { gridPos: 5, finishPos: 3 } }));
  const by = Object.fromEntries(processSeasonAwards(st).awards.map((a) => [a.type, a]));
  assert.equal(by.futurestar.driver, 'D11');
  assert.equal(by.doty.driver, 'D11');
  assert.equal(by.wdc.driver, 'D1');
  assert.deepEqual(processSeasonAwards(st).awards.map((a) => a.type), ['futurestar', 'doty', 'wdc']);
});

test('11 + 12. one driver wins all three; permanent rewards add up and apply exactly once', () => {
  const st = world(6);
  makeYoung(st, 'D11', 22);
  playSeason(st, () => ({ D11: { gridPos: 5, finishPos: 1 } }));
  const awards = processSeasonAwards(st).awards;
  assert.deepEqual(awards.map((a) => `${a.type}:${a.driver}`), ['futurestar:D11', 'doty:D11', 'wdc:D11']);
  const d = drv(st, 'D11');
  d.potentialCeiling = 60; // potential = Base OVR: room for every reward below the 99 cap
  const attrsBefore = Object.fromEntries(DEV_ATTRIBUTE_KEYS.map((k) => [k, d[k]]));
  const ovr = baseOVRExact(d), pot = potentialRating(d);
  assert.equal(baseOVR(d), Math.round(ovr), 'nothing applied before rollover');

  applySeasonAwardRewards(st, 1);
  // +1 (Future Star) +1 (Driver of the Year) +2 (World Champion) = +4 OVR; 3 + 1 + 4 = +8 potential
  assert.ok(Math.abs(baseOVRExact(d) - ovr - 4) < 0.15, `OVR ${ovr} → ${baseOVRExact(d)}`);
  const ledger = st.driverAwards.rewards;
  assert.deepEqual(['futurestar-s1', 'doty-s1', 'wdc-s1'].map((id) => ledger[id].potential.applied), [3, 1, 4]);
  // Six Young DOTW wins also earned the milestone: +2 potential
  assert.equal(ledger['ydotw-milestone-s1-D11'].potential.applied, 2);
  assert.equal(potentialRating(d) - pot, 10);
  // Attribute balance kept: every attribute moved by the same amount
  const moves = DEV_ATTRIBUTE_KEYS.map((k) => Math.round((d[k] - attrsBefore[k]) * 100) / 100);
  assert.ok(moves.every((m) => Math.abs(m - moves[0]) < 0.02), moves.join(','));

  const snapshot = JSON.stringify(d);
  applySeasonAwardRewards(st, 1);
  processSeasonAwards(st);
  applySeasonAwardRewards(st, 1);
  assert.equal(JSON.stringify(d), snapshot, 'second and third rollover calls change nothing');
  assert.equal(Object.keys(st.driverAwards.rewards).filter((k) => /-s1$/.test(k)).length, 3);
  // The records show what was applied
  assert.deepEqual(seasonAwards(st, 1).map((a) => a.rewardApplied?.ovr), [1, 1, 2]);
});

test('Driver of the Year + World Champion = +3 OVR, +5 potential; Future Star + DOTY = +2 OVR', () => {
  const st = playSeason(world(6), () => ({ D11: { gridPos: 5, finishPos: 1 } }));
  processSeasonAwards(st);
  const d = drv(st, 'D11'); d.potentialCeiling = 60; const o = baseOVRExact(d), p = potentialRating(d);
  applySeasonAwardRewards(st, 1);
  assert.ok(Math.abs(baseOVRExact(d) - o - 3) < 0.15);
  assert.equal(potentialRating(d) - p, 5);

  const st2 = world(6);
  makeYoung(st2, 'D11', 22);
  playSeason(st2, () => ({ D11: { gridPos: 5, finishPos: 3 } }));
  processSeasonAwards(st2);
  const d2 = drv(st2, 'D11'); d2.potentialCeiling = 60; const o2 = baseOVRExact(d2), p2 = potentialRating(d2);
  applySeasonAwardRewards(st2, 1);
  assert.ok(Math.abs(baseOVRExact(d2) - o2 - 2) < 0.15);
  const fsPot = st2.driverAwards.rewards['futurestar-s1'].potential.applied + st2.driverAwards.rewards['doty-s1'].potential.applied;
  assert.equal(fsPot, 4);
  assert.equal(potentialRating(d2) - p2, 4 + (st2.driverAwards.rewards['ydotw-milestone-s1-D11']?.potential.applied || 0));
});

test('rewards respect the existing limits: potential 99, Base OVR 95', () => {
  const st = playSeason(world(6), () => ({ D11: { gridPos: 5, finishPos: 1 } }));
  processSeasonAwards(st);
  const d = drv(st, 'D11');
  d.potentialCeiling = 105; // already at the 99 cap
  for (const k of DEV_ATTRIBUTE_KEYS) d[k] = 97.5; // Base OVR ≈ 94.2, close to the 95 cap
  applySeasonAwardRewards(st, 1);
  assert.equal(potentialRating(d), 99);
  assert.ok(baseOVRExact(d) <= 95);
  assert.ok(st.driverAwards.rewards['wdc-s1'].ovr.applied < 2, 'the cap cut the reward, recorded as applied');
});

test('13. Future Star 1.5× growth covers exactly rounds 1–6 of the next season', () => {
  const st = world(8);
  makeYoung(st, 'D11', 22);
  playSeason(st, () => ({ D11: { gridPos: 5, finishPos: 3 } }));
  const fs = processSeasonAwards(st).awards.find((a) => a.type === 'futurestar');
  assert.equal(fs.driver, 'D11');
  const own = st.driverAwards.devBoosts.filter((b) => b.awardId === fs.id);
  assert.equal(own.length, 1);
  assert.deepEqual([own[0].season, own[0].round, own[0].lastSeason, own[0].lastRound, own[0].mult], [2, 1, 2, 6, 1.5]);
  const m = (s, r) => devMultiplierAt(st.driverAwards, 'D11', s, r).mult;
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7].map((r) => m(2, r)), [1.5, 1.5, 1.5, 1.5, 1.5, 1.5, 1]);
});

test('14. overlapping growth boosts use the strongest multiplier, never the product', () => {
  const st = world(8);
  makeYoung(st, 'D11', 22);
  playSeason(st, () => ({ D11: { gridPos: 5, finishPos: 3 } }));
  processSeasonAwards(st);
  // Season 2: a Young DOTW in round 1 adds 1.25× for rounds 2–4 on top of Future Star's 1.5×
  st.season = { year: 2, round: 1, totalRounds: 8, currentDay: 1 };
  runGP(st, race({ D11: { gridPos: 15, finishPos: 3 } }, { round: 1, season: 2 }));
  assert.equal(awardHistory(st, { type: 'ydotw', season: 2 })[0].driver, 'D11');
  const m = (r) => devMultiplierAt(st.driverAwards, 'D11', 2, r).mult;
  assert.deepEqual([2, 3, 4, 5, 6, 7].map(m), [1.5, 1.5, 1.5, 1.5, 1.5, 1]);
  // A second Young DOTW while one is live extends the window, still 1.25×
  const st2 = world(10);
  makeYoung(st2, 'D15', 21);
  runGP(st2, race({ D15: { gridPos: 15, finishPos: 6 } }, { round: 1 }));
  runGP(st2, race({ D15: { gridPos: 15, finishPos: 6 } }, { round: 2 }));
  const m2 = (r) => devMultiplierAt(st2.driverAwards, 'D15', 1, r).mult;
  assert.deepEqual([2, 3, 4, 5, 6].map(m2), [1.25, 1.25, 1.25, 1.25, 1]);
});

test('15. temporary boosts expire on their own and pruning leaves live ones alone', () => {
  const st = world(10);
  makeYoung(st, 'D15', 21);
  runGP(st, race({ D15: { gridPos: 15, finishPos: 6 } }, { round: 1 }));
  assert.equal(driverBoost(st, 'D15'), 2, 'round 2: DOTW');
  st.season.round = 3;
  assert.equal(driverBoost(st, 'D15'), 0, 'DOTW and Young DOTW boosts gone after one weekend');
  assert.ok(isAwardActive(st, awardHistory(st, { type: 'ydotw' })[0]), 'the growth boost still runs (rounds 2–4)');
  st.season.round = 5;
  assert.equal(isAwardActive(st, awardHistory(st, { type: 'ydotw' })[0]), false);
  runGP(st, race({}, { round: 5 }));
  assert.ok(st.driverAwards.devBoosts.every((b) => b.lastRound >= 6), 'expired growth boosts pruned');
});

// ─── 16–18. Saves, re-runs, AI drivers ───────────────────────────────────────

test('16. an old save with v1 Driver of the Week data loads and keeps working', () => {
  const st = world();
  const oldAward = { id: 'dotw-s1-r1', season: 1, round: 1, raceName: 'GP 1', driver: 'D15', team: 'T7', gridPos: 15, finishPos: 6, expectedPos: 14, score: 30, boost: 2, appliesTo: { season: 1, round: 2, lastSeason: 1, lastRound: 2, weekends: 1 } };
  st.driverAwards = { v: 1, history: [oldAward], boosts: [{ awardId: 'dotw-s1-r1', driver: 'D15', amount: 2, season: 1, round: 2, lastSeason: 1, lastRound: 2 }] };
  st.season.round = 2;
  const loaded = JSON.parse(JSON.stringify(st));
  assert.equal(driverBoost(loaded, 'D15'), 2, 'boost readable before migration');
  ensureDriverAwards(loaded);
  assert.equal(loaded.driverAwards.v, 2);
  assert.deepEqual(loaded.driverAwards.history[0], oldAward, 'history untouched');
  assert.equal(awardHistory(loaded, { driver: 'D15' }).length, 1, 'untyped records count as Driver of the Week');
  assert.equal(getActiveBoost(loaded, 'D15').type, 'dotw');
  assert.ok(Array.isArray(loaded.driverAwards.devBoosts) && loaded.driverAwards.rewards);
  assert.equal(featuredAward(loaded, 'D15').id, 'dotw-s1-r1');
});

test('an old save never gets past months awarded retroactively', () => {
  const st = marchSeason();
  delete st.driverAwards.monthlySince; // as if the save predates the awards system…
  st.season.currentDay = 50;           // …and is loaded in mid-April
  ensureDriverAwards(st);
  st.season.currentDay = 62;
  assert.deepEqual(processMonthlyAwards(st), [], 'March ended before the system existed');
});

test('hydrateState migrates a save without any awards data', () => {
  const payload = JSON.parse(JSON.stringify({ ...world(), driverAwards: undefined }));
  delete payload.driverAwards;
  assert.equal(hydrateState(payload), true);
  assert.ok(liveState.driverAwards && Array.isArray(liveState.driverAwards.history));
  assert.equal(liveState.driverAwards.history.length, 0);
});

test('17. re-running awards never duplicates records, boosts or rewards', () => {
  const st = world(6);
  makeYoung(st, 'D15', 21);
  const rec = race({ D15: { gridPos: 15, finishPos: 6 } });
  st.raceHistory.push(rec);
  processGrandPrixAwards(st, rec);
  processGrandPrixAwards(st, rec);
  const a = st.driverAwards;
  assert.equal(a.history.filter((h) => h.round === 1).length, 2, 'one DOTW + one Young DOTW');
  assert.equal(a.boosts.length, 2);
  assert.equal(a.devBoosts.length, 1);
  assert.equal(a.weekly.length, 1);
  // Direct DOTW re-run keeps only its own record too
  processDriverOfTheWeek(st, rec);
  assert.equal(a.history.filter((h) => (h.type || 'dotw') === 'dotw').length, 1);

  st.season.round = 2;
  for (let r = 2; r <= 6; r++) runGP(st, race({}, { round: r }));
  const first = processSeasonAwards(st);
  const again = processSeasonAwards(st);
  assert.equal(again.processed, false);
  assert.deepEqual(again.awards.map((x) => x.id), first.awards.map((x) => x.id));
  const forced = processSeasonAwards(st, { force: true });
  assert.equal(forced.processed, true, 'recomputable until rewards are applied');
  assert.equal(st.driverAwards.history.filter((h) => h.type === 'wdc').length, 1);
  applySeasonAwardRewards(st, 1);
  assert.equal(processSeasonAwards(st, { force: true }).processed, false, 'locked once rewards are applied');
  st.season.currentDay = 400;
  const monthly = awardHistory(st, { type: 'dotm' }).length;
  processMonthlyAwards(st, { final: true });
  assert.equal(awardHistory(st, { type: 'dotm' }).length, monthly);
});

test('18. AI drivers win, are boosted and are rewarded exactly like the player\'s', () => {
  const st = world(6);
  assert.ok(!st.team.drivers.some((d) => d.name === 'D11'), 'D11 drives for an AI team');
  makeYoung(st, 'D11', 22);
  playSeason(st, () => ({ D11: { gridPos: 5, finishPos: 1 } }));
  assert.ok(driverAwardList(st, 'D11').some((a) => a.type === 'ydotw'));
  // Race growth for an AI driver reads the Young DOTW multiplier
  const races = drv(st, 'D11').dev.history.filter((h) => h.kind === 'race');
  assert.ok(races.some((h) => h.growthMult === 1.25), 'AI growth boosted');
  processSeasonAwards(st);
  const d = drv(st, 'D11'); const o = baseOVRExact(d);
  const applied = applySeasonAwardRewards(st, 1);
  assert.ok(applied.some((e) => e.driver === 'D11' && e.type === 'wdc'));
  assert.ok(baseOVRExact(d) > o);
  assert.equal(featuredAward(st, 'D11').type, 'wdc', 'the World Champion card is the headline edition');
});

test('the featured edition is the most prestigious relevant one; old editions stay', () => {
  const st = world(6);
  playSeason(st, () => ({ D11: { gridPos: 5, finishPos: 1 } }));
  processSeasonAwards(st);
  st.season = { year: 2, round: 1, totalRounds: 6, currentDay: 1 };
  assert.equal(featuredAward(st, 'D11').type, 'wdc', 'reigning champion through the next season');
  st.season = { year: 3, round: 1, totalRounds: 6, currentDay: 1 };
  assert.equal(featuredAward(st, 'D11'), null, 'no longer current');
  assert.ok(driverAwardList(st, 'D11').length >= 3, 'the collection keeps every card');
});

test('weekly scoring reuses Driver of the Week: Young DOTW ranks by the DOTW score, with its threshold', () => {
  const st = world();
  makeYoung(st, 'D20', 21);
  const { ydotw } = runGP(st, race({})); // everyone finishes where they started
  assert.equal(ydotw, null, 'nobody stood out: no award below DOTW minScore');
  assert.equal(DOTW_CONFIG.minScore > 0, true);
});
