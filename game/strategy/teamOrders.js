/**
 * teamOrders.js
 * ─────────────
 * In-race team orders for the player's two cars (quick race pit wall).
 *
 * Two layers, both changeable or cancellable at any time:
 *  - a team order between the two cars: HOLD (no fighting each other) or
 *    SWAP (the lead car lifts and lets the other through); RACE clears both
 *    layers and lets them race freely;
 *  - a personal instruction per driver: DEFEND, PUSH or MANAGE (tyres).
 *
 * Orders only nudge the existing race model (lap time, tyre ageing, mistake
 * odds and the overtaking roll); they never move a car or touch pit calls,
 * safety-car or weather logic. Under a safety car / VSC they have no effect
 * on pace and no one may overtake, so a swap waits for the green flag.
 *
 * Every order is sent through QuickRaceSim.command("ORDER", ...), so it is
 * logged with the lap it was given on and replays with the race (saves made
 * before this feature simply have no ORDER commands). Orders use their own
 * random stream, so a race without orders runs exactly as it always did.
 */

import { makeRng, inRange } from "../raceEvents.js";
import { tyreLife, attackSkill } from "../paceModel.js";

export const TEAM_ORDERS = {
  HOLD:   { scope: "team",   label: "Hold position",  short: "Hold",   note: "No fighting between the two cars. Rivals are fair game." },
  SWAP:   { scope: "team",   label: "Swap positions", short: "Swap",   note: "The lead car lifts and lets the other through. Needs a clear run and a green flag." },
  RACE:   { scope: "team",   label: "Let them race",  short: "Race",   note: "Cancel every order. Both drivers race freely." },
  DEFEND: { scope: "driver", label: "Defend",         short: "Defend", note: "Harder to pass when a rival is close behind; slower lines cost a little time." },
  PUSH:   { scope: "driver", label: "Push / attack",  short: "Push",   note: "Quicker and more aggressive in attack. More tyre wear and more mistakes." },
  MANAGE: { scope: "driver", label: "Manage tyres",   short: "Manage", note: "Slower, but the tyres last longer and fewer mistakes." },
};

/** Personal instruction effects (per lap, green flag). `attack` / `defend` shift the overtaking roll. */
export const ORDER_FX = {
  PUSH:   { pace: -0.18, wear: 1.15, mistakes: 1.35, attack: 0.07, defend: 0 },
  MANAGE: { pace: 0.22,  wear: 0.82, mistakes: 0.85, attack: -0.05, defend: 0 },
  // Only while a rival is within DEFEND_RANGE behind; otherwise there is nothing to defend
  DEFEND: { pace: 0.10,  wear: 1.05, mistakes: 1.1,  attack: 0, defend: 0.09 },
};

const NEUTRAL = Object.freeze({ pace: 0, wear: 1, mistakes: 1, attack: 0, defend: 0 });
const DEFEND_RANGE = 1.2;      // s: a rival this close behind is a threat
const SWAP_MAX_GAP = 6;        // s: further back than this, a swap costs too much
const SWAP_MAX_LIFT = 1.5;     // s/lap the lead car will give up to let the other close
const SWAP_MAX_BETWEEN = 2;   // rivals between the two cars: more than this and the swap is off
const SWAP_GREEN_LAPS = 5;     // green-flag laps the team gives a swap before calling it off
const PUSH_TYRE_LIMIT = 0.95;  // fraction of tyre life past which a driver can't push

const surname = (c) => String(c.driver.name).split(" ").slice(-1)[0];

/** Order state for a race (lives on the sim). */
export function createOrderState(seed) {
  return { team: null, rng: makeRng(`${seed}:orders`), active: false };
}

/** The player's two cars (first player team), running or not. */
export function orderPair(sim) {
  const first = sim.cars.find((c) => c.isPlayer);
  if (!first) return [];
  return sim.cars.filter((c) => c.isPlayer && c.team.name === first.team.name);
}

const teammates = (a, b) => a !== b && a.isPlayer && b.isPlayer && a.team.name === b.team.name;

function refreshActive(sim) {
  sim.orders.active = Boolean(sim.orders.team) || sim.cars.some((c) => c.instruction);
}

