/**
 * decisionLab.js: compares concrete pit decisions for one of our cars.
 *
 * Two independent evaluations:
 *
 *  evaluateOptions   deterministic projection, instant. For each option
 *                    ("pit now", "pit in 2", "extend 5", "run to the flag") it
 *                    works out our remaining race time with the pace model's
 *                    stint arithmetic, the expected loss to traffic on the
 *                    rejoin (overtakeChance against the car we come out
 *                    behind), and every rival's projected race time on their
 *                    estimated plan. Result: projected position, time gained or
 *                    lost against the best option, tyre advantage at the flag
 *                    and which rivals could undercut us while we wait.
 *
 *  simulateOptions   Monte Carlo check, on demand. Runs the rest of the race
 *                    many times with the strategy rollout simulator (which
 *                    mirrors the live engine's passing, dirty air and pit
 *                    rules) and reports the spread of finishing positions.
 *
 * Neither changes the race.
 */

import {
  expectedLapTime, stintTime, tyreLife, chooseNextCompound, pitLossOf, overtakeChance, attackSkill, defendSkill,
  dirtyAirPenalty, SC_PIT_FACTOR, VSC_PIT_FACTOR, DRY_COMPOUNDS,
} from "../paceModel.js";
import { stepLap, aiWantsToPit, needsCompoundRule } from "../strategy/strategyRollout.js";
import { snapshotFromEngine } from "../strategy/strategyFeatures.js";
import { mulberry32 } from "../setup/carSetup.js";
import { estimatePlan, gapSeconds } from "./rivalIntel.js";
import { BASIS, owesCompound, clamp, lastName, round1, round2 } from "./common.js";

export const DECISIONS = [
  { id: "pit_now", k: 0, label: "Pit now" },
  { id: "pit_2", k: 2, label: "Pit in 2 laps" },
  { id: "extend_5", k: 5, label: "Extend 5 laps" },
  { id: "no_stop", k: null, label: "Run to the flag" },
];

const neutralFactor = (n) => (n === "SC" ? SC_PIT_FACTOR : n === "VSC" ? VSC_PIT_FACTOR : 1);

/** Race time for the rest of the race after a stop on lap `atLap`, choosing (or forcing) the compound. */
function afterStopCost(profile, rest, atLap, used, totalLaps, forced = null) {
  const compound = forced || chooseNextCompound(profile, rest, used, { lap: atLap, totalLaps });
  const life = tyreLife(profile, compound);
  const opts = { totalLaps };
  if (life * 1.1 >= rest) return { compound, cost: stintTime(profile, compound, 0, rest, { ...opts, startLap: atLap }), stops: 1 };
  const half = Math.ceil(rest / 2);
  return {
    compound,
    cost: stintTime(profile, compound, 0, half, { ...opts, startLap: atLap }) + pitLossOf(profile)
      + stintTime(profile, compound, 0, rest - half, { ...opts, startLap: atLap + half }),
    stops: 2,
  };
}

/**
 * Lap frame for a car: the lap it is on (`cur`), whole laps left counting this
 * one, and the part of this lap already driven. Remaining-time sums run over
 * whole laps from the start of `cur` and then credit the part already done,
 * so two cars a few metres apart are compared on the same footing.
 */
function frame(engine, car) {
  const done = Math.floor(car.distance);
  return { cur: done + 1, laps: Math.max(0, engine.totalLaps - done), frac: Math.max(0, car.distance - done) };
}
const credit = (engine, car, f) => f.frac * expectedLapTime(car.profile, { compound: car.tireCompound, tyreAge: car.tyreAge, lap: f.cur, totalLaps: engine.totalLaps });

/**
 * Remaining race time for a stop after this lap plus `k` more on the current
 * tyres (k = 0 is "box this lap": the in-lap is still on the old set).
 */
