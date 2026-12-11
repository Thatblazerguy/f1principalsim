/**
 * raceIntel.js
 * ────────────
 * Race strategy intelligence for the quick race pit wall, read from a
 * QuickRaceSim (game/raceSimulator.js) at the lap currently on screen.
 *
 * Everything uses the race as it stands and the shared pace model: tyre life
 * and degradation (paceModel tyreLife / tyreDegPenalty), pit loss for the
 * circuit (pitLossOf, cheaper under SC/VSC), real gaps from the cars'
 * cumulative times, and the pit stops already made. Pre-rolled future events
 * (when a safety car will come, who will retire) are never read.
 */

import {
  tyreLife, tyreDegPenalty, compoundOffset, pitLossOf, chooseNextCompound, tyreWearPct,
  SC_PIT_FACTOR, VSC_PIT_FACTOR, DRY_COMPOUNDS,
} from "../paceModel.js";
import { inRange } from "../raceEvents.js";

const code = (n) => String(n || "").split(" ").slice(-1)[0].normalize("NFD").replace(/[̀-ͯ]/g, "").slice(0, 3).toUpperCase();

/** Each car's state at the end of `lap` (snapshots are recorded every lap). */
export function carsAtLap(sim, lap) {
  const snap = lap > 0 ? sim.snapshots[lap - 1] : null;
  const byId = new Map(sim.cars.map((c) => [c.driver.name, c]));
  if (!snap) {
    return [...sim.cars].sort((a, b) => a.gridPos - b.gridPos).map((c, i) => ({
      car: c, id: c.driver.name, pos: i + 1, cum: c.gridPos * 0.25, compound: c.stints[0].compound, tyreAge: 0, stops: 0, retired: false, lapsDone: 0,
    }));
  }
  return snap.cars.map((x) => ({
    car: byId.get(x.id), id: x.id, pos: x.pos, cum: x.cumulativeTime, compound: x.compound,
    tyreAge: x.tyreAge ?? 0, stops: x.stops ?? 0, retired: x.retired, lapsDone: Math.min(lap, x.distance),
  }));
}

/** Timing tower rows at `lap`. */
export function towerAt(sim, lap) {
  const rows = carsAtLap(sim, lap);
  const leader = rows.find((r) => !r.retired) || rows[0];
  const prevRows = lap > 1 ? carsAtLap(sim, lap - 1) : null;
  const prevPos = new Map((prevRows || []).map((r) => [r.id, r.pos]));
  return rows.map((r, i) => {
    const ahead = i > 0 ? rows[i - 1] : null;
    const c = r.car;
    const lapsDown = !r.retired && leader ? leader.lapsDone - r.lapsDone : 0;
    const toLeader = r.retired || i === 0 ? null : lapsDown > 0 ? { laps: lapsDown } : { sec: r.cum - leader.cum };
    const interval = r.retired || !ahead || ahead.retired ? null : (ahead.lapsDone - r.lapsDone > 0 ? { laps: ahead.lapsDone - r.lapsDone } : { sec: r.cum - ahead.cum });
    const lastLap = lap > 0 ? c.lapTimes[Math.min(lap, c.lapTimes.length) - 1] ?? null : null;
    const pitThisLap = lap > 0 && c.stints.some((st, k) => k > 0 && st.startLap === lap + 1);
    return {
      id: r.id, pos: r.pos, name: c.driver.name, teamName: c.team.name, isPlayer: c.isPlayer,
      compound: r.compound, tyreAge: r.tyreAge, wear: tyreWearPct(c.profile, r.compound, r.tyreAge),
      stops: r.stops, retired: r.retired, grid: c.gridPos + 1, gained: r.retired ? 0 : c.gridPos + 1 - r.pos,
      moved: prevPos.has(r.id) ? prevPos.get(r.id) - r.pos : 0,
      toLeader, interval, lastLap, pitThisLap,
      dnfReason: r.retired ? c.dnfReason : null,
    };
  });
}

