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
  beginPractice, finishPractice, beginQualifying, runQualiStage, decideQualiRun, confirmQualiStage, planQualiStage,
  beginRace, createRaceSim, saveRaceProgress, finishSprint, raceLapsFor,
} from './sessionRunner.js';
import { stageAdvice, runOutlook } from './qualifyingSession.js';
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

// ─── Qualifying runs and retries ─────────────────────────────────────────────

function readyForQuali(round, seed) {
  const ctx = career(round);
  ctx.wp.qualiSeed = seed;
  ['FP1', 'FP2', 'FP3'].forEach((id) => skipSession(ctx.wp, id));
  return ctx;
}

/** First Q1 (seed, stage, player row, decision) where one of our laps fails, matching `want`. */
function findFailedLap(want, seeds = 400) {
  for (let seed = 1; seed <= seeds; seed++) {
    const ctx = readyForQuali(bahrain, seed);
    beginQualifying(state, ctx, 'Q');
    const st = runQualiStage(state, ctx, 'Q', {});
    for (const row of st.rows.filter((r) => r.isPlayer)) {
      const d = row.decisions.find(want);
      if (d) return { ctx, st, row, d };
    }
  }
  return null;
}

const lapKey = (x) => JSON.stringify([x.release, x.flyStart, x.flyEnd, x.time, x.valid, x.failure]);

test('qualifying: run counts vary, never exceed the caps, and tyre sets carry across stages', () => {
  const counts = new Set();
  for (let seed = 1; seed <= 12; seed++) {
    const ctx = readyForQuali(bahrain, seed);
    beginQualifying(state, ctx, 'Q');
    for (let i = 0; i < 3; i++) {
      const st = runQualiStage(state, ctx, 'Q', {});
      st.rows.forEach((r) => {
        if (!r.isPlayer) counts.add(r.runs.length);
        assert.ok(r.runs.length <= 4, 'at most four runs per car per stage');
        assert.ok(r.runs.filter((x) => x.retry).length <= 2, 'at most two extra runs per stage');
        r.runs.forEach((x) => assert.ok(x.flyStart <= st.minutes || x.failure === 'flag', 'a flying lap starts before the flag'));
        r.runs.slice(1).forEach((x, k) => assert.ok(x.release >= r.runs[k].inEnd - 1e-9, 'one run at a time'));
      });
      confirmQualiStage(state, ctx, 'Q');
    }
    assert.equal(ctx.wp.grid.length, 22);
  }
  assert.ok(counts.has(1) && counts.has(2), 'AI teams make different run decisions');
});

test('qualifying: the player can plan one to three runs, limited by the clock', () => {
  const ctx = readyForQuali(bahrain, 11);
  beginQualifying(state, ctx, 'Q');
  const [a, b] = ctx.teams[0].drivers.map((d) => d.name);
  const adv = stageAdvice(planQualiStage(state, ctx, 'Q'), a, ctx.wp.sessions.Q.tyreSets[a]);
  assert.ok(adv.maxRuns >= 2, 'Q1 allows at least two runs');
  const st = runQualiStage(state, ctx, 'Q', { [a]: { runs: 1, release: 'late' }, [b]: { runs: 3, release: 'late' } });
  const ra = st.rows.find((r) => r.name === a);
  const rb = st.rows.find((r) => r.name === b);
  assert.equal(ra.plan.runs, 1);
  assert.equal(rb.plan.requested, 3);
  assert.equal(rb.plan.runs, Math.min(3, adv.runsByTime), 'three runs only where the stage has the time');
  // Two runs with a mid-stage final release still fit both runs (the banker isn't silently dropped)
  const ctx2 = readyForQuali(bahrain, 12);
  beginQualifying(state, ctx2, 'Q');
  const st2 = runQualiStage(state, ctx2, 'Q', { [a]: { runs: 2, release: 'mid' }, [b]: { runs: 2, release: 'early' } });
  st2.rows.filter((r) => r.isPlayer).forEach((r) => assert.equal(r.plan.runs, 2, `${r.name}: both runs fit`));
  // Tyres: every run took a set; new ones are counted down
  const start = ctx.wp.sessions.Q.stageInput.tyreStart[b];
  const used = rb.runs.filter((x) => x.newSet && x.compound === 'Soft').length;
  assert.equal(ctx.wp.sessions.Q.tyreSets[b].Soft, start.Soft - used);
});

