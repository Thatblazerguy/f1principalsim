/**
 * threats.js: detects strategic threats and opportunities for one of our cars
 * from the live race state. Every detector returns plain numbers plus the
 * signals behind them; strategyAssistant.js turns them into recommendations.
 *
 *   undercutPotential   time a car gains by pitting a lap before another
 *   undercutThreat      a car behind that could jump us by pitting first
 *   undercutChance      a car ahead we could jump by pitting first
 *   coverCall           a car behind has just pitted: respond or lose the place
 *   overcutChance       a car ahead has just pitted: can we stay out and jump it?
 *   overcutThreat       we have pitted, a rival behind is staying out
 *   neutralResponse     safety car / VSC: who is likely to stop, is it worth it
 *   paceCall            push, maintain or conserve, from the tyre budget
 *   trackPositionCall   a rival on fresher tyres will catch us: can it pass?
 */

import {
  expectedLapTime, tyreLife, tyreDegPenalty, chooseNextCompound, pitLossOf, overtakeChance, attackSkill, defendSkill,
  dirtyAirPenalty, DRIVE_MODES, SC_PIT_FACTOR, VSC_PIT_FACTOR,
} from "../paceModel.js";
import { gapSeconds, estimatePlan } from "./rivalIntel.js";
import { owesCompound, clamp, round1, round2, lastName } from "./common.js";

const lapT = (engine, car, compound, age, lap) => expectedLapTime(car.profile, { compound, tyreAge: age, lap, totalLaps: engine.totalLaps });
const curLap = (car) => Math.max(1, Math.floor(car.distance) + 1);
const inPitCycle = (car) => car.pitStopStatus === "InLap" || car.pitStopStatus === "Pitting";
const lapsLeftOf = (engine, car) => Math.max(0, engine.totalLaps - Math.floor(car.distance));

/**
 * What `attacker` gains on `defender` by boxing at the end of this lap while
 * the defender boxes a lap later (the standard undercut), and per lap if the
 * defender doesn't respond. Uses the pace model's out-lap (cold tyre) cost.
 */
export function undercutPotential(engine, attacker, defender) {
  const cur = curLap(attacker);
  const left = lapsLeftOf(engine, attacker);
  const compound = attacker.nextTire || chooseNextCompound(attacker.profile, Math.max(1, left - 1), attacker.usedCompounds, { lap: cur + 1, totalLaps: engine.totalLaps });
  const dCompound = chooseNextCompound(defender.profile, Math.max(1, left - 2), defender.usedCompounds, { lap: cur + 2, totalLaps: engine.totalLaps });
  const a1 = lapT(engine, attacker, compound, 0, cur + 1);
  const d1 = lapT(engine, defender, defender.tireCompound, defender.tyreAge + 1, cur + 1);
  const a2 = lapT(engine, attacker, compound, 1, cur + 2);
  const d2 = lapT(engine, defender, dCompound, 0, cur + 2);
  const pitDelta = pitLossOf(attacker.profile) - pitLossOf(defender.profile);
  return {
    compound,
    defenderCompound: dCompound,
    gainIfRespond: round2((d1 - a1) + (d2 - a2) - pitDelta),
    gainPerLap: round2(d1 - a1),
    freshEdge: round2(d1 - lapT(engine, attacker, compound, 2, cur + 1)), // once warmed up
  };
}

/** Gap trend from the assistant's per-pair gap log, s/lap (+ = growing). */
export function gapTrend(log) {
  if (!log || log.length < 3) return null;
  const h = log.slice(-4);
  return round2((h[h.length - 1].gap - h[0].gap) / Math.max(1, h[h.length - 1].lap - h[0].lap));
}

/**
 * A car behind (within ~4s, not yet stopped more than us) that could jump us
 * by pitting first. `intent` (0–1) is the estimated chance it is about to try,
 * from observable signals only: tyre age against its life, closing gap, laps
 * quicker than the model expects, and how well undercuts work here.
 */
