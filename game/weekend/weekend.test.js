import test from 'node:test';
import assert from 'node:assert/strict';
import { state, resetAiTeams } from '../../state.js';
import { calendar } from '../../data/calendar.js';
import { ensureFinanceState } from '../../utils/financeSystem.js';
import { ensureEngineeringState } from '../../utils/engineeringSystem.js';
import { generateWeekendContext } from '../../utils/weekendForm.js';
import { getSessionState } from '../../utils/weekendModel.js';
import { syncStandingsFromHistory } from '../../utils/championshipModel.js';
import { REGULATIONS, knockoutPlan, sprintLapsFor, weekendFormatFor } from './regulations.js';
import { ensureWeekend, weekendSessions, startSession, completeSession, skipSession, currentSession, isParcFerme } from './weekendState.js';
import {
  beginPractice, finishPractice, beginQualifying, runQualiStage, confirmQualiStage, planQualiStage,
  beginRace, createRaceSim, saveRaceProgress, finishSprint, raceLapsFor,
} from './sessionRunner.js';
import { stageAdvice } from './qualifyingSession.js';
import { ensureSetupLab } from '../setup/setupLab.js';

const bahrain = calendar.find((t) => t.name === 'Bahrain Grand Prix');
const miami = calendar.find((t) => t.name === 'Miami Grand Prix');

function career(round) {
  resetAiTeams();
  const team = state.aiTeams.find((t) => t.name === 'Williams');
  state.aiTeams = state.aiTeams.filter((t) => t !== team);
  state.team = team;
  state.season = { year: 1, round: round.round, totalRounds: 24, currentDay: 1, calendar: [...calendar], rules: { weather: false } };
  state.standings = { drivers: {}, teams: {} };
  state.raceHistory = [];
  state.weekendProgress = null;
  state.raceWeekend = null;
  state.setupLab = undefined;
  state.finance = undefined;
  state.engineering = undefined;
  ensureFinanceState(state);
  ensureEngineeringState(state);
  const teams = [{ ...team, drivers: team.drivers.slice(0, 2), isPlayerTeam: true }, ...state.aiTeams];
  const wp = ensureWeekend(state, round);
  wp.qualiSeed = 4242;
  wp.weekendContext = generateWeekendContext(teams, round, [], state);
  wp.weekendContext.raceSeed = 777;
  return { round, teams, wp };
}

function runQuali(ctx, id) {
  assert.ok(beginQualifying(state, ctx, id), `${id} starts`);
  const stages = [];
  for (let i = 0; i < 3; i++) {
    const st = runQualiStage(state, ctx, id, {});
    stages.push(st);
    const r = confirmQualiStage(state, ctx, id);
    assert.equal(r.done, i === 2);
  }
  return stages;
}

test('formats: sprint rounds get the sprint format, others standard', () => {
  assert.equal(weekendFormatFor(bahrain, { season: { rules: {} } }).id, 'standard');
  assert.equal(weekendFormatFor(miami, { season: { rules: {} } }).id, 'sprint');
  assert.equal(weekendFormatFor(miami, { season: { rules: { sprints: false } } }).id, 'standard');
  assert.deepEqual(weekendFormatFor(bahrain, {}).sessions.map((s) => s.id), ['FP1', 'FP2', 'FP3', 'Q', 'RACE']);
  assert.deepEqual(weekendFormatFor(miami, { season: {} }).sessions.map((s) => s.id), ['FP1', 'SQ', 'SPRINT', 'Q', 'RACE']);
});

test('knockout sizes follow the field', () => {
  assert.deepEqual(knockoutPlan(20).eliminated, [5, 5, 0]);
  assert.deepEqual(knockoutPlan(22).eliminated, [6, 6, 0]);
  assert.deepEqual(knockoutPlan(22).running, [22, 16, 10]);
  assert.equal(sprintLapsFor(miami, 5.41), 19);
});

