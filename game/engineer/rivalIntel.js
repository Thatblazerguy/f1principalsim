/**
 * rivalIntel.js: what the pit wall can read about every car in a live race.
 *
 * RaceObserver records one observation per completed lap per car (lap time,
 * tyre, fuel, whether the lap was neutralised or a pit lap). From that log and
 * the live engine state it builds a "read" of each car:
 *
 *   sim       position, gaps, compound, tyre age, stops, lap times, pit state
 *   model     tyre life and laps to the cliff from the shared pace model,
 *             expected lap time for the car's current tyres and fuel
 *   estimate  pit window, stops remaining, whether the driver is pushing
 *             (observed laps quicker than the model's balanced lap)
 *
 * Read-only: nothing here changes the race.
 */

import {
  expectedLapTime, tyreLife, chooseNextCompound, DRY_COMPOUNDS, FUEL_EFFECT_FULL_TANK, TRACK_EVOLUTION, pitLossOf,
} from "../paceModel.js";
import { BASIS, clamp, lastName, carCode, owesCompound, slope, mean, round2 } from "./common.js";
import { teamColor } from "../../utils/championshipModel.js";

// Window in which the live AI pits on tyre wear: threshold 0.82–1.0 of tyre life
// (LiveRaceEngine.aiLogic), with the race-intelligence AI able to go a little earlier.
export const WINDOW_OPEN = 0.74;
export const WINDOW_CLOSE = 1.02;

export class RaceObserver {
  constructor(engine) {
    this.engine = engine;
    this.laps = {}; // carId -> [{ lap, time, compound, tyreAge, stintLap, neutral, pitLap, residual, gapAhead }]
    this.seen = {}; // carId -> laps recorded
    this.neutralLeaderLaps = new Set();
    this.lastNeutral = null;
  }

  /** Call after engine ticks. Records any lap completed since the last call. */
  observe() {
    const e = this.engine;
    if (!e?.cars?.length) return;
    const leaderLap = e.cars.find((c) => !c.retired)?.lap || 1;
    if (e.neutralisation) this.neutralLeaderLaps.add(leaderLap);
    if (this.lastNeutral && !e.neutralisation) this.neutralLeaderLaps.add(leaderLap); // restart lap is not representative
    this.lastNeutral = e.neutralisation;

    e.cars.forEach((car, idx) => {
      const n = car.lapTimes.length;
      const had = this.seen[car.id] || 0;
      if (n <= had) return;
      const log = this.laps[car.id] || (this.laps[car.id] = []);
      for (let lap = had + 1; lap <= n; lap++) {
        const time = car.lapTimes[lap - 1];
        const stint = car.stints.find((s) => lap >= s.startLap && (s.endLap == null || lap <= s.endLap)) || car.stints[car.stints.length - 1];
        const stintLap = lap - stint.startLap + 1;
        const isOutLap = stint.startLap === lap && car.stints.indexOf(stint) > 0;
        const isInLap = stint.endLap === lap || (car.pitStopStatus === "Pitting" && lap === n);
        const neutral = this.neutralLeaderLaps.has(lap) || this.neutralLeaderLaps.has(lap + 1) || !!e.neutralisation;
        // Model lap for this car on this lap at balanced pace (no traffic, no noise)
        const approxAge = lap === n ? car.tyreAge : Math.max(0, stintLap - 0.5);
        const modelLap = expectedLapTime(car.profile, { compound: stint.compound, tyreAge: approxAge, lap, totalLaps: e.totalLaps });
        const ahead = idx > 0 ? e.cars[idx - 1] : null;
        const gapAhead = ahead ? (ahead.distance - car.distance) * (car.basePace || e.track.baseTime) : null;
        log.push({
          lap, time, compound: stint.compound, stintLap, tyreAge: approxAge,
          neutral, pitLap: isOutLap || isInLap, firstLap: lap === 1,
          residual: time - modelLap, gapAhead,
        });
        if (log.length > 120) log.shift();
      }
      this.seen[car.id] = n;
    });
  }