export function undercutThreat(engine, us, rival, { read, trend = null, circuitUndercut = null } = {}) {
  if (!rival || rival.retired || inPitCycle(rival) || inPitCycle(us) || rival.stops > us.stops) return null;
  const gap = gapSeconds(engine, us, rival);
  if (gap <= 0 || gap > 4.5) return null;
  const left = lapsLeftOf(engine, us);
  if (left < 4) return null;
  const pot = undercutPotential(engine, rival, us);
  const life = tyreLife(rival.profile, rival.tireCompound);
  const plan = read?.plan || estimatePlan(engine, rival);
  if (plan.stopsLeft === 0 && !owesCompound(rival.usedCompounds, engine.isWet)) return null; // they can run to the end
  const wearRatio = rival.tyreAge / life;
  const fWindow = owesCompound(rival.usedCompounds, engine.isWet) && left < 14 ? 1 : clamp((wearRatio - 0.5) / 0.3, 0, 1);
  const fClose = trend != null ? clamp(-trend / 0.3, 0, 1) : 0;
  const fPush = read?.pushing ? clamp(-(read.residual ?? 0) / 0.35, 0.4, 1) : 0;
  const margin = pot.gainIfRespond - gap;
  const fGain = clamp((margin + 0.6) / 1.2, 0, 1);
  const hist = circuitUndercut ?? 0.45;
  const intent = round2(clamp((0.34 * fWindow + 0.16 * fClose + 0.2 * fPush + 0.3 * fGain) * (0.75 + 0.55 * hist), 0, 1));
  const signals = [];
  if (fWindow > 0) signals.push(plan.window?.nowOpen ? `pit window open (${Math.round(rival.tyreAge)}-lap ${rival.tireCompound}s, ~${Math.round(wearRatio * 100)}% of their life)` : `pit window opens around lap ${plan.window?.open ?? "–"}`);
  if (read?.pushing) signals.push(`pushing: last two clean laps ${Math.abs(read.residual).toFixed(2)}s quicker than their expected pace`);
  if (fClose > 0) signals.push(`closing ${Math.abs(trend).toFixed(2)}s a lap`);
  signals.push(`fresh ${pot.compound}s would gain ~${Math.max(0, pot.gainIfRespond).toFixed(1)}s over the stop cycle against a ${gap.toFixed(1)}s gap`);
  const lapsToWindow = plan.window ? Math.max(0, plan.window.open - curLap(rival)) : null;
  return {
    type: "undercut-threat", rivalId: rival.id, rival: rival.driver.name, team: rival.team.name,
    gap: round2(gap), gain: pot.gainIfRespond, margin: round2(margin), compound: pot.compound,
    feasible: margin > -0.25, intent, signals, lapsToWindow, windowOpen: !!plan.window?.nowOpen, trend,
  };
}

/** A car ahead we could jump by boxing first. */
export function undercutChance(engine, us, rival, { read = null } = {}) {
  if (!rival || rival.retired || inPitCycle(rival) || inPitCycle(us) || us.stops > rival.stops) return null;
  const gap = gapSeconds(engine, rival, us);
  if (gap <= 0 || gap > 4) return null;
  const left = lapsLeftOf(engine, us);
  if (left < 5) return null;
  const ourLife = tyreLife(us.profile, us.tireCompound);
  const ourPlan = estimatePlan(engine, us);
  if (ourPlan.stopsLeft === 0) return null;
  // Too early in our stint: the new set would have to go too far
  const nextLife = tyreLife(us.profile, chooseNextCompound(us.profile, left - 1, us.usedCompounds, { lap: curLap(us) + 1, totalLaps: engine.totalLaps }));
  const extraStop = ourPlan.stopsLeft === 1 && nextLife * 1.1 < left - 1;
  if (us.tyreAge < ourLife * 0.45 && !owesCompound(us.usedCompounds, engine.isWet)) return null;
  const pot = undercutPotential(engine, us, rival);
  const margin = round2(pot.gainIfRespond - gap);
  if (margin < 0.2) return null;
  const theirPlan = read?.plan || estimatePlan(engine, rival);
  return {
    type: "undercut-chance", rivalId: rival.id, rival: rival.driver.name, team: rival.team.name,
    gap: round2(gap), gain: pot.gainIfRespond, margin, compound: pot.compound, extraStop,
    theirWindow: theirPlan.window, ourWearPct: Math.round((us.tyreAge / ourLife) * 100),
  };
}