/** Team radio entry, shown on the pit wall and in the race feed. */
function radio(sim, car, from, text, kind = "info") {
  sim.events.push({
    type: "TEAM_ORDER", lap: sim.lap, driver: car ? car.driver.name : null, team: car ? car.team.name : orderPair(sim)[0]?.team.name,
    from, text, kind,
  });
}

/** Current order of the pair on track: [ahead, behind] (running cars only). */
function pairOrder(sim) {
  const pair = orderPair(sim).filter((c) => !c.retired);
  if (pair.length < 2) return null;
  return pair[0].cum <= pair[1].cum ? [pair[0], pair[1]] : [pair[1], pair[0]];
}

/** Neutralisation on the next lap to be run (orders take effect from then). */
const nextFlag = (sim) => (inRange(sim.scRange, sim.lap + 1) ? "SC" : inRange(sim.vscRange, sim.lap + 1) ? "VSC" : null);
const runningOrder = (sim) => sim.cars.filter((c) => !c.retired).sort((a, b) => a.cum - b.cum);

/**
 * Issue (or cancel) an order. `value` is a TEAM_ORDERS key, or CLEAR to drop
 * the driver's personal instruction. Returns false if it can't be given at
 * all (unknown order, car out). An order that can't be carried out is still a
 * radio exchange: the driver explains and nothing changes.
 */
export function issueOrder(sim, car, value) {
  const o = sim.orders;
  const pair = orderPair(sim);
  if (!car || car.retired || !pair.includes(car)) return false;

  if (value === "CLEAR") {
    if (!car.instruction) return false;
    car.instruction = null;
    radio(sim, car, "Engineer", `${surname(car)}, back to normal running.`, "issued");
    refreshActive(sim);
    return true;
  }
  const def = TEAM_ORDERS[value];
  if (!def) return false;

  if (def.scope === "driver") {
    if (car.instruction === value) return false;
    car.instruction = value;
    const life = tyreLife(car.profile, car.compound);
    const wear = car.tyreAge / life;
    const wet = sim.wetness >= 0.36;
    if (value === "PUSH") {
      radio(sim, car, "Engineer", `${surname(car)}, push now. Everything you've got.`, "issued");
      if (wear > 0.85) radio(sim, car, car.driver.name, "These tyres are nearly gone, I'll push what I can.", "info");
      else if (wet) radio(sim, car, car.driver.name, "Copy. It's slippery out here, but I'll go for it.", "info");
    } else if (value === "MANAGE") {
      radio(sim, car, "Engineer", `${surname(car)}, manage the tyres. Look after the rears.`, "issued");
    } else {
      radio(sim, car, "Engineer", `${surname(car)}, defend the position. Cover the inside.`, "issued");
      const order = runningOrder(sim);
      const behind = order[order.indexOf(car) + 1];
      if (!behind || behind.cum - car.cum > 2.5) radio(sim, car, car.driver.name, "Nobody close yet. I'll cover when they come.", "info");
    }
    refreshActive(sim);
    return true;
  }

  // ── Team orders ──
  if (value === "RACE") {
    if (!o.team && !pair.some((c) => c.instruction)) return false;
    o.team = null;
    pair.forEach((c) => { c.instruction = null; });
    radio(sim, null, "Engineer", "Team orders off. You're both free to race.", "issued");
    refreshActive(sim);
    return true;
  }
  const po = pairOrder(sim);
  if (!po) {
    radio(sim, car, "Engineer", "Only one car still running: no team order needed.", "failed");
    return true;
  }
  const [lead, rear] = po;
  if (value === "HOLD") {
    if (o.team?.kind === "HOLD") return false;
    o.team = { kind: "HOLD", since: sim.lap, ahead: lead.driver.name };
    radio(sim, null, "Engineer", `Hold position, both cars. ${surname(lead)} ahead, ${surname(rear)} behind. No fighting.`, "issued");
    if ((lead.expT ?? 0) - (rear.expT ?? 0) > 0.4) radio(sim, rear, rear.driver.name, "Copy... but I'm a lot quicker than him.", "info");
    refreshActive(sim);
    return true;
  }
  // SWAP
  if (o.team?.kind === "SWAP") return false;
  const gap = rear.cum - lead.cum;
  if (gap > SWAP_MAX_GAP) {
    radio(sim, lead, "Engineer", `${surname(lead)}, we wanted the swap, but ${surname(rear)} is ${gap.toFixed(1)}s back. Not worth it. Carry on.`, "failed");
    return true; // the radio call is logged, nothing changes
  }
  const ord = runningOrder(sim);
  const between = ord.indexOf(rear) - ord.indexOf(lead) - 1;
  if (between > SWAP_MAX_BETWEEN) {
    radio(sim, lead, "Engineer", `${between} cars between ${surname(lead)} and ${surname(rear)}. A swap isn't on from there. Carry on.`, "failed");
    return true;
  }
  o.team = { kind: "SWAP", since: sim.lap, lead: lead.driver.name, rear: rear.driver.name, greenLaps: 0 };
  radio(sim, lead, "Engineer", `${surname(lead)}, let ${surname(rear)} through. Swap positions.`, "issued");
  const flag = nextFlag(sim);
  if (flag) radio(sim, lead, "Engineer", `No overtaking under the ${flag === "SC" ? "safety car" : "VSC"}. We'll do it at the restart.`, "info");
  refreshActive(sim);
  return true;
}