test('sessions cannot be skipped or repeated', () => {
  const ctx = career(bahrain);
  const { wp } = ctx;
  assert.equal(startSession(wp, 'Q'), false, 'qualifying before practice is refused');
  assert.equal(currentSession(wp, { raceWindowOpen: true }).id, 'FP1');
  assert.equal(weekendSessions(wp, { raceWindowOpen: false }).every((s) => s.status === 'upcoming'), true, 'nothing opens before the race window');
  const fp1 = beginPractice(state, ctx, 'FP1', {});
  assert.ok(fp1 && fp1.drivers.length === 22);
  assert.equal(completeSession(wp, 'FP2'), false, 'cannot complete a session that has not started');
  const again = beginPractice(state, ctx, 'FP1', {});
  assert.strictEqual(again, fp1, 'resuming returns the same session, not a re-roll');
  const xp0 = state.team.carXP || 0;
  assert.ok(finishPractice(state, ctx, 'FP1'));
  assert.equal(finishPractice(state, ctx, 'FP1'), null, 'finishing twice is refused');
  assert.equal((state.team.carXP || 0) - xp0, REGULATIONS.practice.carXp.FP1);
  assert.equal(beginPractice(state, ctx, 'FP1', {}), null, 'a completed session cannot be re-run');
  assert.ok(skipSession(wp, 'FP2'), 'practice can be skipped on purpose');
  assert.equal(skipSession(wp, 'Q'), false, 'qualifying cannot be skipped');
});

test('standard weekend: practice → Q1/Q2/Q3 → grid → race', () => {
  const ctx = career(bahrain);
  const { wp } = ctx;
  ensureSetupLab(state);
  for (const id of ['FP1', 'FP2', 'FP3']) {
    const progs = Object.fromEntries(ctx.teams[0].drivers.map((d) => [d.name, id === 'FP1' ? 'setup' : 'long']));
    assert.ok(beginPractice(state, ctx, id, progs));
    const res = finishPractice(state, ctx, id);
    assert.equal(res.classification.length, 22);
    assert.ok(res.classification[0].best > 60);
  }
  assert.ok((state.setupLab.weekend?.runs?.length || 0) > 0, 'setup programme fed the setup lab');
  assert.equal(isParcFerme(wp), false);
  const planned = (() => { beginQualifying(state, ctx, 'Q'); return planQualiStage(state, ctx, 'Q'); })();
  assert.equal(isParcFerme(wp), true, 'parc fermé from qualifying');
  assert.ok(state.setupLab.weekend.locked);
  const adv = stageAdvice(planned, ctx.teams[0].drivers[0].name, wp.sessions.Q.tyreSets[ctx.teams[0].drivers[0].name]);
  assert.ok(['early', 'mid', 'late'].includes(adv.recommended));
  const stages = [];
  for (let i = 0; i < 3; i++) {
    stages.push(runQualiStage(state, ctx, 'Q', {}));
    confirmQualiStage(state, ctx, 'Q');
  }
  assert.equal(stages[0].rows.length, 22);
  assert.equal(stages[0].eliminated.length, 6);
  assert.equal(stages[1].rows.length, 16);
  assert.equal(stages[1].eliminated.length, 6);
  assert.equal(stages[2].rows.length, 10);
  // Eliminated cars never appear in the next stage
  stages[0].eliminated.forEach((n) => assert.ok(!stages[1].rows.some((r) => r.name === n)));
  assert.equal(wp.qualifyingComplete, true);
  assert.equal(wp.grid.length, 22);
  assert.deepEqual(wp.grid.slice(0, 10).map((g) => g.driver.name), stages[2].rows.map((r) => r.name), 'Q3 sets the top ten');
  assert.deepEqual(wp.grid.slice(10, 16).map((g) => g.driver.name), stages[1].rows.filter((r) => r.eliminated).map((r) => r.name));
  assert.equal(currentSession(wp, { raceWindowOpen: true }).id, 'RACE');
  const sess = getSessionState({ raceWindowOpen: true, daysUntilRace: 0, weekendProgress: wp });
  assert.equal(sess.qualiDone, true);
  assert.equal(sess.steps.find((s) => s.id === 'race').status, 'next');
});