/** Where a car that has just pitted comes out, and whether traffic will hold it up. */
function rejoinTraffic(engine, car) {
  const idx = engine.cars.indexOf(car);
  const ahead = engine.cars.slice(0, idx).reverse().find((c) => !c.retired && c.pitStopStatus === "None");
  if (!ahead) return { blocker: null, perLap: 0 };
  const gap = gapSeconds(engine, ahead, car);
  if (gap > 2.0) return { blocker: null, perLap: 0 };
  const cur = curLap(car);
  const theirs = lapT(engine, car, car.tireCompound, car.tyreAge + 1, cur + 1);
  const blockers = lapT(engine, ahead, ahead.tireCompound, ahead.tyreAge + 1, cur + 1);
  const edge = blockers - theirs;
  if (edge <= 0) return { blocker: ahead, perLap: 0, gap };
  const p = overtakeChance({ paceAdvantage: edge, attackerRacecraft: attackSkill(car.profile), defenderRacecraft: defendSkill(ahead.profile), difficulty: engine.overtakingDifficulty ?? 0.5, drs: true, tyreAgeDelta: ahead.tyreAge - car.tyreAge });
  return { blocker: ahead, perLap: (1 - p) * (edge + dirtyAirPenalty(0.6, engine.overtakingDifficulty ?? 0.5)), gap, p };
}

/**
 * A car close behind has boxed (or is boxing): if we stay out, do we keep the
 * place? D is our race-time deficit at the end of our stop cycle if we box
 * next lap (negative = we stay ahead).
 */
export function coverCall(engine, us, rival, { preStopGap = null } = {}) {
  if (!rival || rival.retired || inPitCycle(us)) return null;
  const boxing = rival.pitStopStatus === "Pitting" || rival.pitStopStatus === "InLap" || (rival.pitStopStatus === "OutLap");
  if (!boxing || rival.stops + (rival.pitStopStatus === "OutLap" ? 0 : 1) <= us.stops) return null;
  const before = preStopGap; // seconds they were behind us when they started their stop
  if (before == null || before < 0 || before > 4.5) return null;
  if (lapsLeftOf(engine, us) < 4) return null;
  const pot = undercutPotential(engine, rival, us);
  const deficit = round2(pot.gainIfRespond - before); // > 0: they come out ahead even if we respond next lap
  return {
    type: "cover", rivalId: rival.id, rival: rival.driver.name, team: rival.team.name,
    gapBefore: round2(before), gain: pot.gainIfRespond, deficit, compound: pot.defenderCompound, lostAlready: deficit > 0.3,
  };
}

/**
 * A car that was just ahead has pitted. Staying out k laps and boxing after:
 * do we come out in front? Counts their out-lap, the traffic they rejoin in
 * and our old-tyre pace against their new set. Returns the best k.
 */
export function overcutChance(engine, us, rival, { preStopGap = null } = {}) {
  if (!rival || rival.retired || inPitCycle(us) || us.stops >= rival.stops + (rival.pitStopStatus === "Pitting" ? 1 : 0)) return null;
  if (!(rival.pitStopStatus === "Pitting" || (rival.pitStopStatus === "OutLap"))) return null;
  const before = preStopGap; // seconds they were ahead of us before stopping (+)
  if (before == null || before <= 0 || before > 6) return null;
  const left = lapsLeftOf(engine, us);
  if (left < 5) return null;
  const cur = curLap(us);
  const ourLife = tyreLife(us.profile, us.tireCompound);
  const theirCompound = rival.pitStopStatus === "Pitting" ? (rival.nextTire || chooseNextCompound(rival.profile, left, rival.usedCompounds, { lap: cur, totalLaps: engine.totalLaps })) : rival.tireCompound;
  const traffic = rejoinTraffic(engine, rival);
  const ourNext = chooseNextCompound(us.profile, Math.max(1, left - 2), us.usedCompounds, { lap: cur + 2, totalLaps: engine.totalLaps });
  // D: our race time minus theirs (positive = behind). Their stop happened: D = before − their pit loss.
  let D = before - pitLossOf(rival.profile);
  let best = null;
  const maxK = Math.min(8, left - 3, Math.max(1, Math.floor(ourLife * 1.15 - us.tyreAge)));
  const trail = [];
  for (let k = 1; k <= maxK; k++) {
    const ours = lapT(engine, us, us.tireCompound, us.tyreAge + k, cur + k - 1);
    const theirs = lapT(engine, rival, theirCompound, k - 1, cur + k - 1) + (k <= 3 ? traffic.perLap : 0);
    D += ours - theirs;
    // If we box at the end of this lap: our pit loss + out-lap on cold tyres against their warmed set
    const final = D + pitLossOf(us.profile) + (lapT(engine, us, ourNext, 0, cur + k) - lapT(engine, rival, theirCompound, k, cur + k));
    trail.push({ k, final: round2(final) });
    if (!best || final < best.final) best = { k, final: round2(final) };
  }
  if (!best) return null;
  return {
    type: "overcut", rivalId: rival.id, rival: rival.driver.name, team: rival.team.name,
    before: round2(before), best, works: best.final < -0.3, trail, traffic: traffic.blocker ? { behind: traffic.blocker.driver.name, perLap: round2(traffic.perLap) } : null,
    theirCompound, ourNext,
  };
}

