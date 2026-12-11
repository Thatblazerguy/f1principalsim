import test from 'node:test';
import assert from 'node:assert/strict';
import { state, resetAiTeams } from '../../state.js';
import { calendar } from '../../data/calendar.js';
import { QuickRaceSim } from '../raceSimulator.js';
import {
  strategyContext, recommendPlans, makePlan, validatePlan, snapshotStrategy, buildRaceForecast, forecastOutlook,
  wetnessAt, crossoverLapOf, estimatePlan, scPitDecision, plannedPitDecision, CROSSOVER_WETNESS,
  planFromShared, planLabel, sharedPlanKey, initialPlan,
} from './raceStrategy.js';

const track = calendar[3]; // Bahrain
const LAPS = track.laps;

function field() {
  resetAiTeams();
  state.season = { year: 1, rules: { weather: false } };
  const teams = state.aiTeams.map((t, i) => (i === 0 ? { ...t, isPlayerTeam: true } : t));
  return teams;
}

function ctxFor(team, driver, forecast = null, extra = {}) {
  return strategyContext({ team, driver, round: track, laps: LAPS, weekendContext: null, appState: state, forecast, ...extra });
}

const strategyOf = (plans, weather = null) => ({ version: 1, plans, weather, forecast: null });

test('recommendations are legal, ranked by estimated time, and windows hold their stops', () => {
  const teams = field();
  const ctx = ctxFor(teams[0], teams[0].drivers[0]);
  const recs = recommendPlans(ctx, { count: 4 });
  assert.ok(recs.length >= 3);
  for (let i = 1; i < recs.length; i++) assert.ok(recs[i].total >= recs[0].total);
  recs.forEach((r) => {
    assert.equal(r.compounds.length, r.pitLaps.length + 1);
    assert.ok(new Set(r.compounds).size >= 2, 'two dry compounds');
    assert.equal(validatePlan(makePlan(r), { laps: LAPS }).filter((x) => x.blocking).length, 0);
    r.windows.forEach((w, i) => assert.ok(w.earliest <= r.pitLaps[i] && r.pitLaps[i] <= w.latest));
  });
});

test('the quick race runs each driver on their own confirmed strategy', () => {
  const teams = field();
  const [a, b] = teams[0].drivers;
  const plans = {
    [a.name]: makePlan({ compounds: ['Medium', 'Hard'], pitLaps: [24], windows: [{ earliest: 22, optimal: 24, latest: 27 }] }),
    [b.name]: makePlan({ compounds: ['Soft', 'Medium', 'Soft'], pitLaps: [13, 36], windows: [{ earliest: 12, optimal: 13, latest: 15 }, { earliest: 34, optimal: 36, latest: 38 }] }),
  };
  const sim = new QuickRaceSim(teams, track, LAPS, null, {}, null, 'points', { seed: 4242, strategy: strategyOf(plans) });
  sim.scRange = null; sim.vscRange = null; // green race: the plan alone decides
  const { finishers } = sim.run();
  const fa = finishers.find((f) => f.driver.name === a.name);
  const fb = finishers.find((f) => f.driver.name === b.name);
  if (!fa.retired) {
    assert.equal(fa.stints[0].compound, 'Medium');
    assert.equal(fa.stints[1].compound, 'Hard');
    const pit = fa.stints[0].endLap;
    assert.ok(pit >= 20 && pit <= 28, `stop on lap ${pit} stays near its window`);
  }
  if (!fb.retired) {
    assert.equal(fb.stints[0].compound, 'Soft');
    assert.ok(fb.stops >= 2, 'two-stop plan stops twice');
  }
  assert.deepEqual(fa.plannedStrategy.compounds, ['Medium', 'Hard']);
});

test('same seed and strategy replay the same race', () => {
  const teams = field();
  const [a, b] = teams[0].drivers;
  const plans = { [a.name]: makePlan({ compounds: ['Medium', 'Hard'], pitLaps: [22] }), [b.name]: makePlan({ compounds: ['Hard', 'Medium'], pitLaps: [30] }) };
  const run = () => new QuickRaceSim(teams, track, LAPS, null, {}, null, 'points', { seed: 99, strategy: strategyOf(plans) }).run().finishers.map((f) => `${f.driver.name}:${f.time.toFixed(3)}`).join('|');
  assert.equal(run(), run());
});