function stopPlanTime(engine, car, f, k, pitFactor = 1, forced = null) {
  const opts = { totalLaps: engine.totalLaps };
  const onOld = Math.min(f.laps, k + 1);
  const before = stintTime(car.profile, car.tireCompound, car.tyreAge, onOld, { ...opts, startLap: f.cur });
  const restLaps = Math.max(1, f.laps - onOld);
  const rest = afterStopCost(car.profile, restLaps, f.cur + onOld, car.usedCompounds, engine.totalLaps, forced);
  return { before, pit: pitLossOf(car.profile) * pitFactor, rest, total: before + pitLossOf(car.profile) * pitFactor + rest.cost - credit(engine, car, f) };
}

/** Projected remaining race time for a rival on its estimated plan (stops come early under a neutralisation). */
function rivalRemaining(engine, car) {
  const f = frame(engine, car);
  const opts = { totalLaps: engine.totalLaps };
  if (car.pitStopStatus === "Pitting" || car.pitStopStatus === "InLap") {
    // Stopping now: finish this lap (in-lap), the stop, then the new set
    const t = stopPlanTime(engine, car, f, 0, 1, car.nextTire);
    const extra = car.pitStopStatus === "Pitting" ? (car.pitTimer || 0) - t.pit : 0; // pit loss already partly served
    return { time: t.total + extra, plan: { stopsLeft: t.rest.stops, stopInLaps: 0, compound: t.rest.compound } };
  }
  const plan = estimatePlan(engine, car);
  const life = tyreLife(car.profile, car.tireCompound);
  // Under a safety car / VSC the AI takes a cheap stop if one is due (LiveRaceEngine.aiLogic)
  const neutralStop = Boolean(engine.neutralisation) && f.laps > 5 && car.tyreAge >= 6 && (owesCompound(car.usedCompounds, engine.isWet) || car.tyreAge > life * 0.5);
  if (plan.stopsLeft === 0 && !neutralStop) {
    return { time: stintTime(car.profile, car.tireCompound, car.tyreAge, f.laps, { ...opts, startLap: f.cur }) - credit(engine, car, f), plan };
  }
  const k = neutralStop ? 0 : Math.min(plan.stopInLaps ?? 0, Math.max(0, f.laps - 2));
  const t = stopPlanTime(engine, car, f, k, k === 0 ? neutralFactor(engine.neutralisation) : 1);
  return { time: t.total, plan: { ...plan, stopInLaps: k, compound: t.rest.compound, neutralStop } };
}

/**
 * Expected time lost behind the car we rejoin behind: we follow at its pace
 * (plus dirty air) until a pass sticks. Per-lap pass odds come from the same
 * overtakeChance the race engine rolls.
 */
function trafficLoss(engine, us, blocker, ourLap, theirLap, gap, lapsAvailable) {
  if (!blocker || gap > 2.0 || gap < -0.5) return { loss: 0, laps: 0, p: null };
  const edge = theirLap - ourLap;
  if (edge <= 0.02) return { loss: 0, laps: 0, p: null }; // they're as quick: no hold-up, no gain either
  const p = overtakeChance({
    paceAdvantage: edge,
    attackerRacecraft: attackSkill(us.profile),
    defenderRacecraft: defendSkill(blocker.profile),
    difficulty: engine.overtakingDifficulty ?? 0.5,
    drs: true,
    tyreAgeDelta: blocker.tyreAge,
  });
  const stuck = Math.min(lapsAvailable, Math.max(0, 1 / p - 1));
  return { loss: stuck * (edge + dirtyAirPenalty(0.6, engine.overtakingDifficulty ?? 0.5)), laps: stuck, p };
}

/**
 * Deterministic comparison of pit options for one of our cars.
 * @param opts.rivalId  a rival to report head-to-head margins against
 * @param opts.decisions  override the option list
 */
