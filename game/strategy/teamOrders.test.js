import test from 'node:test';
import assert from 'node:assert/strict';
import { state, resetAiTeams } from '../../state.js';
import { calendar } from '../../data/calendar.js';
import { QuickRaceSim } from '../raceSimulator.js';
import { tyreLife } from '../paceModel.js';
import { lapEffects, passAdjust, activeOrdersFor, ORDER_FX } from './teamOrders.js';

const track = calendar[3]; // Bahrain
const LAPS = track.laps;

function makeSim(seed = 7) {
  resetAiTeams();
  state.season = { year: 1, rules: { weather: false } };
  const teams = state.aiTeams.map((t, i) => (i === 0 ? { ...t, isPlayerTeam: true } : t));
  const sim = new QuickRaceSim(teams, track, LAPS, null, {}, null, 'points', { seed });
  sim.scRange = null; sim.vscRange = null; // green race unless a test sets one
  sim.cars.forEach((c) => { if (c.isPlayer) { c.dnfLap = null; c.riskOutcome = null; } });
  const [A, B] = sim.cars.filter((c) => c.isPlayer);
  return { sim, A, B };
}

/** Our two cars alone at the front, `gap` apart, on one long stint, no mistakes; the field well back. */
function isolate(sim, lead, rear, gap) {
  sim.cars.filter((c) => !c.isPlayer).forEach((c, i) => { c.cum = 80 + i * 0.4; });
  [lead, rear].forEach((c) => {
    c.launch = 0; c.incident = 0; c.pitLaps = []; c.compound = 'Hard'; c.plan = ['Hard', 'Medium'];
    c.usedCompounds = ['Hard']; c.stints = [{ compound: 'Hard', startLap: 1, endLap: null }];
    c.profile = { ...c.profile, mistakeChance: 0 };
  });
  lead.cum = 0; rear.cum = gap;
}

const order = (sim, name) => sim.cars.filter((c) => !c.retired).sort((a, b) => a.cum - b.cum).findIndex((c) => c.driver.name === name);
const radio = (sim) => sim.events.filter((e) => e.type === 'TEAM_ORDER');
const run = (sim, laps) => { for (let i = 0; i < laps; i++) sim.step(); };

test('no orders: every car runs with neutral order effects', () => {
  const { sim } = makeSim();
  run(sim, 3);
  assert.equal(sim.orders.active, false);
  sim.cars.filter((c) => !c.retired).forEach((c) => assert.deepEqual({ ...c.orderFx }, { pace: 0, wear: 1, mistakes: 1, attack: 0, defend: 0 }));
  assert.equal(radio(sim).length, 0);
});

test('Push: quicker laps and faster tyre wear than the same race without it', () => {
  let gain = 0;
  for (const seed of [11, 12, 13, 14, 15, 16]) {
    const base = makeSim(seed); isolate(base.sim, base.A, base.B, 30);
    const push = makeSim(seed); isolate(push.sim, push.A, push.B, 30);
    assert.ok(push.sim.command(push.A.driver.name, 'ORDER', 'PUSH'));
    run(base.sim, 8); run(push.sim, 8);
    assert.ok(push.A.tyreAge > base.A.tyreAge, 'pushing wears the tyres faster');
    assert.ok(Math.abs(push.A.tyreAge / base.A.tyreAge - ORDER_FX.PUSH.wear) < 1e-9);
    gain += base.A.cum - push.A.cum;
  }
  assert.ok(gain / 6 > 0.8, `pushing gains time over 8 laps (avg ${(gain / 6).toFixed(2)}s)`);
});

test('Manage tyres: slower laps and slower tyre wear', () => {
  const base = makeSim(21); isolate(base.sim, base.A, base.B, 30);
  const man = makeSim(21); isolate(man.sim, man.A, man.B, 30);
  man.sim.command(man.A.driver.name, 'ORDER', 'MANAGE');
  run(base.sim, 8); run(man.sim, 8);
  assert.ok(man.A.tyreAge < base.A.tyreAge);
  assert.ok(man.A.cum > base.A.cum + 1, 'managing costs lap time');
});