test('safety car policy changes what the car does under the same safety car', () => {
  const teams = field();
  const [a] = teams[0].drivers;
  const go = (policy) => {
    const plans = { [a.name]: makePlan({ compounds: ['Medium', 'Hard'], pitLaps: [17], windows: [{ earliest: 15, optimal: 17, latest: 19 }] }, { scPolicy: policy }) };
    const sim = new QuickRaceSim(teams, track, LAPS, null, {}, null, 'points', { seed: 7, strategy: strategyOf(plans) });
    sim.scRange = [6, 9]; sim.vscRange = null;
    sim.cars.forEach((c) => { c.dnfLap = null; });
    const f = sim.run().finishers.find((x) => x.driver.name === a.name);
    return f.stints[0].endLap;
  };
  assert.ok(go('fresh_tyres') <= 9, 'fresh tyres boxes under the safety car');
  assert.ok(go('stay_out') >= 14, 'stay out keeps the planned stop');
});

test('rain during the race sends cars to intermediates without a two-compound disqualification', () => {
  const teams = field();
  const [a, b] = teams[0].drivers;
  const weather = { startWet: false, change: { kind: 'rain', lap: 30, ramp: 4, peak: 1.0, intensity: 'moderate' } };
  const plans = { [a.name]: makePlan({ compounds: ['Medium', 'Hard'], pitLaps: [36] }, { wetCall: 'Early' }), [b.name]: makePlan({ compounds: ['Medium', 'Hard'], pitLaps: [36] }, { wetCall: 'Late' }) };
  const sim = new QuickRaceSim(teams, track, LAPS, null, {}, null, 'points', { seed: 11, strategy: strategyOf(plans, weather) });
  sim.scRange = null; sim.vscRange = null;
  sim.cars.forEach((c) => { c.dnfLap = null; });
  const { finishers, replayData } = sim.run();
  assert.ok(replayData.events.some((e) => e.type === 'WEATHER'));
  const onInters = finishers.filter((f) => f.stints.some((s) => s.compound === 'Intermediate' || s.compound === 'Wet'));
  assert.ok(onInters.length >= finishers.length * 0.8, `${onInters.length} cars switched`);
  assert.equal(finishers.filter((f) => f.disqualified).length, 0);
  const lapOf = (n) => finishers.find((f) => f.driver.name === n).stints.find((s) => s.compound === 'Intermediate' || s.compound === 'Wet')?.startLap;
  assert.ok(lapOf(a.name) <= lapOf(b.name), 'early call boxes no later than late call');
});

test('forecast is deterministic, shows a window and hides the outcome', () => {
  const wp = { isWet: false, weekendContext: { raceSeed: 1234 } };
  const appState = { season: { rules: { weather: true } } };
  const f1 = buildRaceForecast({ appState, round: track, wp, laps: LAPS });
  const f2 = buildRaceForecast({ appState, round: track, wp, laps: LAPS });
  assert.deepEqual(f1, f2);
  assert.ok(f1.window[0] < f1.window[1]);
  assert.ok(forecastOutlook(f1).length >= 1);
  const snap = snapshotStrategy({ plans: {}, forecast: f1 });
  assert.equal(snap.forecast.actual, undefined);
  assert.deepEqual(snap.weather, f1.actual);
});

test('wetness ramps through the crossover', () => {
  const w = { startWet: false, change: { kind: 'rain', lap: 10, ramp: 4, peak: 1 } };
  assert.equal(wetnessAt(w, 9), 0);
  assert.equal(wetnessAt(w, 13), 1);
  const xo = crossoverLapOf(w, 50);
  assert.ok(wetnessAt(w, xo) >= CROSSOVER_WETNESS && wetnessAt(w, xo - 1) < CROSSOVER_WETNESS);
});

test('estimates respond to approach, policy and forecast', () => {
  const teams = field();
  const ctx = ctxFor(teams[0], teams[0].drivers[0]);
  const plan = { compounds: ['Medium', 'Hard'], pitLaps: [24] };
  const base = estimatePlan(ctx, plan).total;
  const preserve = estimatePlan({ ...ctx, approach: { pace: 'Conserve', tyres: 'Preserve', fuel: 'Standard', risk: 'Normal' } }, plan).total;
  assert.ok(preserve > base, 'conserving costs time');
  const rainy = { startWet: false, chance: 60, window: [20, 30] };
  assert.ok(estimatePlan({ ...ctx, forecast: rainy }, plan).total < base, 'a stop in the rain window is worth less');
});