export function evaluateOptions(engine, carId, { rivalId = null, decisions = DECISIONS, forceCompound = null } = {}) {
  const car = engine.cars.find((c) => c.id === carId);
  if (!car || car.retired || car.distance >= engine.totalLaps) return null;
  if (car.pitStopStatus === "InLap" || car.pitStopStatus === "Pitting") return { carId, inPitCycle: true, options: [] };

  const f = frame(engine, car);
  const { cur } = f;
  const lapsLeft = f.laps;
  const opts = { totalLaps: engine.totalLaps };
  const owes = owesCompound(car.usedCompounds, engine.isWet);
  const leader = engine.cars.find((c) => !c.retired);
  const ref = leader?.basePace || engine.track.baseTime;
  const running = engine.cars.filter((c) => !c.retired && c.distance < engine.totalLaps);
  const behindLeader = (c) => (leader.distance - c.distance) * ref + (c.pitStopStatus === "Pitting" ? c.pitTimer || 0 : 0);

  // Every rival's projected finish (seconds after the leader's current position)
  const rivals = running.filter((c) => c !== car).map((c) => {
    const rem = rivalRemaining(engine, c);
    return { car: c, now: behindLeader(c), remaining: rem.time, finish: behindLeader(c) + rem.time, plan: rem.plan };
  });
  const ourNow = behindLeader(car);
  const lapOf = (c, compound, age, lap) => expectedLapTime(c.profile, { compound, tyreAge: age, lap, totalLaps: engine.totalLaps });
  // Pace over the next n + 1 laps on current tyres. Gaps at the moment we stop =
  // gap now + (their pace sum − the leader's), so fractional laps cancel out.
  const paceSum = (c, n) => stintTime(c.profile, c.tireCompound, c.tyreAge, n + 1, { ...opts, startLap: cur });

  const options = decisions.filter((d) => {
    if (d.k === null) return !owes && lapsLeft > 1;
    return d.k <= lapsLeft - 2;
  }).map((d) => {
    if (d.k === null) {
      const time = stintTime(car.profile, car.tireCompound, car.tyreAge, lapsLeft, { ...opts, startLap: cur }) - credit(engine, car, f);
      const endAge = car.tyreAge + lapsLeft;
      return { ...d, compound: null, ourTime: time, traffic: { loss: 0, laps: 0, p: null }, rejoin: null, endAge, stops: 0, cliff: endAge > tyreLife(car.profile, car.tireCompound) };
    }
    const k = d.k;
    const factor = k === 0 ? neutralFactor(engine.neutralisation) : 1;
    const t = stopPlanTime(engine, car, f, k, factor, forceCompound);

    // Where we come out: every car's gap at the line when we stop, then our pit loss
    const leaderToStop = paceSum(leader, k);
    const ourAtStop = ourNow + paceSum(car, k) - leaderToStop;
    const field = rivals.map((r) => ({ r, at: r.now + (r.car.pitStopStatus === "Pitting" ? 0 : paceSum(r.car, k) - leaderToStop) }));
    const rejoinAt = ourAtStop + t.pit;
    const aheadOnRejoin = field.filter((x) => x.at < rejoinAt).sort((a, b) => b.at - a.at)[0] || null;
    const rejoinPos = field.filter((x) => x.at < rejoinAt).length + 1;
    const blocker = aheadOnRejoin?.r.car || null;
    const gapToBlocker = aheadOnRejoin ? rejoinAt - aheadOnRejoin.at : 99;
    const outLap = cur + k + 1;
    const ourFresh = lapOf(car, t.rest.compound, 1, outLap);
    const blockerLap = blocker ? lapOf(blocker, blocker.tireCompound, blocker.tyreAge + k + 1, outLap) : 0;
    const traffic = trafficLoss(engine, car, blocker, ourFresh, blockerLap, gapToBlocker, lapsLeft - k);
    return {
      ...d,
      compound: t.rest.compound,
      ourTime: t.total + traffic.loss,
      traffic,
      rejoin: { position: rejoinPos, behind: blocker ? blocker.driver.name : null, gap: blocker ? round1(gapToBlocker) : null },
      endAge: Math.max(0, lapsLeft - k - 1),
      stops: t.rest.stops,
      cliff: car.tyreAge + k + 1 > tyreLife(car.profile, car.tireCompound),
    };
  });
  if (!options.length) return { carId, inPitCycle: false, options: [] };

  // Projected positions and head-to-head with the chosen rival
  const rival = rivalId ? rivals.find((r) => r.car.id === rivalId) : null;
  options.forEach((o) => {
    const finish = ourNow + o.ourTime;
    o.finish = finish;
    o.position = rivals.filter((r) => r.finish < finish).length + 1;
    o.vsRival = rival ? round1(rival.finish - finish) : null; // + = we finish ahead
    if (rival) o.rivalEndAge = rival.plan?.stopsLeft === 0 ? rival.car.tyreAge + lapsLeft : Math.max(0, lapsLeft - (rival.plan?.stopInLaps ?? 0));
    // Who could undercut us while we wait: cars close behind whose window opens before our stop
    o.exposure = o.k === null || o.k > 0
      ? rivals.filter((r) => {
        const gap = r.now - ourNow;
        const due = r.plan?.stopInLaps != null && r.plan.stopInLaps <= (o.k ?? lapsLeft);
        return gap > 0 && gap < 3.5 && due && r.car.stops <= car.stops;
      }).map((r) => lastName(r.car.driver.name))
      : [];
  });
  options.sort((a, b) => a.finish - b.finish);
  const best = options[0];
  options.forEach((o) => { o.timeVsBest = round1(o.finish - best.finish); o.ourTime = round1(o.ourTime); o.traffic.loss = round1(o.traffic.loss); });
  const second = options[1] || null;
  return {
    carId,
    lap: cur,
    lapsLeft,
    owes,
    neutralisation: engine.neutralisation,
    options,
    best,
    margin: second ? round2(second.finish - best.finish) : null,
    rival: rival ? { id: rival.car.id, name: rival.car.driver.name, team: rival.car.team.name, plan: rival.plan } : null,
    basis: BASIS.model,
    notes: [
      "Lap times, tyre wear and pit loss from the race's own pace model.",
      "Rival stops are estimated from their tyre age and life; the AI may stop earlier to undercut.",
      engine.isWet ? "Wet race: crossover timing is not modelled here." : null,
    ].filter(Boolean),
  };
}