test('qualifying: a failed lap offers a retry that replays the stage without changing earlier laps', () => {
  const hit = findFailedLap((d) => d.possible);
  assert.ok(hit, 'some seed has a failed lap with time to go again');
  const { ctx, st, row, d } = hit;
  assert.equal(d.choice, null, 'waiting for the player');
  const out = runOutlook(st, row.name, d.minute);
  assert.ok(out.completed >= 1);
  const before = JSON.parse(JSON.stringify(st.rows));
  const st2 = decideQualiRun(state, ctx, 'Q', row.name, { runIndex: d.runIndex, choice: 'retry' });
  before.forEach((r) => {
    const r2 = st2.rows.find((x) => x.name === r.name);
    r.runs.filter((x) => x.flyEnd <= d.minute).forEach((x, k) => assert.equal(lapKey(r2.runs[k]), lapKey(x), `${r.name}'s lap before the call is unchanged`));
  });
  const row2 = st2.rows.find((r) => r.name === row.name);
  assert.equal(row2.decisions.find((x) => x.runIndex === d.runIndex).choice, 'retry');
  const retry = row2.runs.find((x) => x.kind === 'retry');
  assert.ok(retry, 'the car went out again');
  assert.ok(retry.release >= row2.runs[d.runIndex].inEnd, 'after the failed run came back in');
  // Deciding the same lap twice changes nothing
  const st3 = decideQualiRun(state, ctx, 'Q', row.name, { runIndex: d.runIndex, choice: 'stay' });
  assert.deepEqual(st3.rows.find((r) => r.name === row.name).runs.map(lapKey), row2.runs.map(lapKey));
  // The rest of qualifying still produces a full grid
  confirmQualiStage(state, ctx, 'Q');
  for (let i = 1; i < 3; i++) { runQualiStage(state, ctx, 'Q', {}); confirmQualiStage(state, ctx, 'Q'); }
  assert.equal(ctx.wp.grid.length, 22);
});

test('qualifying: staying in ends the car\'s running; a retry is never granted without time', () => {
  const hit = findFailedLap((d) => d.plannedLeft > 0);
  assert.ok(hit, 'some seed fails a lap with a run still planned');
  const { ctx, row, d } = hit;
  const st2 = decideQualiRun(state, ctx, 'Q', row.name, { runIndex: d.runIndex, choice: 'stay' });
  const row2 = st2.rows.find((r) => r.name === row.name);
  assert.equal(row2.runs.length, d.runIndex + 1, 'no more runs after staying in');

  const late = findFailedLap((d) => !d.possible && d.plannedLeft === 0);
  assert.ok(late, 'some seed fails a lap with no time left');
  const st3 = decideQualiRun(state, late.ctx, 'Q', late.row.name, { runIndex: late.d.runIndex, choice: 'retry' });
  const row3 = st3.rows.find((r) => r.name === late.row.name);
  assert.equal(row3.runs.length, late.row.runs.length, 'no run is added when the clock says no');
  assert.equal(row3.decisions.find((x) => x.runIndex === late.d.runIndex).applied, 'stay');
});

test('sprint qualifying: every run is on a new set of the mandated compound', () => {
  const ctx = career(miami);
  ctx.wp.qualiSeed = 99;
  skipSession(ctx.wp, 'FP1');
  beginQualifying(state, ctx, 'SQ');
  for (let i = 0; i < 3; i++) {
    const st = runQualiStage(state, ctx, 'SQ', { });
    st.rows.forEach((r) => r.runs.forEach((x) => {
      assert.equal(x.newSet, true, `${r.name} ${st.stageId}: new set`);
      assert.equal(x.compound, i < 2 ? 'Medium' : 'Soft');
    }));
    confirmQualiStage(state, ctx, 'SQ');
  }
  assert.equal(ctx.wp.sprintGrid.length, 22);
});