/** Lap fraction of every car at race time τ (seconds), from their cumulative times. Pit-lane flag near a stop. */
export function positionsAtTime(sim, tau, uptoLap) {
  return sim.cars.map((c) => {
    const cums = c.cumulativeTimes;
    const n = Math.min(cums.length, uptoLap);
    const startCum = c.gridPos * 0.25;
    let k = 0;
    while (k < n && cums[k] <= tau) k++;
    if (c.retired && k >= c.lapTimes.length) return { id: c.driver.name, car: c, laps: k, frac: 0, retired: true };
    if (k >= n) return { id: c.driver.name, car: c, laps: n, frac: 0.999, finished: n >= sim.laps };
    const prev = k === 0 ? startCum - (c.lapTimes[0] ?? 90) * 0.02 : cums[k - 1];
    const lapT = cums[k] - prev;
    const frac = Math.max(0, Math.min(0.999, (tau - prev) / Math.max(1e-6, lapT)));
    // Stop at the end of lap k+1: in the pit lane for the last stretch of that lap
    const pitIn = c.stints.some((st, j) => j > 0 && st.startLap === k + 2);
    const pitOut = c.stints.some((st, j) => j > 0 && st.startLap === k + 1);
    const inPit = (pitIn && frac > 0.94) || (pitOut && frac < 0.05);
    return { id: c.driver.name, car: c, laps: k, frac, inPit };
  });
}

/** Seconds per lap gained on fresh tyres of `next` vs staying out on the current set. */
function freshTyreGain(c, compound, age, next) {
  // Snapshot tyre ages are already in wear-scaled laps (QuickRaceSim), so wearRate stays 1 here
  const now = tyreDegPenalty(c.profile, compound, age + 1) + compoundOffset(c.profile, compound);
  const fresh = tyreDegPenalty(c.profile, next, 1) + compoundOffset(c.profile, next);
  return now - fresh;
}

/**
 * Strategy picture at `lap` for the player's cars.
 * @returns {{ flag, pitLoss, cars: Array, rivalStops: Array, actions: Array }}
 */