// ─── Monte Carlo check ──────────────────────────────────────────────────────

function cloneSnap(snap) {
  return { ...snap, cars: snap.cars.map((c) => ({ ...c, usedCompounds: c.usedCompounds.slice(), plan: c.plan ? c.plan.slice() : undefined })) };
}

function positionOf(snap, carId) {
  const legal = snap.cars.filter((c) => !needsCompoundRule(c, snap.isWet)).sort((a, b) => a.time - b.time);
  const i = legal.findIndex((c) => c.id === carId);
  return i >= 0 ? i + 1 : snap.cars.length;
}

/**
 * Rerun the rest of the race `rollouts` times for each option (common random
 * numbers across options). Safety cars / VSCs in progress are assumed to last
 * a typical 3 / 2 more laps (the real duration isn't known on the pit wall).
 */
export function simulateOptions(engine, carId, { rollouts = 24, seed = 7, decisions = DECISIONS, rivalId = null } = {}) {
  const snapshot = snapshotFromEngine(engine, carId);
  if (!snapshot) {
    return { available: false, reason: engine.isWet ? "Rollouts cover dry races only." : "Not available mid-stop or in the last laps." };
  }
  const me = snapshot.cars.find((c) => c.id === carId);
  const startPos = snapshot.cars.indexOf(me) + 1;
  const lapsLeft = snapshot.totalLaps - snapshot.lap;
  const neutralLaps = engine.neutralisation === "SC" ? 3 : engine.neutralisation === "VSC" ? 2 : 0;
  const acts = decisions.filter((d) => (d.k === null ? !needsCompoundRule(me, false) : d.k <= lapsLeft - 2));
  const results = acts.map((action) => {
    const positions = [];
    let aheadOfRival = 0;
    for (let i = 0; i < rollouts; i++) {
      const rng = mulberry32((seed * 7919 + i * 104729) >>> 0);
      const snap = cloneSnap(snapshot);
      const startLap = snap.lap;
      let stopped = false;
      // Rivals: the AI's wear rule, plus its cheap stop under a neutralisation (once)
      const neutralStop = (c, lap) => {
        if (!snap.neutral || c._neutralStop || lap - 1 >= snap.totalLaps - 5 || c.tyreAge < 6) return false;
        if (!needsCompoundRule(c, false) && c.tyreAge <= tyreLife(c.profile, c.compound) * 0.5) return false;
        c._neutralStop = true;
        return true;
      };
      const decide = (c, lap) => {
        if (c.id !== carId) return aiWantsToPit(c, lap - 1, snap.totalLaps, snap.isWet) || neutralStop(c, lap);
        if (action.k === null) return false;
        if (!stopped) {
          if (lap - 1 - startLap === action.k) { stopped = true; return true; }
          return false;
        }
        return aiWantsToPit(c, lap - 1, snap.totalLaps, snap.isWet);
      };
      while (snap.lap < snap.totalLaps) {
        snap.neutral = snap.lap - startLap < neutralLaps ? engine.neutralisation : null;
        stepLap(snap, rng, decide);
      }
      const pos = positionOf(snap, carId);
      positions.push(pos);
      if (rivalId && positionOf(snap, rivalId) > pos) aheadOfRival++;
    }
    positions.sort((a, b) => a - b);
    const meanPos = positions.reduce((s, p) => s + p, 0) / rollouts;
    return {
      id: action.id,
      label: action.label,
      k: action.k,
      meanPos: round1(meanPos),
      p10: positions[Math.floor(rollouts * 0.1)],
      p90: positions[Math.min(rollouts - 1, Math.floor(rollouts * 0.9))],
      pGain: round2(positions.filter((p) => p < startPos).length / rollouts),
      pLoss: round2(positions.filter((p) => p > startPos).length / rollouts),
      pAheadOfRival: rivalId ? round2(aheadOfRival / rollouts) : null,
    };
  }).sort((a, b) => a.meanPos - b.meanPos);
  return {
    available: true,
    rollouts,
    startPos,
    results,
    best: results[0],
    lap: snapshot.lap,
    basis: BASIS.sim,
    note: `Each option raced ${rollouts} times to the flag with the race's passing, dirty-air and pit rules. Rivals pit on tyre wear.`,
  };
}

/** Cheapest compound for a stop now, and how much the alternatives cost (for "switch compound" calls). */
export function compoundOptions(engine, car) {
  const f = frame(engine, car);
  const pool = engine.isWet ? ["Intermediate", "Wet"] : DRY_COMPOUNDS;
  // Still owing the two-compound rule: the next set must be a dry compound we haven't run
  const mustNew = owesCompound(car.usedCompounds, engine.isWet);
  const usedDry = new Set(car.usedCompounds.filter((x) => DRY_COMPOUNDS.includes(x)));
  return pool
    .filter((c) => !mustNew || !usedDry.has(c))
    .map((c) => {
      const r = afterStopCost(car.profile, Math.max(1, f.laps - 1), f.cur + 1, car.usedCompounds, engine.totalLaps, c);
      return { compound: c, cost: r.cost, stops: r.stops, life: round1(tyreLife(car.profile, c)) };
    })
    .sort((a, b) => a.cost - b.cost)
    .map((o, i, arr) => ({ ...o, vsBest: round1(o.cost - arr[0].cost) }));
}

export const clampLap = (v, engine) => clamp(Math.round(v), 1, engine.totalLaps);
export { gapSeconds };