  /** Green-flag, non-pit laps for a car (newest last). */
  greenLaps(carId, { stintOnly = false, max = 10 } = {}) {
    const log = this.laps[carId] || [];
    const car = this.engine.cars.find((c) => c.id === carId);
    const stintStart = car ? car.stints[car.stints.length - 1].startLap : 0;
    return log.filter((o) => !o.neutral && !o.pitLap && !o.firstLap && o.time < 400 && (!stintOnly || o.lap >= stintStart)).slice(-max);
  }
}

/** Fuel- and track-evolution-corrected lap time (generic model constants only). */
export function correctedLap(time, lap, totalLaps) {
  const frac = clamp(lap / Math.max(1, totalLaps), 0, 1);
  // Remove the fuel load still on board and the rubber still to come
  return time - (1 - frac) * FUEL_EFFECT_FULL_TANK + frac * TRACK_EVOLUTION;
}

/** Time gap in seconds from `front` back to `back` at the live engine's reference pace. */
export function gapSeconds(engine, front, back) {
  const ref = back.basePace || back.targetLapTime || engine.track.baseTime;
  return (front.distance - back.distance) * ref;
}

/** Estimated remaining plan for any car: when it stops, onto what, how many stops left. */
export function estimatePlan(engine, car) {
  const lapsLeft = Math.max(0, engine.totalLaps - car.distance);
  const life = tyreLife(car.profile, car.tireCompound);
  const owes = owesCompound(car.usedCompounds, engine.isWet);
  const cur = Math.max(1, Math.floor(car.distance) + 1);
  const inPit = car.pitStopStatus === "InLap" || car.pitStopStatus === "Pitting";
  if (inPit) {
    const next = car.nextTire || chooseNextCompound(car.profile, lapsLeft, car.usedCompounds, { lap: cur, totalLaps: engine.totalLaps });
    return { stopsLeft: 1, stopInLaps: 0, onLap: cur, compound: next, window: null, reachesEnd: false, basis: BASIS.sim };
  }
  const reachesEnd = car.tyreAge + lapsLeft <= life * 1.08;
  if (!owes && reachesEnd) return { stopsLeft: 0, stopInLaps: null, onLap: null, compound: null, window: null, reachesEnd: true, basis: BASIS.estimate };
  const open = Math.max(0, Math.round(life * WINDOW_OPEN - car.tyreAge));
  const close = Math.max(open, Math.round(life * WINDOW_CLOSE - car.tyreAge));
  let stopIn = Math.max(0, Math.round(life * 0.88 - car.tyreAge));
  if (owes) stopIn = Math.min(stopIn, Math.max(0, Math.floor(lapsLeft) - 3));
  stopIn = Math.min(stopIn, Math.max(0, Math.floor(lapsLeft) - 2));
  const rest = Math.max(1, lapsLeft - stopIn);
  const compound = chooseNextCompound(car.profile, rest, car.usedCompounds, { lap: cur + stopIn, totalLaps: engine.totalLaps });
  const nextLife = tyreLife(car.profile, compound);
  const stopsLeft = nextLife * 1.1 >= rest ? 1 : 2; // same rule as the decision lab's stint arithmetic
  return {
    stopsLeft,
    stopInLaps: stopIn,
    onLap: cur + stopIn,
    compound,
    window: { open: cur + Math.min(open, Math.floor(lapsLeft)), close: cur + Math.min(close, Math.floor(lapsLeft)), nowOpen: open === 0 },
    reachesEnd,
    basis: BASIS.estimate,
  };
}

/**
 * Everything the pit wall can say about one car right now.
 * @param us  optional: one of our cars, for relative pace and gap
 */