/**
 * Effects of the active orders on one car for this lap, computed before the
 * lap is run. `order` is the running order (by race time), `i` the car's
 * index in it. Returns the neutral set for cars without orders.
 */
export function lapEffects(sim, c, order, i, { sc, vsc, wet, life }) {
  // order[i + 1] has not planned its lap yet: only its race time is read here
  if (!sim.orders.active || !c.isPlayer || sc || vsc) return NEUTRAL;
  const fx = { ...NEUTRAL };
  const ins = c.instruction;
  if (ins === "PUSH") {
    const worn = c.tyreAge / life;
    const grip = worn > 0.9 ? 0.35 : 1;           // no grip left to push with
    Object.assign(fx, ORDER_FX.PUSH);
    fx.pace *= grip * (wet ? 0.7 : 1);
    if (wet) fx.mistakes *= 1.25;
  } else if (ins === "MANAGE") {
    Object.assign(fx, ORDER_FX.MANAGE);
  } else if (ins === "DEFEND") {
    const behind = order[i + 1];
    const threat = behind && !behind.retired && !(teammates(c, behind) && sim.orders.team) && behind.cum - c.cum < DEFEND_RANGE;
    if (threat) {
      Object.assign(fx, ORDER_FX.DEFEND);
      fx.defend += (c.profile.defending ?? c.profile.racecraft ?? 85) > 88 ? 0.02 : 0; // good defenders make more of it
    }
  }
  return fx;
}

/**
 * Swap: once every car's lap is planned (pit calls included), the lead car
 * lifts so its teammate can close and pass. Only with the teammate directly
 * behind, neither car stopping, and no rival right on the teammate's tail
 * (lifting then would hand a place to the rival as well).
 */
export function applySwapLift(sim, order, { sc, vsc }) {
  const t = sim.orders.team;
  if (t?.kind !== "SWAP" || sc || vsc) return;
  const i = order.findIndex((c) => c.driver.name === t.lead);
  const lead = order[i];
  const rear = order[i + 1];
  if (!lead || !rear || rear.driver.name !== t.rear || lead.pitting || rear.pitting) return;
  const gap = rear.startCum - lead.startCum;
  const chaser = order[i + 2];
  if (chaser && gap > 1.0 && chaser.startCum - rear.startCum < 0.6) return;
  // Enough to let the car behind arrive alongside (gap plus a margin for dirty air),
  // capped: from further back it closes over several laps
  const lift = Math.min(SWAP_MAX_LIFT, Math.max(0.3, gap + 0.5));
  lead.t += lift;
  lead.newCum += lift;
  lead.expT += lift;
}

/**
 * How the orders change an overtaking attempt by `att` on `def`, given the
 * model's odds `p`. Returns null when no order applies, { hold: true } when
 * the attacker must stay behind, or { p, swap } with adjusted odds.
 */