/**
 * We have just pitted; a rival that was close is staying out. How much do we
 * need to gain per lap on fresh tyres to stay ahead after their stop?
 */
export function overcutThreat(engine, us, rival, { usPreStopGap = null } = {}) {
  if (!rival || rival.retired || inPitCycle(rival) || inPitCycle(us)) return null;
  const stint = us.stints[us.stints.length - 1];
  const stintLaps = us.lapTimes.length - stint.startLap + 1;
  if (us.stops === 0 || stintLaps > 3 || rival.stops >= us.stops) return null;
  if (usPreStopGap == null || Math.abs(usPreStopGap) > 4) return null;
  const left = lapsLeftOf(engine, us);
  const plan = estimatePlan(engine, rival);
  const k = clamp(plan.stopInLaps ?? 2, 1, Math.max(1, left - 2));
  const cur = curLap(us);
  // Our advantage in race time (positive = we're ahead): road gap now, plus the
  // pit loss they still have to serve, plus our new-tyre pace until they stop
  const weLeadOnRoad = engine.cars.indexOf(us) < engine.cars.indexOf(rival);
  const gapNow = weLeadOnRoad ? gapSeconds(engine, us, rival) : -gapSeconds(engine, rival, us);
  let margin = gapNow + pitLossOf(rival.profile);
  for (let i = 0; i < k + 1; i++) {
    margin += lapT(engine, rival, rival.tireCompound, rival.tyreAge + i, cur + i) - lapT(engine, us, us.tireCompound, us.tyreAge + i, cur + i);
  }
  const theirOut = lapT(engine, rival, plan.compound || "Hard", 0, cur + k + 1);
  const oursThen = lapT(engine, us, us.tireCompound, us.tyreAge + k + 1, cur + k + 1);
  margin += theirOut - oursThen;
  const pushGain = -DRIVE_MODES.Push.delta * (k + 1);
  return {
    type: "overcut-threat", rivalId: rival.id, rival: rival.driver.name, team: rival.team.name,
    margin: round2(margin), stopIn: k, compound: plan.compound, needPerLap: margin < 0 ? round2(-margin / (k + 1)) : 0,
    pushFixes: margin < 0 && margin + pushGain > 0.2, pushGain: round2(pushGain),
  };
}

/** Safety car / VSC: what a stop costs now and which nearby cars are likely to take it. */
export function neutralResponse(engine, us) {
  const n = engine.neutralisation;
  if (!n || us.retired || inPitCycle(us)) return null;
  const left = lapsLeftOf(engine, us);
  const factor = n === "SC" ? SC_PIT_FACTOR : VSC_PIT_FACTOR;
  const saving = round1(pitLossOf(us.profile) * (1 - factor));
  const idx = engine.cars.indexOf(us);
  const near = engine.cars.slice(Math.max(0, idx - 4), idx + 5).filter((c) => c !== us && !c.retired);
  const likely = near.filter((c) => c.pitStopStatus === "None" && left > 5 && c.tyreAge >= 6 && (owesCompound(c.usedCompounds, engine.isWet) || c.tyreAge > tyreLife(c.profile, c.tireCompound) * 0.5));
  const owes = owesCompound(us.usedCompounds, engine.isWet);
  const life = tyreLife(us.profile, us.tireCompound);
  const due = owes || us.tyreAge > life * 0.4;
  return {
    type: "neutral", kind: n, saving, likely: likely.map((c) => ({ id: c.id, name: c.driver.name, ahead: engine.cars.indexOf(c) < idx })),
    nearCount: near.length, due, owes, tyreAgePct: Math.round((us.tyreAge / life) * 100), lapsLeft: left,
    tooLate: left <= 5, tooEarly: us.tyreAge < 6,
  };
}