test('Defend: harder to pass only while a rival is close behind', () => {
  const { sim, A } = makeSim(31);
  run(sim, 3);
  sim.command(A.driver.name, 'ORDER', 'DEFEND');
  const ord = sim.cars.filter((c) => !c.retired).sort((a, b) => a.cum - b.cum);
  const i = ord.indexOf(A);
  const rival = ord[i + 1];
  const opts = { sc: false, vsc: false, wet: false, life: 30 };
  // Rival right behind: defensive lines (slower) but a big cut in the attacker's odds
  rival.cum = A.cum + 0.5;
  const fx = lapEffects(sim, A, ord, i, opts);
  assert.ok(fx.defend > 0 && fx.pace > 0);
  A.orderFx = fx;
  const adj = passAdjust(sim, rival.isPlayer ? ord[i + 2] : rival, A, 0.5);
  assert.ok(adj && adj.p < 0.5);
  // Nobody near: nothing to defend, no cost
  rival.cum = A.cum + 5;
  assert.equal(lapEffects(sim, A, ord, i, opts).pace, 0);
  // Safety car: no effect at all
  rival.cum = A.cum + 0.5;
  assert.equal(lapEffects(sim, A, ord, i, { ...opts, sc: true }).defend, 0);
});

test('Hold position: a much quicker teammate stays behind on track', () => {
  const free = makeSim(41); isolate(free.sim, free.A, free.B, 0.8);
  const held = makeSim(41); isolate(held.sim, held.A, held.B, 0.8);
  [free, held].forEach(({ B }) => { B.stratPace = -1.2; }); // B is far quicker
  held.sim.command(held.A.driver.name, 'ORDER', 'HOLD');
  run(free.sim, 10); run(held.sim, 10);
  assert.ok(order(free.sim, free.B.driver.name) < order(free.sim, free.A.driver.name), 'free to race, the quicker car passes');
  assert.ok(order(held.sim, held.B.driver.name) > order(held.sim, held.A.driver.name), 'under hold, it stays behind');
  assert.equal(held.sim.events.filter((e) => e.type === 'OVERTAKE' && e.driver === held.B.driver.name && e.victim === held.A.driver.name).length, 0);
  assert.equal(activeOrdersFor(held.sim, held.B).team, 'HOLD');
});

test('Swap positions: the lead car lifts and the swap happens as an on-track pass', () => {
  const { sim, A, B } = makeSim(51);
  isolate(sim, A, B, 1.5);
  B.profile = { ...A.profile }; // equal cars: no natural pass
  run(sim, 2);
  assert.ok(order(sim, A.driver.name) < order(sim, B.driver.name));
  const lapBefore = A.lapTimes.at(-1);
  sim.command(A.driver.name, 'ORDER', 'SWAP');
  assert.equal(activeOrdersFor(sim, A).team, 'SWAP_YIELD');
  let lap = 0;
  while (sim.orders.team?.kind === 'SWAP' && lap < 6) { sim.step(); lap++; }
  assert.ok(A.lapTimes[2] > lapBefore + 0.25, 'the lead car lifted');
  assert.ok(order(sim, B.driver.name) < order(sim, A.driver.name), 'positions swapped');
  const pass = sim.events.find((e) => e.type === 'OVERTAKE' && e.teamOrder);
  assert.equal(pass?.driver, B.driver.name, 'by an overtake on track');
  assert.ok(radio(sim).some((e) => e.kind === 'done' && /Swap complete/.test(e.text)));
  assert.equal(sim.orders.team.kind, 'HOLD', 'then they hold the new order');
});

test('Swap waits for the green flag under a safety car', () => {
  const { sim, A, B } = makeSim(61);
  isolate(sim, A, B, 1.2);
  B.profile = { ...A.profile };
  sim.scRange = [2, 6];
  run(sim, 1);
  sim.command(A.driver.name, 'ORDER', 'SWAP');
  assert.ok(radio(sim).some((e) => /restart/.test(e.text)));
  run(sim, 5); // laps 2–6 behind the safety car
  assert.ok(order(sim, A.driver.name) < order(sim, B.driver.name), 'no swap under the safety car');
  assert.equal(sim.orders.team.kind, 'SWAP');
  assert.equal(sim.orders.team.greenLaps, 0, 'safety car laps do not count against the swap');
});