test('sprint weekend: SQ grid feeds only the sprint; Q sets the Grand Prix grid; sprint points count', () => {
  const ctx = career(miami);
  const { wp } = ctx;
  assert.equal(wp.format, 'sprint');
  assert.ok(beginPractice(state, ctx, 'FP1', {}));
  finishPractice(state, ctx, 'FP1');
  assert.equal(state.team.carXP >= REGULATIONS.practice.carXp.sprintFP1, true);
  const sq = runQuali(ctx, 'SQ');
  assert.equal(isParcFerme(wp), true, 'sprint weekends lock the setup from sprint qualifying');
  // SQ1/SQ2 on mediums, SQ3 on softs
  assert.ok(sq[0].rows.every((r) => r.runs.every((x) => x.compound === 'Medium')));
  assert.ok(sq[2].rows.every((r) => r.runs.every((x) => x.compound === 'Soft')));
  assert.equal(wp.sprintGrid.length, 22);
  assert.equal(wp.grid, null, 'the Grand Prix grid is not set by sprint qualifying');
  assert.equal(currentSession(wp, { raceWindowOpen: true }).id, 'SPRINT');

  // Sprint race, interrupted and resumed after a "refresh"
  assert.ok(beginRace(state, ctx, 'SPRINT'));
  const laps = raceLapsFor(ctx, 'SPRINT');
  const simA = createRaceSim(state, ctx, 'SPRINT');
  const player = ctx.teams[0].drivers[0].name;
  for (let i = 0; i < 5; i++) simA.step();
  simA.command(player, 'PACE', 'Push');
  for (let i = 0; i < 3; i++) simA.step();
  saveRaceProgress(wp, 'SPRINT', simA);
  const resumed = createRaceSim(state, ctx, 'SPRINT');
  assert.equal(resumed.lap, 8);
  assert.equal(resumed.carOf(player).cum, simA.carOf(player).cum, 'resumed race matches the original exactly');
  assert.equal(resumed.carOf(player).paceMode, 'Push');

  const before = JSON.parse(JSON.stringify(state.standings));
  const out = finishSprint(state, ctx, resumed);
  assert.equal(out.finishers[0].lapTimes.length, laps);
  const scored = out.result.classification.filter((r) => r.points > 0);
  assert.ok(scored.length <= 8);
  assert.equal(out.result.classification[0].points, out.result.classification[0].retired ? 0 : 8);
  const winner = out.result.classification[0];
  assert.equal(state.standings.drivers[winner.name] - (before.drivers[winner.name] || 0), winner.points);
  const sprintRec = state.raceHistory.find((r) => r.type === 'sprint');
  assert.ok(sprintRec, 'sprint recorded in history');
  // The championship model (rebuilt from history) agrees with the standings
  assert.deepEqual(syncStandingsFromHistory(state), []);
  // Sprint grid really came from SQ
  assert.equal(out.result.classification.find((r) => r.name === wp.sprintGrid[0].driver.name).grid, 1);

  // Grand Prix qualifying runs independently
  runQuali(ctx, 'Q');
  assert.equal(wp.grid.length, 22);
  assert.equal(wp.qualifyingComplete, true);
  assert.notStrictEqual(wp.grid, wp.sprintGrid);
  assert.equal(currentSession(wp, { raceWindowOpen: true }).id, 'RACE');
});

test('older saves map onto sessions without losing the grid', () => {
  const legacy = { round: miami.round, qualifyingComplete: true, practiceComplete: true, grid: [{ driver: { name: 'X' }, team: { name: 'T' } }], selectedStrategies: {} };
  state.weekendProgress = legacy;
  state.season = { year: 1, round: miami.round, rules: {} };
  const wp = ensureWeekend(state, miami);
  assert.equal(wp.format, 'sprint');
  assert.equal(wp.sessions.SQ.status, 'completed');
  assert.equal(wp.sessions.Q.status, 'completed');
  assert.ok(wp.sprintGrid, 'legacy grid serves the sprint');
  assert.equal(currentSession(wp, { raceWindowOpen: true }).id, 'SPRINT');
  assert.equal(wp.practiceComplete, true);
});