export function passAdjust(sim, att, def, p) {
  if (!sim.orders.active) return null;
  const t = sim.orders.team;
  if (teammates(att, def) && t) {
    if (t.kind === "HOLD") return { hold: true };
    if (t.kind === "SWAP" && att.driver.name === t.rear && def.driver.name === t.lead) {
      // The lead car yields, but it is still a pass on track: mid-corner timing,
      // dirty air and a cautious attacker can make it take another lap
      const skill = (attackSkill(att.profile) - 80) * 0.004;
      return { p: Math.min(0.95, Math.max(0.35, p + 0.45 + skill)), swap: true };
    }
    return { hold: true }; // the lead car doesn't take the place back during a swap
  }
  const a = att.orderFx?.attack || 0;
  const d = def.orderFx?.defend || 0;
  if (!a && !d) return null;
  return { p: Math.min(0.95, Math.max(0.02, p + a - d)) };
}

/** After an on-track pass involving our cars: radio colour for the result. */
export function onPass(sim, att, def, swap) {
  if (!sim.orders.active) return;
  if (swap) return; // reported when the lap is reviewed
  if (def.isPlayer && def.instruction === "DEFEND" && !teammates(att, def)) {
    radio(sim, def, def.driver.name, `Couldn't hold ${surname(att)} off, he had too much pace.`, "failed");
  } else if (att.isPlayer && att.instruction === "PUSH" && !teammates(att, def)) {
    radio(sim, att, att.driver.name, `Got ${surname(def)}! Keep pushing?`, "done");
  }
}

/**
 * Review the orders once a lap has been run: completed swaps, swaps that
 * can't happen, retirements, and pushing on tyres that are finished.
 */
export function reviewLap(sim, { sc, vsc, lifeOf }) {
  const o = sim.orders;
  if (!o.active) return;
  const pair = orderPair(sim);

  pair.forEach((c) => {
    if (c.retired && c.instruction) c.instruction = null;
    if (!c.retired && c.instruction === "PUSH" && c.tyreAge / lifeOf(c, c.compound) > PUSH_TYRE_LIMIT) {
      c.instruction = null;
      radio(sim, c, c.driver.name, "Tyres are finished, I can't push any more. Back to normal running.", "failed");
    }
  });

  const t = o.team;
  if (t) {
    const po = pairOrder(sim);
    if (!po) {
      o.team = null;
      radio(sim, null, "Engineer", "We've lost a car. Team orders cancelled.", "failed");
    } else if (t.kind === "SWAP") {
      const [ahead] = po;
      const rear = sim.carOf(t.rear);
      const lead = sim.carOf(t.lead);
      if (ahead.driver.name === t.rear) {
        o.team = { kind: "HOLD", since: sim.lap, ahead: t.rear };
        radio(sim, rear, "Engineer", `Swap complete: ${surname(rear)} ahead of ${surname(lead)}. Hold positions now.`, "done");
      } else if (!sc && !vsc) {
        t.greenLaps += 1;
        if (t.greenLaps >= SWAP_GREEN_LAPS) {
          o.team = null;
          radio(sim, lead, "Engineer", `We couldn't make the swap work. ${surname(rear)} couldn't get close enough. Race on.`, "failed");
        } else if (t.greenLaps === 2 && !t.warned) {
          const order = runningOrder(sim);
          const between = order.indexOf(rear) - order.indexOf(lead) - 1;
          if (between > 0) {
            t.warned = true;
            radio(sim, rear, "Engineer", `${between} car${between > 1 ? "s" : ""} between you and ${surname(lead)}. Close up and the swap's on.`, "info");
          }
        }
      }
    } else if (t.kind === "HOLD") {
      const [ahead, behind] = po;
      if (ahead.driver.name !== t.ahead) {
        t.ahead = ahead.driver.name;
        radio(sim, behind, "Engineer", `Order changed between you (${surname(ahead)} now ahead). Hold this order.`, "info");
      }
    }
  }
  refreshActive(sim);
}

/** What a car is doing under orders right now (for the pit wall). */
export function activeOrdersFor(sim, car) {
  const t = sim.orders?.team;
  let team = null;
  if (t?.kind === "HOLD") team = "HOLD";
  else if (t?.kind === "SWAP") team = car.driver.name === t.lead ? "SWAP_YIELD" : car.driver.name === t.rear ? "SWAP_PASS" : null;
  return { team, instruction: car.instruction || null };
}
