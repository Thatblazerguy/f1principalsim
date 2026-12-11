import test from 'node:test';
import assert from 'node:assert/strict';
import { calendar } from '../../data/calendar.js';
import { getRoundRaceDay } from '../../utils/seasonTimeline.js';
import { resolveNextAction } from './nextAction.js';

const standard = calendar.find((t) => !t.sprint);
const sprint = calendar.find((t) => t.sprint);

const done = { status: 'completed' };
function save(round, { day = getRoundRaceDay(round.round), sessions = null, wp = undefined, sprints = true } = {}) {
  return {
    season: { year: 1, round: round.round, totalRounds: 24, currentDay: day, calendar: [...calendar], rules: { sprints } },
    weekendProgress: wp !== undefined ? wp : sessions ? { round: round.round, format: round.sprint && sprints ? 'sprint' : 'standard', sessions } : null,
  };
}

test('factory days: advance to the race weekend', () => {
  const a = resolveNextAction(save(standard, { day: getRoundRaceDay(standard.round) - 3 }));
  assert.equal(a.kind, 'advance');
  assert.equal(a.label, 'Advance to Race Weekend');
  assert.match(a.detail, /in 3 days/);
});

test('standard weekend steps through FP1 → FP2 → FP3 → Qualifying → Race strategy', () => {
  assert.equal(resolveNextAction(save(standard, { sessions: {} })).label, 'Move to FP1');
  assert.equal(resolveNextAction(save(standard, { sessions: { FP1: done } })).label, 'Move to FP2');
  assert.equal(resolveNextAction(save(standard, { sessions: { FP1: done, FP2: done } })).label, 'Move to FP3');
  assert.equal(resolveNextAction(save(standard, { sessions: { FP1: done, FP2: done, FP3: done } })).label, 'Move to Qualifying');
  const race = resolveNextAction(save(standard, { sessions: { FP1: done, FP2: done, FP3: done, Q: done } }));
  assert.equal(race.kind, 'strategy');
  assert.equal(race.label, 'Continue to Race Strategy');
  assert.equal(race.sessionId, 'RACE');
});

test('sprint weekend follows its own format', () => {
  assert.equal(resolveNextAction(save(sprint, { sessions: { FP1: done } })).label, 'Move to Sprint Qualifying');
  assert.equal(resolveNextAction(save(sprint, { sessions: { FP1: done, SQ: done } })).label, 'Continue to Sprint Strategy');
  assert.equal(resolveNextAction(save(sprint, { sessions: { FP1: done, SQ: done, SPRINT: done } })).label, 'Move to Qualifying');
});

test('sprint round with sprints turned off runs the standard format', () => {
  assert.equal(resolveNextAction(save(sprint, { sessions: { FP1: done }, sprints: false })).label, 'Move to FP2');
});

test('a session under way is resumed', () => {
  const a = resolveNextAction(save(standard, { sessions: { FP1: done, FP2: { status: 'in_progress' } } }));
  assert.equal(a.kind, 'resume');
  assert.equal(a.label, 'Resume FP2');
});

test('already on the next session: no button to go there again', () => {
  const s = save(standard, { sessions: { FP1: done } });
  const a = resolveNextAction(s, { screen: 'weekend', view: 'session', sessionId: 'FP2' });
  assert.equal(a.kind, 'here');
  assert.equal(a.disabled, true);
  // Looking at FP1's results instead: offer FP2
  assert.equal(resolveNextAction(s, { screen: 'weekend', view: 'session', sessionId: 'FP1' }).label, 'Move to FP2');
});

test('after the Grand Prix: continue to the next race weekend', () => {
  const next = calendar.find((t) => t.round === standard.round + 1);
  const s = save(next, { day: getRoundRaceDay(standard.round), wp: { round: standard.round, raceComplete: true } });
  const a = resolveNextAction(s);
  assert.equal(a.kind, 'nextWeekend');
  assert.equal(a.label, 'Continue to Next Race Weekend');
  assert.match(a.detail, new RegExp(next.name));
});

test('season over: offseason', () => {
  const s = save(standard);
  s.season.round = 25;
  assert.equal(resolveNextAction(s).kind, 'offseason');
});

test('legacy save flags map onto sessions', () => {
  const a = resolveNextAction(save(standard, { wp: { round: standard.round, practiceComplete: true, qualifyingComplete: true } }));
  assert.equal(a.label, 'Continue to Race Strategy');
});