export function readCar(engine, observer, car, { us = null, playerTeam = null } = {}) {
  const idx = engine.cars.indexOf(car);
  const lapsLeft = Math.max(0, engine.totalLaps - car.distance);
  const life = tyreLife(car.profile, car.tireCompound);
  const stint = car.stints[car.stints.length - 1];
  const stintLaps = Math.max(0, car.lapTimes.length - stint.startLap + 1);
  const green = observer ? observer.greenLaps(car.id, { max: 8 }) : [];
  const stintGreen = green.filter((o) => o.lap >= stint.startLap);
  const recent = green.slice(-3);
  const recentPace = mean(recent.map((o) => o.time));
  const correctedPace = mean(recent.map((o) => correctedLap(o.time, o.lap, engine.totalLaps)));
  // Pushing: the last two clean laps beat the model's balanced lap by a margin.
  // Laps in dirty air are excluded: following costs time and hides pace.
  const cleanRecent = green.filter((o) => o.gapAhead == null || o.gapAhead > 1.6).slice(-2);
  const residual = cleanRecent.length >= 2 ? mean(cleanRecent.map((o) => o.residual)) : null;
  const pushing = residual != null && residual < -0.16;
  const managing = residual != null && residual > 0.25;
  // Observed degradation: slope of fuel-corrected lap time across the stint
  // (laps in dirty air are left out: following another car hides the tyre's own fall-off)
  const degPoints = stintGreen.filter((o) => o.gapAhead == null || o.gapAhead > 1.0)
    .map((o) => ({ x: o.stintLap, y: correctedLap(o.time, o.lap, engine.totalLaps) }));
  const observedDeg = slope(degPoints, 5);
  const lapArgs = { lap: Math.max(1, car.lap), totalLaps: engine.totalLaps };
  const modelDeg = expectedLapTime(car.profile, { compound: car.tireCompound, tyreAge: car.tyreAge + 1, ...lapArgs })
    - expectedLapTime(car.profile, { compound: car.tireCompound, tyreAge: car.tyreAge, ...lapArgs });
  const plan = estimatePlan(engine, car);

  let gapToUs = null;
  let relPace = null;
  if (us && us !== car && !us.retired) {
    gapToUs = idx < engine.cars.indexOf(us) ? gapSeconds(engine, car, us) : -gapSeconds(engine, us, car);
    const ourRecent = observer ? mean(observer.greenLaps(us.id, { max: 3 }).map((o) => correctedLap(o.time, o.lap, engine.totalLaps))) : null;
    relPace = correctedPace != null && ourRecent != null ? round2(correctedPace - ourRecent) : null; // + = they're slower
  }
  const ahead = idx > 0 ? engine.cars.slice(0, idx).reverse().find((c) => !c.retired) : null;
  const gapAhead = ahead ? gapSeconds(engine, ahead, car) : null;

  return {
    id: car.id,
    name: car.driver.name,
    last: lastName(car.driver.name),
    code: carCode(car.driver.name),
    team: car.team.name,
    color: teamColor(car.team.name, playerTeam),
    isPlayer: !!car.isPlayer,
    position: idx + 1,
    retired: !!car.retired,
    finished: car.distance >= engine.totalLaps,
    pitStatus: car.pitStopStatus,
    compound: car.tireCompound,
    tyreAge: car.tyreAge,
    stintLaps,
    wearPct: car.tireWear,
    life,
    lapsToCliff: Math.max(0, life - car.tyreAge),
    stops: car.stops,
    usedCompounds: [...car.usedCompounds],
    owesCompound: owesCompound(car.usedCompounds, engine.isWet),
    lapsLeft,
    plan,
    lastLap: car.lastLapTime || null,
    recentPace,
    correctedPace,
    residual,
    pushing,
    managing,
    observedDeg,
    modelDeg,
    gapToUs,
    relPace,
    gapAhead,
    inDirtyAir: gapAhead != null && gapAhead < 1.5,
    pitLoss: pitLossOf(car.profile),
    basePace: car.basePace || null,
  };
}

/** One line per team: what both cars are doing. */
export function teamStrategies(engine, reads) {
  const byTeam = new Map();
  reads.forEach((r) => {
    if (!byTeam.has(r.team)) byTeam.set(r.team, []);
    byTeam.get(r.team).push(r);
  });
  return [...byTeam.entries()].map(([team, cars]) => {
    const running = cars.filter((c) => !c.retired);
    const plans = running.map((c) => (c.plan.stopsLeft === 0 ? "to the flag" : `${c.plan.stopsLeft}-stop${c.plan.stopsLeft > 1 ? "s" : ""} left, ~L${c.plan.onLap} for ${c.plan.compound}`));
    const split = running.length === 2 && (running[0].compound !== running[1].compound || Math.abs(running[0].stops - running[1].stops) > 0);
    return { team, color: cars[0].color, isPlayer: cars[0].isPlayer, cars, best: Math.min(...cars.map((c) => c.position)), split, plans };
  }).sort((a, b) => a.best - b.best);
}

export const DRY = DRY_COMPOUNDS;