test('Swap that cannot be done: too far back, or the gap never closes', () => {
  const far = makeSim(71); isolate(far.sim, far.A, far.B, 9);
  run(far.sim, 1);
  far.sim.command(far.A.driver.name, 'ORDER', 'SWAP');
  assert.equal(far.sim.orders.team, null);
  assert.equal(radio(far.sim).at(-1).kind, 'failed');

  const slow = makeSim(72); isolate(slow.sim, slow.A, slow.B, 5.5);
  slow.B.stratPace = 1.3; // the car behind is much slower: lifting can't bring it close
  slow.sim.command(slow.A.driver.name, 'ORDER', 'SWAP');
  run(slow.sim, 6);
  assert.equal(slow.sim.orders.team, null, 'called off');
  assert.ok(radio(slow.sim).some((e) => e.kind === 'failed' && /couldn't make the swap/i.test(e.text)));
  assert.ok(order(slow.sim, slow.A.driver.name) < order(slow.sim, slow.B.driver.name), 'no teleport: order unchanged');
});

test('changing and cancelling orders: the latest order is what the car runs', () => {
  const { sim, A, B } = makeSim(81);
  isolate(sim, A, B, 20);
  const wearStep = () => { const t0 = A.tyreAge; sim.step(); return (A.tyreAge - t0) / (A.wearRate || 1); };
  assert.equal(wearStep(), 1);
  sim.command(A.driver.name, 'ORDER', 'PUSH');
  assert.ok(Math.abs(wearStep() - ORDER_FX.PUSH.wear) < 1e-9);
  sim.command(A.driver.name, 'ORDER', 'MANAGE');
  assert.equal(A.instruction, 'MANAGE');
  assert.ok(Math.abs(wearStep() - ORDER_FX.MANAGE.wear) < 1e-9);
  sim.command(A.driver.name, 'ORDER', 'CLEAR');
  assert.equal(A.instruction, null);
  assert.equal(wearStep(), 1);

  // Let them race clears the team order and both personal instructions
  sim.command(A.driver.name, 'ORDER', 'HOLD');
  sim.command(A.driver.name, 'ORDER', 'PUSH');
  sim.command(B.driver.name, 'ORDER', 'DEFEND');
  assert.ok(sim.orders.active);
  sim.command(B.driver.name, 'ORDER', 'RACE');
  assert.equal(sim.orders.team, null);
  assert.equal(A.instruction, null);
  assert.equal(B.instruction, null);
  assert.equal(sim.orders.active, false);
  const kinds = radio(sim).map((e) => e.kind);
  assert.ok(kinds.filter((k) => k === 'issued').length >= 6, 'every order is acknowledged on the radio');
});

test('orders never override pit stops, and pushing ends when the tyres are finished', () => {
  const { sim, A, B } = makeSim(91);
  isolate(sim, A, B, 20);
  A.pitLaps = [4];
  sim.command(A.driver.name, 'ORDER', 'MANAGE');
  run(sim, 4);
  assert.equal(A.stops, 1, 'the planned stop still happens');

  B.compound = 'Soft'; B.tyreAge = tyreLife(B.profile, 'Soft') * 0.97; // worn out, short of a forced stop
  sim.command(B.driver.name, 'ORDER', 'PUSH');
  sim.step();
  assert.equal(B.instruction, null);
  assert.ok(radio(sim).some((e) => e.kind === 'failed' && e.driver === B.driver.name));
});

test('a retirement cancels the team order', () => {
  const { sim, A, B } = makeSim(95);
  isolate(sim, A, B, 3);
  sim.command(A.driver.name, 'ORDER', 'HOLD');
  B.dnfLap = sim.lap + 1;
  sim.step();
  assert.equal(sim.orders.team, null);
  assert.ok(radio(sim).some((e) => /Team orders cancelled/.test(e.text)));
});

test('orders replay with the race (a refreshed page resumes the same race)', () => {
  const a = makeSim(101);
  run(a.sim, 3);
  a.sim.command(a.A.driver.name, 'ORDER', 'PUSH');
  run(a.sim, 2);
  a.sim.command(a.B.driver.name, 'ORDER', 'SWAP');
  run(a.sim, 4);
  a.sim.command(a.A.driver.name, 'ORDER', 'RACE');
  run(a.sim, 3);

  const b = makeSim(101);
  b.sim.replay(a.sim.commandLog, a.sim.lap);
  assert.equal(b.sim.lap, a.sim.lap);
  a.sim.cars.forEach((c) => assert.equal(b.sim.carOf(c.driver.name).cum, c.cum));
  assert.deepEqual(radio(b.sim), radio(a.sim));
});