/**
 * Push / maintain / conserve from the tyre budget: effective laps of life left
 * against laps still to run on this set. Mode costs and wear come from the
 * race engine's DRIVE_MODES.
 */
export function paceCall(engine, us, { lapsToStop, threatBehind = false, targetAhead = null } = {}) {
  if (us.retired || inPitCycle(us)) return null;
  const life = tyreLife(us.profile, us.tireCompound);
  const budget = round1(life - us.tyreAge - lapsToStop); // effective laps spare at the planned stop
  const cur = curLap(us);
  if (budget < -0.6) {
    const need = -budget;
    const saved = 1 - DRIVE_MODES.Conserve.wear;
    const laps = Math.min(lapsToStop, Math.ceil(need / saved));
    const cliffCost = tyreDegPenalty(us.profile, us.tireCompound, us.tyreAge + lapsToStop) - tyreDegPenalty(us.profile, us.tireCompound, life);
    return { mode: "Conserve", laps, budget, cost: round1(laps * DRIVE_MODES.Conserve.delta), avoids: round1(Math.max(0, cliffCost)), reason: "tyres" };
  }
  const extra = DRIVE_MODES.Push.wear - 1;
  if ((threatBehind || targetAhead) && budget > 1.5) {
    const laps = Math.max(1, Math.min(5, lapsToStop, Math.floor(budget / extra)));
    return { mode: "Push", laps, budget, gain: round1(-DRIVE_MODES.Push.delta * laps), wearCost: round1(laps * extra), reason: threatBehind ? "defend" : "attack", target: targetAhead };
  }
  return { mode: "Balanced", laps: 0, budget, reason: "steady", cur };
}

/**
 * A rival behind on clearly fresher tyres (or a stop fewer to make): when does
 * it catch us, and how likely is it to get past at this circuit?
 */
export function trackPositionCall(engine, us, rival) {
  if (!rival || rival.retired || inPitCycle(us) || inPitCycle(rival)) return null;
  const gap = gapSeconds(engine, us, rival);
  if (gap <= 0.4 || gap > 15) return null;
  const left = lapsLeftOf(engine, us);
  const ourPlan = estimatePlan(engine, us);
  const theirPlan = estimatePlan(engine, rival);
  if (ourPlan.stopsLeft !== 0 || theirPlan.stopsLeft !== 0) return null; // only once both run to the flag
  if (rival.tyreAge > us.tyreAge - 5) return null;
  const cur = curLap(us);
  let g = gap;
  for (let i = 0; i < left; i++) {
    const ours = lapT(engine, us, us.tireCompound, us.tyreAge + i, cur + i);
    const theirs = lapT(engine, rival, rival.tireCompound, rival.tyreAge + i, cur + i);
    g -= ours - theirs;
    if (g < 0.6) {
      const edge = ours - theirs;
      const p = overtakeChance({ paceAdvantage: edge, attackerRacecraft: attackSkill(rival.profile), defenderRacecraft: defendSkill(us.profile) + 6, difficulty: engine.overtakingDifficulty ?? 0.5, drs: true, tyreAgeDelta: us.tyreAge - rival.tyreAge });
      const remaining = left - i;
      const pHold = round2(Math.pow(1 - p, Math.max(1, remaining)));
      return { type: "track-position", rivalId: rival.id, rival: rival.driver.name, team: rival.team.name, catchLap: cur + i, edge: round2(edge), pPassPerLap: round2(p), pHold, remaining, gap: round2(gap), ageGap: Math.round(us.tyreAge - rival.tyreAge), threshold: round2(0.3 + (engine.overtakingDifficulty ?? 0.5)) };
    }
  }
  return null;
}

export { lastName };