test('decision rules: undercut, cover, overcut and safety-car policies', () => {
  assert.equal(plannedPitDecision({ lap: 20, target: 23, window: { earliest: 19, latest: 26 }, wearFrac: 0.6, lapsLeft: 30, ahead: { gap: 1.2, sameStops: true, pittedLastLap: false }, behind: null, undercutGain: 2 })?.kind, 'undercut');
  assert.equal(plannedPitDecision({ lap: 20, target: 23, window: { earliest: 19, latest: 26 }, wearFrac: 0.5, lapsLeft: 30, ahead: null, behind: { gap: 1.5, sameStops: true, pittedLastLap: true }, undercutGain: 2 })?.kind, 'cover');
  assert.equal(plannedPitDecision({ lap: 23, target: 23, window: { earliest: 19, latest: 26 }, wearFrac: 0.6, lapsLeft: 30, ahead: { gap: 2, sameStops: true, pittedLastLap: true }, behind: null, undercutGain: 2 })?.kind, 'overcut');
  assert.equal(plannedPitDecision({ lap: 23, target: 23, window: null, wearFrac: 0.6, lapsLeft: 30, ahead: null, behind: null, undercutGain: 2 })?.kind, 'planned');
  const base = { lap: 20, lapsLeft: 30, tyreAge: 12, wearFrac: 0.5, nextStop: 34, window: { earliest: 31, latest: 37 }, needsCompound: true, placesLost: 4, freshCanFinish: true };
  assert.equal(scPitDecision({ ...base, policy: 'stay_out' }), null);
  assert.equal(scPitDecision({ ...base, policy: 'track_position' }), null);
  assert.ok(scPitDecision({ ...base, policy: 'opportunistic' })?.pit);
  assert.ok(scPitDecision({ ...base, policy: 'fresh_tyres' })?.pit);
});

test('a drying race takes cars from inters to slicks once, with no tyre flip-flop', () => {
  const teams = field();
  const plans = {};
  teams[0].drivers.forEach((d) => { plans[d.name] = { compounds: ['Intermediate', 'Hard'], pitLaps: [27], windows: [{ earliest: 24, optimal: 25, latest: 27 }], scPolicy: 'window', approach: {}, wetCall: 'Crossover' }; });
  const weather = { startWet: true, change: { kind: 'drying', lap: 18, ramp: 12, peak: 0 } };
  for (const seed of [1, 2, 3, 4]) {
    const sim = new QuickRaceSim(teams, track, LAPS, null, {}, { isWet: true }, 'points', { seed, strategy: strategyOf(plans, weather) });
    while (!sim.finished) sim.step();
    sim.cars.forEach((c) => {
      const seq = c.stints.map((s) => s.compound);
      const wet = (x) => x === 'Intermediate' || x === 'Wet';
      for (let i = 1; i < seq.length; i++) {
        assert.ok(!( !wet(seq[i - 1]) && wet(seq[i])), `${c.driver.name} went back to wet tyres on a drying track: ${seq.join(' → ')}`);
        const lap = c.stints[i].startLap;
        if (wet(seq[i - 1]) && wet(seq[i])) assert.ok(lap < sim.crossoverLap - 6, `${c.driver.name} changed inters just before the crossover (lap ${lap})`);
      }
    });
  }
});

test('the strategy room and Setup and strategy share one plan per driver (dry and wet start)', () => {
  const teams = field();
  const d = teams[0].drivers[0];
  // Dry: a label locked in Setup and strategy opens in the room with its pit laps; the room's own settings survive
  const dryCtx = ctxFor(teams[0], d);
  const wp = { selectedStrategies: { [d.name]: 'S -> H (Custom: pit L17)' } };
  const draft = makePlan({ compounds: ['Medium', 'Hard'], pitLaps: [22] }, { scPolicy: 'stay_out', approach: { risk: 'Aggressive' } });
  const p = planFromShared({ wp, driverName: d.name, ctx: dryCtx, laps: LAPS, draft });
  assert.deepEqual(p.compounds, ['Soft', 'Hard']);
  assert.deepEqual(p.pitLaps, [17]);
  assert.equal(p.scPolicy, 'stay_out');
  assert.equal(p.approach.risk, 'Aggressive');
  assert.ok(p.windows[0].earliest <= 17 && p.windows[0].latest >= 17);
  // Room edits written back as a label read back to the same plan
  const edited = { ...p, compounds: ['Medium', 'Hard', 'Soft'], pitLaps: [15, 40] };
  wp.selectedStrategies[sharedPlanKey(d.name, false)] = planLabel(edited);
  const back = planFromShared({ wp, driverName: d.name, ctx: dryCtx, laps: LAPS });
  assert.deepEqual([back.compounds, back.pitLaps], [edited.compounds, edited.pitLaps]);
  assert.deepEqual(initialPlan({ wp, driverName: d.name, ctx: dryCtx, recs: [], laps: LAPS }).pitLaps, [15, 40]);
  // Wet start: the wet key keeps intermediates
  const wetCtx = ctxFor(teams[0], d, { startWet: true, chance: 60, window: [20, 30] });
  const wwp = { selectedStrategies: { [sharedPlanKey(d.name, true)]: planLabel({ compounds: ['Intermediate', 'Medium'], pitLaps: [20] }) } };
  const w = planFromShared({ wp: wwp, driverName: d.name, ctx: wetCtx, laps: LAPS });
  assert.deepEqual([w.compounds, w.pitLaps], [['Intermediate', 'Medium'], [20]]);
});