export function raceIntel(sim, lap) {
  const rows = towerAt(sim, lap);
  const lapsLeft = sim.laps - lap;
  const sc = lap > 0 && inRange(sim.scRange, lap);
  const vsc = lap > 0 && inRange(sim.vscRange, lap);
  const flag = sc ? "SC" : vsc ? "VSC" : "GREEN";
  const ours = rows.filter((r) => r.isPlayer && !r.retired);
  const actions = [];
  const cars = ours.map((r) => {
    const c = sim.carOf(r.id);
    const life = tyreLife(c.profile, r.compound) / (c.wearRate || 1);
    const lifeLeft = life - r.tyreAge / (c.wearRate || 1);
    const greenLoss = pitLossOf(c.profile);
    const loss = greenLoss * (sc ? SC_PIT_FACTOR : vsc ? VSC_PIT_FACTOR : 1);
    const usedSet = new Set(c.usedCompounds.filter((x) => DRY_COMPOUNDS.includes(x)));
    const needsCompound = !sim.options.sprint && !sim.isWet && usedSet.size < 2 && !c.usedCompounds.some((x) => x === "Intermediate" || x === "Wet");
    const next = c.boxRequest || c.plan[c.planIdx + 1] || chooseNextCompound(c.profile, Math.max(1, lapsLeft), c.usedCompounds, { lap, totalLaps: sim.laps });
    const gain = freshTyreGain(c, r.compound, r.tyreAge, next);
    const degNow = (tyreDegPenalty(c.profile, r.compound, r.tyreAge + 1) - tyreDegPenalty(c.profile, r.compound, r.tyreAge)) * (c.wearRate || 1);
    const canReachFlag = lifeLeft >= lapsLeft;
    const windowOpen = Math.max(lap + 1, Math.round(lap + lifeLeft - 4));
    const windowClose = Math.min(sim.laps - 2, Math.round(lap + lifeLeft + 1));
    const i = rows.findIndex((x) => x.id === r.id);
    const ahead = rows.slice(0, i).reverse().find((x) => !x.retired) || null;
    const behind = rows.slice(i + 1).find((x) => !x.retired) || null;
    const gapAhead = ahead && r.interval?.sec != null ? r.interval.sec : null;
    const gapBehind = behind && behind.interval?.sec != null ? behind.interval.sec : null;

    // Undercut on the car ahead: two laps of fresh-tyre gain beat the gap
    let undercut = null;
    if (ahead && gapAhead != null && !sim.options.sprint && lapsLeft > 4 && r.tyreAge > 5) {
      const swing = gain * 2;
      undercut = { target: ahead.name, gap: gapAhead, swing, viable: swing > gapAhead + 0.3 && ahead.tyreAge >= r.tyreAge - 3 };
    }
    // Undercut threat from the car behind
    let threat = null;
    if (behind && gapBehind != null && !sim.options.sprint && lapsLeft > 4) {
      const bc = sim.carOf(behind.id);
      const theirNext = chooseNextCompound(bc.profile, lapsLeft, bc.usedCompounds, { lap, totalLaps: sim.laps });
      const theirSwing = freshTyreGain(bc, behind.compound, behind.tyreAge, theirNext) * 2;
      threat = { from: behind.name, gap: gapBehind, swing: theirSwing, live: theirSwing > gapBehind + 0.3 && behind.tyreAge >= 6 };
    }
    // Overcut: car ahead has just pitted and we are on a still-healthy set
    let overcut = null;
    if (ahead?.pitThisLap && lifeLeft > 4) overcut = { target: ahead.name };

    const stint = c.stints.length;
    const nextStop = c.pitLaps[0] ?? null;
    const pace = c.paceMode; const tyres = c.tyreMode;

    // Actions, most urgent first
    const who = code(r.name);
    if ((sc || vsc) && lapsLeft > 3 && !c.boxRequest && (needsCompound || lifeLeft < lapsLeft || r.wear > 45)) {
      actions.push({ level: 3, driver: r.name, cmd: "BOX", value: next, text: `Box ${who} under the ${flag === "SC" ? "safety car" : "VSC"}: the stop costs ${loss.toFixed(1)}s instead of ${greenLoss.toFixed(1)}s.` });
    }
    if (r.wear >= 92 && lapsLeft > 2 && !c.boxRequest) actions.push({ level: 3, driver: r.name, cmd: "BOX", value: next, text: `${who}'s ${r.compound.toLowerCase()}s are past the cliff (${Math.round(r.wear)}% worn). Box now.` });
    else if (r.wear >= 78 && lapsLeft > 3 && !canReachFlag && !c.boxRequest) actions.push({ level: 2, driver: r.name, cmd: "BOX", value: next, text: `${who} is in the pit window (${Math.round(r.wear)}% worn, ~${Math.max(0, Math.round(lifeLeft))} laps of life).` });
    if (needsCompound && lapsLeft <= Math.max(3, Math.ceil(lifeLeft)) && lapsLeft > 1 && !c.boxRequest) actions.push({ level: 3, driver: r.name, cmd: "BOX", value: next, text: `${who} still has to use a second dry compound: stop before the flag or be disqualified.` });
    if (undercut?.viable && !c.boxRequest) actions.push({ level: 2, driver: r.name, cmd: "BOX", value: next, text: `Undercut ${code(undercut.target)}: ${undercut.gap.toFixed(1)}s ahead, fresh ${next.toLowerCase()}s gain ~${undercut.swing.toFixed(1)}s over two laps.` });
    if (threat?.live) actions.push({ level: 2, driver: r.name, text: `${code(threat.from)} (${threat.gap.toFixed(1)}s behind) can undercut ${who}. Cover the stop or push to build the gap.` });
    if (overcut) actions.push({ level: 1, driver: r.name, text: `${code(overcut.target)} has pitted ahead of ${who}. Stay out and push on clear track for the overcut.` });
    if (canReachFlag && pace === "Conserve" && gapAhead != null && gapAhead < 1.2 && lapsLeft < 12) actions.push({ level: 1, driver: r.name, cmd: "PACE", value: "Push", text: `${who} is ${gapAhead.toFixed(1)}s off ${code(ahead.name)} and the tyres will last: switch to Push.` });
    if (!canReachFlag && tyres === "Attack" && lifeLeft < lapsLeft * 0.5) actions.push({ level: 1, driver: r.name, cmd: "TYRES", value: "Normal", text: `${who} is eating the tyres on Attack. Normal management saves the stint.` });

    return {
      id: r.id, name: r.name, pos: r.pos, compound: r.compound, tyreAge: r.tyreAge, wear: r.wear, stint, stops: r.stops,
      lifeLeft, canReachFlag, window: canReachFlag ? null : [windowOpen, Math.max(windowOpen, windowClose)], nextStop,
      nextCompound: next, pitLoss: loss, greenPitLoss: greenLoss, degNow, freshGain: gain, needsCompound,
      gapAhead, gapBehind, ahead: ahead?.name || null, behind: behind?.name || null, undercut, threat, overcut,
      paceMode: pace, tyreMode: tyres, boxRequest: c.boxRequest,
    };
  });

  const rivalStops = sim.events
    .filter((e) => e.type === "PIT_STOP" && e.lap <= lap && !sim.carOf(e.driver)?.isPlayer)
    .slice(-6)
    .reverse()
    .map((e) => ({ ...e, code: code(e.driver) }));

  actions.sort((a, b) => b.level - a.level);
  return { flag, lap, lapsLeft, cars, rivalStops, actions: actions.slice(0, 6) };
}
