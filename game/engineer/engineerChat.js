/**
 * engineerChat.js: the race engineer you can ask questions.
 *
 * Not a language model. A deterministic intent router: the question is matched
 * to one of a fixed set of intents (pit now, extend, undercut, overcut, defend,
 * beat a team, where we lose time, circuit priorities, tyres, safety car, pace
 * mode, rival strategy, projected position, gaps) and answered by the same
 * analysis modules the rest of the assistant uses, with the numbers and their
 * basis. If a question doesn't match, it says so and offers the questions it
 * can answer rather than guessing.
 *
 * Two modes:
 *   live  ctx = { mode: "live", assistant, carId? }
 *   pre   ctx = { mode: "pre", ourTeam, teams, track, appState, weekendContext, isWet, roundStrategies, remainingTracks }
 */

import { tyreLife, overtakeChance, attackSkill, defendSkill, DRIVE_MODES, ERS_DELTA, SC_PIT_FACTOR, pitLossOf, getOvertakingDifficulty } from "../paceModel.js";
import { BASIS, fact, findTeamInText, lastName, confidenceFrom, round1, round2 } from "./common.js";
import { readCar, gapSeconds, estimatePlan } from "./rivalIntel.js";
import { undercutThreat, undercutChance, gapTrend, overcutChance } from "./threats.js";
import { analyseRival } from "./teamIntel.js";
import { analyseEngineering } from "./carAnalysis.js";
import { buildCircuitBriefing } from "./circuitBriefing.js";

const INTENTS = [
  ["stops_plan", /\b(one|two|1|2)[ -]?stop|one or two|how many stops|best strategy\b/],
  ["sc", /\b(safety car|sc|vsc|virtual|yellow)\b/],
  ["undercut", /under-?cut/],
  ["overcut", /over-?cut/],
  ["defend", /\b(defend|hold (him|her|them|off)|keep .* behind|protect)\b/],
  ["pit_now", /\b(pit|box|stop)\b.*\b(now|this lap|yet|should|when|next)\b|\b(should|when) (we|i) (pit|box|stop)\b/],
  ["extend", /\b(extend|stay out|longer|how long|last until|make it|go long)\b/],
  ["losing", /\b(losing|lose|lost|slow(er)?|weak(ness)?|deficit|where .* time)\b/],
  ["beat", /\b(beat|faster than|quicker than|compare|versus|vs\.?|against|competition|strength)\b/],
  ["tyres", /\b(tyres?|tires?|deg|degradation|wear|compound)\b/],
  ["circuit", /\b(circuit|track|this race|improve|priorit|setup|set-up|here)\b/],
  ["push", /\b(push|conserve|mode|attack|save|manage)\b/],
  ["rival_strategy", /\b(strategy|plan|doing|stops?|pit window)\b/],
  ["position", /\b(finish|projected|position|points|where will)\b/],
  ["gap", /\bgaps?\b/],
];

export const SUGGESTIONS = {
  live: ["Should I pit now?", "Should I extend this stint?", "Is anyone preparing an undercut?", "How do I defend against the car behind?", "Where are we losing time?", "What happens if there's a safety car?"],
  pre: ["How do we beat Ferrari?", "Where are we losing time?", "How can we improve at this circuit?", "One stop or two?", "What are our tyre lives here?"],
};

export function classify(text) {
  const q = ` ${String(text || "").toLowerCase().replace(/[?!.,]/g, " ")} `;
  for (const [intent, re] of INTENTS) if (re.test(q)) return intent;
  return "unknown";
}

const reply = (intent, answer, extra = {}) => ({ intent, answer, bullets: [], facts: [], confidence: null, followUps: [], ...extra });

// ─── Live helpers ────────────────────────────────────────────────────────────

function liveCtx(ctx, text) {
  const a = ctx.assistant;
  const e = a.engine;
  const state = a.getState() || {};
  const ours = e.cars.filter((c) => c.isPlayer && !c.retired);
  const free = ours.filter((c) => !["InLap", "Pitting"].includes(c.pitStopStatus));
  let car = ours.find((c) => c.id === ctx.carId) || free[0] || ours[0] || null;
  // A question that names one of our drivers is about that car
  const t = String(text || "").toLowerCase();
  const named = ours.find((c) => t.includes(lastName(c.driver.name).toLowerCase()));
  if (named) car = named;
  const teams = [...new Map(e.cars.map((c) => [c.team.name, c.team])).values()];
  const hit = findTeamInText(text, teams.filter((tm) => !car || tm.name !== car.team.name));
  const carState = car ? state.cars?.find((c) => c.carId === car.id) : null;
  const read = (c) => readCar(e, a.observer, c, { us: car });
  return { a, e, state, car, carState, teams, hit, read, idx: car ? e.cars.indexOf(car) : -1 };
}

/** The named team's car nearest to ours, or the car directly behind/ahead. */
function pickRival(L, { prefer = "behind" } = {}) {
  const { e, car, hit, idx } = L;
  const running = e.cars.filter((c) => !c.retired && c !== car && c.team !== car.team);
  if (hit?.driver) return running.find((c) => c.driver.name === hit.driver.name) || null;
  if (hit?.team) {
    const theirs = running.filter((c) => c.team.name === hit.team.name);
    return theirs.sort((x, y) => Math.abs(e.cars.indexOf(x) - idx) - Math.abs(e.cars.indexOf(y) - idx))[0] || null;
  }
  const behind = e.cars.slice(idx + 1).find((c) => !c.retired && c.team !== car.team);
  const ahead = e.cars.slice(0, idx).reverse().find((c) => !c.retired && c.team !== car.team);
  return prefer === "behind" ? behind || ahead : ahead || behind;
}

const signedGap = (L, r) => (L.e.cars.indexOf(r) > L.idx ? gapSeconds(L.e, L.car, r) : -gapSeconds(L.e, r, L.car)); // + = behind us
const gapText = (g) => (g >= 0 ? `${g.toFixed(1)}s behind` : `${(-g).toFixed(1)}s ahead`);
const findRec = (L, types, rivalId = null) => (L.carState?.recs || []).find((r) => types.includes(r.type) && (!rivalId || r.rivalId === rivalId)) || null;
const recBullets = (rec) => [rec.situation && `Situation: ${rec.situation}`, rec.threat && `Threat: ${rec.threat}`, rec.action && `Action: ${rec.action}`, rec.why && `Why: ${rec.why}`, rec.risk && `Risk: ${rec.risk}`].filter(Boolean);
const optionLine = (o) => `${o.label}: P${o.position}, ${o.timeVsBest > 0.05 ? `+${o.timeVsBest.toFixed(1)}s` : "best"}${o.stops > 1 ? `, ${o.stops} stops` : ""}${o.endAge != null ? `, ends on ${Math.round(o.endAge)}-lap tyres` : ""}${o.cliff ? ", past the cliff" : ""}`;

function livePit(L, extend = false) {
  const { car, carState } = L;
  if (!car) return reply("pit_now", "No car of ours is running.");
  if (["InLap", "Pitting"].includes(car.pitStopStatus)) return reply(extend ? "extend" : "pit_now", `${lastName(car.driver.name)} is already in the pit cycle (${car.nextTire || "next set"} going on).`);
  const ev = carState?.evaluation;
  if (!ev?.options?.length) return reply("pit_now", "No pit evaluation right now (final laps, or the car is mid-stop).");
  const sorted = ev.options.slice().sort((a, b) => a.finish - b.finish);
  const best = sorted[0];
  const now = ev.options.find((o) => o.id === "pit_now");
  const ext = ev.options.find((o) => o.id === "extend_5");
  const conf = confidenceFrom({ margin: ev.margin ?? 0, noise: (car.profile.noiseSigma || 0.2) * 3 + 0.3, basis: BASIS.model, horizon: 4 });
  const sim = L.a.getSimulation(car.id);
  const simBest = sim?.available ? sim.results.slice().sort((a, b) => a.meanPos - b.meanPos)[0] : null;
  let answer;
  const plan = estimatePlan(L.e, car);
  const far = plan.stopInLaps != null && plan.stopInLaps > 6 && best.id !== "pit_now";
  if (best.id === "no_stop") {
    const second = sorted[1];
    answer = `${extend ? "Yes" : "No"}: the numbers favour running to the flag (P${best.position})${second ? `, ~${second.timeVsBest.toFixed(1)}s better than ${second.label.toLowerCase()}` : ""}.${best.cliff ? " The tyres go past the cliff on the way: manage them with Conserve, and box if the lap times fall away faster than the model." : ""}`;
  } else if (far) {
    const life = tyreLife(car.profile, car.tireCompound);
    answer = `${extend ? "Yes" : "Not yet"}: the ${Math.round(car.tyreAge)}-lap ${car.tireCompound}s have ~${Math.max(0, Math.round(life - car.tyreAge))} laps of life left. On the plan the next stop is around lap ${plan.onLap} for ${plan.compound}s${plan.window ? ` (window laps ${plan.window.open}–${plan.window.close})` : ""}. Boxing now costs ~${now ? now.timeVsBest.toFixed(1) : "–"}s against the best option.`;
  } else if (extend) {
    answer = ext
      ? ext.id === best.id
        ? `Yes, extending is the best option: ${optionLine(ext)}.`
        : `Extending 5 laps costs ~${ext.timeVsBest.toFixed(1)}s against the best option (${best.label.toLowerCase()}, P${best.position}).${ext.cliff ? " The tyres would be past the cliff." : ""}`
      : "Extending isn't an option now.";
    const life = tyreLife(car.profile, car.tireCompound);
    answer += ` Tyres: ${Math.round(car.tyreAge)} laps old of ~${Math.round(life)} (${Math.max(0, Math.round(life - car.tyreAge))} laps to the cliff).`;
  } else {
    answer = best.id === "pit_now"
      ? `Yes: box this lap for ${now.compound}s. Projected P${now.position}, rejoining around P${now.rejoin?.position ?? "–"}${now.rejoin?.behind ? ` behind ${lastName(now.rejoin.behind)}` : ""}.`
      : `Not yet. Best option: ${best.label.toLowerCase()} (P${best.position}). Boxing now costs ~${now ? now.timeVsBest.toFixed(1) : "–"}s against it.`;
  }
  const bullets = sorted.map(optionLine);
  if (simBest) bullets.push(`Race rollouts (${sim.rollouts}): ${simBest.label} averages P${simBest.meanPos.toFixed(1)} (P${simBest.p10}–P${simBest.p90}).`);
  (ev.notes || []).slice(0, 2).forEach((n) => bullets.push(n));
  return reply(extend ? "extend" : "pit_now", answer, {
    bullets, confidence: conf,
    facts: [fact("Tyre age", `${Math.round(car.tyreAge)} laps`, BASIS.sim), fact("Pit loss", `${pitLossOf(car.profile).toFixed(1)}s`, BASIS.model), fact("Laps left", ev.lapsLeft, BASIS.sim)],
    followUps: sim ? ["Is anyone preparing an undercut?", "Should I push?"] : ["Run the race rollouts", "Is anyone preparing an undercut?"],
  });
}

function liveUndercut(L, text) {
  const { e, car, a } = L;
  if (!car) return reply("undercut", "No car of ours is running.");
  const askingOurs = /\b(can|could|should) (we|i)\b/.test(String(text).toLowerCase());
  if (askingOurs && !L.hit && L.idx === 0) return reply("undercut", `${lastName(car.driver.name)} is leading: there's no car ahead to undercut. The question is whether the car behind can undercut you: ask "is anyone preparing an undercut?"`);
  const rival = pickRival(L, { prefer: askingOurs ? "ahead" : "behind" });
  if (!rival) return reply("undercut", "There's no rival near enough to talk about an undercut.");
  const g = signedGap(L, rival);
  const rl = lastName(rival.driver.name);
  const rec = findRec(L, ["undercut-threat", "cover", "undercut-chance"], rival.id);
  if (g > 0) {
    // They are behind: is THEIR undercut a threat?
    const t = undercutThreat(e, car, rival, { read: L.read(rival), trend: gapTrend(a.gapLog?.[car.id]?.[rival.id]), circuitUndercut: L.state.circuit?.undercutSuccess });
    if (!t) {
      const plan = estimatePlan(e, rival);
      return reply("undercut", `${rl} (${rival.team.name}) is ${gapText(g)} and not in a position to undercut you: ${g > 4.5 ? "the gap is bigger than a fresh-tyre stop cycle can recover" : rival.stops > car.stops ? "they've already stopped more than you" : plan.stopsLeft === 0 ? "they look set to run to the flag" : "the timing doesn't work for them yet"}.`, {
        facts: [fact("Gap", `${g.toFixed(1)}s`, BASIS.sim), fact(`${rl} tyres`, `${Math.round(rival.tyreAge)}-lap ${rival.tireCompound}s`, BASIS.sim)],
        confidence: confidenceFrom({ margin: Math.max(0.3, g - 3), basis: BASIS.estimate }),
      });
    }
    const conf = confidenceFrom({ margin: Math.abs(t.margin) + t.intent, noise: 0.8, basis: BASIS.estimate, horizon: t.lapsToWindow ?? 2 });
    return reply("undercut", `${t.intent >= 0.55 ? "Yes, likely" : t.intent >= 0.42 ? "Possibly" : "Not yet"}: ${rival.team.name} with ${rl}, ${gapText(g)}. Estimated intent ${Math.round(t.intent * 100)}%.`, {
      bullets: rec ? recBullets(rec) : t.signals.map((s) => `Signal: ${s}`),
      facts: [fact("Gap", `${t.gap.toFixed(1)}s`, BASIS.sim), fact("Their undercut gain", `${Math.max(0, t.gain).toFixed(1)}s`, BASIS.model), fact("Intent", `${Math.round(t.intent * 100)}%`, BASIS.estimate)],
      confidence: conf, followUps: ["Should I pit now?", `How do I defend against ${rl}?`],
    });
  }
  // They are ahead: can WE undercut them?
  const ch = undercutChance(e, car, rival, { read: L.read(rival) });
  if (!ch) {
    return reply("undercut", `${rl} is ${gapText(g)}. An undercut doesn't work right now: ${-g > 4 ? "the gap is too big" : car.stops > rival.stops ? "you've stopped more than them" : "fresh tyres wouldn't gain enough over the stop cycle (or it's too early in your stint)"}.`, {
      facts: [fact("Gap", `${(-g).toFixed(1)}s`, BASIS.sim)], confidence: confidenceFrom({ margin: 0.4, basis: BASIS.model }),
    });
  }
  return reply("undercut", `Yes: boxing first for ${ch.compound}s gains ~${Math.max(0, ch.gain).toFixed(1)}s over the stop cycle against a ${ch.gap.toFixed(1)}s gap to ${rl} (margin ${ch.margin.toFixed(1)}s).${ch.extraStop ? " But the new set can't reach the end: it costs an extra stop." : ""}`, {
    bullets: rec ? recBullets(rec) : [],
    facts: [fact("Gap", `${ch.gap.toFixed(1)}s`, BASIS.sim), fact("Undercut margin", `${ch.margin.toFixed(1)}s`, BASIS.model)],
    confidence: confidenceFrom({ margin: ch.margin, noise: 0.7, basis: BASIS.model }), followUps: ["Should I pit now?"],
  });
}

function liveOvercut(L) {
  const { e, car, a } = L;
  if (!car) return reply("overcut", "No car of ours is running.");
  const rec = findRec(L, ["overcut", "overcut-threat"]);
  if (rec) return reply("overcut", rec.title, { bullets: recBullets(rec), confidence: rec.confidence, facts: rec.facts || [] });
  const rival = pickRival(L, { prefer: "ahead" });
  if (rival && signedGap(L, rival) < 0) {
    const pre = a.preStopGap?.(car.id, rival.id);
    const oc = pre != null ? overcutChance(e, car, rival, { preStopGap: -pre }) : null;
    if (oc) {
      return reply("overcut", oc.works ? `Yes: staying out ${oc.best.k} more laps projects ~${(-oc.best.final).toFixed(1)}s ahead of ${lastName(rival.driver.name)} after our stop.` : `No: their fresh tyres are gaining; staying out leaves you ~${oc.best.final.toFixed(1)}s behind after the stops.`, {
        confidence: confidenceFrom({ margin: Math.abs(oc.best.final), noise: 0.8, basis: BASIS.model }),
      });
    }
  }
  const ev = L.carState?.evaluation;
  const ext = ev?.options?.find((o) => o.id === "extend_5");
  return reply("overcut", `No overcut is live right now: it only applies once the car ahead has stopped. ${ext ? `Extending 5 laps now would cost ~${ext.timeVsBest.toFixed(1)}s against the best option.` : ""} In this simulation fresh tyres carry a ~0.6s cold out-lap penalty, so the overcut works when the car ahead rejoins in traffic or their new set is slow to come in.`.trim(), {
    confidence: confidenceFrom({ margin: 0.3, basis: BASIS.model }),
  });
}

function liveDefend(L) {
  const { e, car } = L;
  if (!car) return reply("defend", "No car of ours is running.");
  const rival = pickRival(L, { prefer: "behind" });
  if (!rival) return reply("defend", "Nobody close behind you right now.");
  const g = signedGap(L, rival);
  const rl = lastName(rival.driver.name);
  if (g < 0) return reply("defend", `${rl} is ahead of you (${(-g).toFixed(1)}s). Ask "can we undercut ${rl}?" instead.`);
  const rr = L.read(rival);
  const edge = rr.relPace != null ? Math.max(0, -rr.relPace) : 0;
  const diff = e.overtakingDifficulty ?? getOvertakingDifficulty(e.track);
  const base = overtakeChance({ paceAdvantage: edge, attackerRacecraft: attackSkill(rival.profile), defenderRacecraft: defendSkill(car.profile), difficulty: diff, drs: g < 1 });
  const withDefend = overtakeChance({ paceAdvantage: edge + DRIVE_MODES.Defend.delta, attackerRacecraft: attackSkill(rival.profile), defenderRacecraft: defendSkill(car.profile) + 6, difficulty: diff, drs: g < 1 });
  const threat = findRec(L, ["undercut-threat", "cover", "track-position"], rival.id);
  const bullets = [
    `On track: ${rl} ${edge > 0 ? `is ~${edge.toFixed(2)}s/lap quicker on recent clean laps` : "isn't quicker on recent clean laps"}; a 50/50 pass here needs ~${(0.3 + diff).toFixed(2)}s/lap.`,
    `Pass chance per lap when within range: ~${Math.round(base * 100)}% now, ~${Math.round(withDefend * 100)}% in Defend mode (+6 defending, ${DRIVE_MODES.Defend.delta.toFixed(2)}s/lap slower, wear ×${DRIVE_MODES.Defend.wear}).`,
    `ERS Deploy is worth ${Math.abs(ERS_DELTA.Deploy).toFixed(2)}s/lap while the battery lasts: use it on the laps they're within a second.`,
  ];
  if (threat) bullets.push(`Strategy: ${threat.action}`);
  else bullets.push(`Strategy: their tyres are ${Math.round(rival.tyreAge)} laps old vs your ${Math.round(car.tyreAge)}; watch for them boxing first and be ready to cover.`);
  return reply("defend", `${rl} (${rival.team.name}) is ${g.toFixed(1)}s behind. ${g > 1.5 ? "Not in attack range yet: keep Balanced and protect the tyres." : "In range: switch to Defend on the laps they're within a second."}`, {
    bullets, facts: [fact("Gap", `${g.toFixed(1)}s`, BASIS.sim), fact("Their pace edge", `${edge.toFixed(2)}s/lap`, BASIS.sim)],
    confidence: confidenceFrom({ margin: Math.abs(0.3 + diff - edge), noise: 0.5, basis: BASIS.model }),
    followUps: [`Is ${rival.team.name} preparing an undercut?`, "Should I pit now?"],
  });
}

function liveTyres(L) {
  const { car, carState } = L;
  if (!car) return reply("tyres", "No car of ours is running.");
  const life = tyreLife(car.profile, car.tireCompound);
  const obs = carState?.observedDeg;
  const mod = carState?.modelDeg;
  const bullets = [];
  if (obs != null && mod != null) bullets.push(`Degradation: observed ${obs.toFixed(3)}s/lap per lap of age (fuel-corrected) vs ${mod.toFixed(3)}s on the pace model.${obs > mod + 0.05 ? " Worse than expected: the driver mode or traffic is costing tyre." : ""}`);
  const near = [L.e.cars[L.idx - 1], L.e.cars[L.idx + 1]].filter((c) => c && !c.retired);
  near.forEach((c) => bullets.push(`${lastName(c.driver.name)}: ${Math.round(c.tyreAge)}-lap ${c.tireCompound}s, ${Math.round((c.tyreAge / tyreLife(c.profile, c.tireCompound)) * 100)}% of life.`));
  return reply("tyres", `${lastName(car.driver.name)}: ${Math.round(car.tyreAge)}-lap ${car.tireCompound}s, ${Math.round(car.tireWear)}% worn, ~${Math.max(0, Math.round(life - car.tyreAge))} laps to the cliff (life ~${Math.round(life)} laps).`, {
    bullets, facts: [fact("Tyre life", `${Math.round(life)} laps`, BASIS.model), fact("Wear", `${Math.round(car.tireWear)}%`, BASIS.sim)],
    confidence: confidenceFrom({ margin: 1, basis: BASIS.model }), followUps: ["Should I extend this stint?", "Should I push?"],
  });
}

function liveSC(L) {
  const { e, car, state } = L;
  if (!car) return reply("sc", "No car of ours is running.");
  const rec = findRec(L, ["neutral"]);
  if (e.neutralisation && rec) return reply("sc", rec.title, { bullets: recBullets(rec), confidence: rec.confidence, facts: rec.facts || [] });
  const saving = pitLossOf(car.profile) * (1 - SC_PIT_FACTOR);
  const life = tyreLife(car.profile, car.tireCompound);
  const due = car.tyreAge > life * 0.4 || L.carState?.owes;
  return reply("sc", `${e.neutralisation ? `${e.neutralisation} out.` : "No safety car now."} If one comes, a stop costs ~${saving.toFixed(1)}s less than under green. ${due ? `Your tyres are ${Math.round((car.tyreAge / life) * 100)}% used${L.carState?.owes ? " and the second compound is still owed" : ""}: box if it comes.` : `Your tyres are only ${Math.round((car.tyreAge / life) * 100)}% used: a stop would buy little, stay out unless most cars around you box.`}`, {
    facts: [fact("SC stop saving", `${saving.toFixed(1)}s`, BASIS.model), fact("Historic SC rate here", state.circuit?.scRate != null ? `${Math.round(state.circuit.scRate * 100)}%` : "–", BASIS.history)],
    confidence: confidenceFrom({ margin: 0.8, basis: BASIS.model }),
  });
}

function livePush(L) {
  const rec = findRec(L, ["push", "conserve"]);
  const car = L.car;
  if (!car) return reply("push", "No car of ours is running.");
  if (rec) return reply("push", rec.title, { bullets: recBullets(rec), confidence: rec.confidence, facts: rec.facts || [] });
  return reply("push", `Balanced is right for ${lastName(car.driver.name)} now: the tyres reach the planned stop and nobody needs answering. Push is ${Math.abs(DRIVE_MODES.Push.delta).toFixed(2)}s/lap for ×${DRIVE_MODES.Push.wear} wear; Conserve costs ${DRIVE_MODES.Conserve.delta.toFixed(2)}s/lap for ×${DRIVE_MODES.Conserve.wear}.`, {
    confidence: confidenceFrom({ margin: 0.6, basis: BASIS.model }),
  });
}

function liveRivalStrategy(L) {
  const { e, hit } = L;
  const cars = hit?.team ? e.cars.filter((c) => c.team.name === hit.team.name && !c.retired) : [pickRival(L, { prefer: "ahead" }), pickRival(L, { prefer: "behind" })].filter(Boolean);
  if (!cars.length) return reply("rival_strategy", "Name a team or driver and I'll read their strategy.");
  const bullets = cars.map((c) => {
    const p = estimatePlan(e, c);
    return `${lastName(c.driver.name)} P${e.cars.indexOf(c) + 1}: ${Math.round(c.tyreAge)}-lap ${c.tireCompound}s, ${c.stops} stop${c.stops === 1 ? "" : "s"} made; ${p.stopsLeft === 0 ? "looks set to run to the flag" : `${p.stopInLaps === 0 ? "due now" : `likely stop around lap ${p.onLap}`} for ${p.compound}s${p.stopsLeft > 1 ? " (another stop after)" : ""}`}.`;
  });
  return reply("rival_strategy", `${hit?.team?.name || "Cars around you"}: estimated from tyre age against their tyre life and the AI's pit rule.`, {
    bullets, confidence: confidenceFrom({ margin: 0.5, basis: BASIS.estimate }),
  });
}

function livePosition(L) {
  const { car, a } = L;
  if (!car) return reply("position", "No car of ours is running.");
  const sim = a.simulate(car.id);
  if (!sim?.available) return reply("position", `Can't run race rollouts now${sim?.reason ? ` (${sim.reason})` : ""}.`);
  const res = sim.results.slice().sort((x, y) => x.meanPos - y.meanPos);
  return reply("position", `${lastName(car.driver.name)} is P${sim.startPos}. Best option in ${sim.rollouts} race rollouts: ${res[0].label.toLowerCase()}, averaging P${res[0].meanPos.toFixed(1)} (P${res[0].p10}–P${res[0].p90}).`, {
    bullets: res.map((r) => `${r.label}: avg P${r.meanPos.toFixed(1)}, ${Math.round(r.pGain * 100)}% gain / ${Math.round(r.pLoss * 100)}% lose a place`),
    confidence: confidenceFrom({ margin: res[1] ? (res[1].meanPos - res[0].meanPos) * 2 : 1, noise: 0.8, basis: BASIS.model, agree: true }),
    facts: [fact("Rollouts", sim.rollouts, BASIS.model)],
  });
}

function liveGap(L) {
  const { e, car, a } = L;
  if (!car) return reply("gap", "No car of ours is running.");
  const ahead = e.cars.slice(0, L.idx).reverse().find((c) => !c.retired);
  const behind = e.cars.slice(L.idx + 1).find((c) => !c.retired);
  const line = (c) => {
    if (!c) return null;
    const g = signedGap(L, c);
    const tr = gapTrend(a.gapLog?.[car.id]?.[c.id]);
    return `${lastName(c.driver.name)} ${gapText(g)}${tr != null ? `, ${tr < 0 ? "closing" : "growing"} ${Math.abs(tr).toFixed(2)}s/lap` : ""}`;
  };
  return reply("gap", `${lastName(car.driver.name)} P${L.idx + 1}.`, { bullets: [line(ahead), line(behind)].filter(Boolean), confidence: { value: 0.9, label: "High" } });
}

// ─── Team-level answers (live or pre-race) ───────────────────────────────────

function teamCtx(ctx, L) {
  if (L) {
    const e = L.e;
    const ourTeam = L.car?.team || e.cars.find((c) => c.isPlayer)?.team;
    return { ourTeam, teams: L.teams, track: e.track, appState: ctx.appState || null, weekendContext: ctx.weekendContext || null, isWet: !!e.isWet, live: true };
  }
  return { ...ctx, live: false };
}

function beat(ctx, L, text) {
  const T = teamCtx(ctx, L);
  const hit = findTeamInText(text, (T.teams || []).filter((t) => t.name !== T.ourTeam?.name));
  if (!hit?.team) return reply("beat", "Which team? For example: \"How do I beat Ferrari?\"", { followUps: (T.teams || []).filter((t) => t.name !== T.ourTeam?.name).slice(0, 3).map((t) => `How do we beat ${t.name}?`) });
  const r = analyseRival({ ourTeam: T.ourTeam, rivalTeam: hit.team, track: T.track, appState: T.appState, weekendContext: T.weekendContext, isWet: T.isWet, roundStrategies: ctx.roundStrategies || null });
  if (!r) return reply("beat", "Not enough data on that team.");
  const pace = r.raceGap > 0.02 ? `${r.team} are ~${r.raceGap.toFixed(2)}s/lap quicker on race pace` : r.raceGap < -0.02 ? `We're ~${(-r.raceGap).toFixed(2)}s/lap quicker than ${r.team} on race pace` : `${r.team} and we are level on race pace`;
  return reply("beat", `${pace}. ${r.biggest ? `Their biggest edge: ${r.biggest.label} (${r.biggest.seconds.toFixed(2)}s/lap).` : ""} ${r.ourEdges[0] ? `Ours: ${r.ourEdges[0].label} (${(-r.ourEdges[0].seconds).toFixed(2)}s/lap).` : ""}`.trim(), {
    bullets: r.recs.slice(0, 5).map((x) => `${x.area}: ${x.text}`),
    facts: r.facts,
    confidence: confidenceFrom({ margin: Math.abs(r.raceGap) * 3, noise: 0.5, basis: BASIS.model }),
    followUps: [`Where are we losing time to ${r.team}?`],
  });
}

function losing(ctx, L, text) {
  const T = teamCtx(ctx, L);
  const hit = findTeamInText(text, (T.teams || []).filter((t) => t.name !== T.ourTeam?.name));
  const observed = L ? Object.fromEntries((L.a.observedTeamPace?.() || []).map((x) => [x.team, x.pace])) : null;
  const r = analyseEngineering({ ourTeam: T.ourTeam, rivalTeam: hit?.team || null, teams: T.teams, track: T.track, appState: T.appState, weekendContext: T.weekendContext, isWet: T.isWet, live: L ? { observed } : null, remainingTracks: ctx.remainingTracks || null });
  if (!r) return reply("losing", "Not enough data to compare.");
  const bullets = r.losses.map((l) => `${l.label}: −${l.seconds.toFixed(2)}s/lap${l.mainCause ? ` (${l.mainCause.toLowerCase()})` : ""} [estimate]`);
  r.gains.slice(0, 2).forEach((g) => bullets.push(`Gaining in ${g.label.toLowerCase()}: +${(-g.seconds).toFixed(2)}s/lap [estimate]`));
  if (r.observed) bullets.push(r.observed.text);
  const fix = [...r.recommendations.driver.slice(0, 1), ...r.recommendations.strategy.slice(0, 1)];
  fix.forEach((x) => bullets.push(`Do: ${x.text}`));
  return reply("losing", r.headline, {
    bullets, confidence: confidenceFrom({ margin: (r.losses[0]?.seconds ?? 0) * 4, noise: 0.5, basis: BASIS.estimate }),
    facts: r.facts, followUps: ["How can we improve at this circuit?"],
  });
}

function circuit(ctx, L, text) {
  const T = teamCtx(ctx, L);
  const b = buildCircuitBriefing({ ourTeam: T.ourTeam, teams: T.teams, track: T.track, appState: T.appState, weekendContext: T.weekendContext, isWet: T.isWet });
  const oneTwo = classify(text) === "stops_plan" || /\bstops?\b/.test(String(text).toLowerCase());
  if (oneTwo && b.strategy.plans.length) {
    return reply("circuit", b.strategy.notes[0]?.text || `Best plan on the pace model: ${b.strategy.plans[0].label}.`, {
      bullets: b.strategy.plans.map((p) => `${p.label}${p.delta > 0 ? ` +${p.delta}s` : " (best)"}`).concat(b.strategy.notes.slice(1).map((n) => n.text)),
      facts: b.facts, confidence: confidenceFrom({ margin: b.strategy.plans[1]?.delta ?? 1, noise: 2, basis: BASIS.model }),
    });
  }
  return reply("circuit", b.summary, {
    bullets: b.priorities.slice(0, 4).map((p, i) => `${i + 1}. ${p.text}`).concat(b.strategy.notes.slice(0, 1).map((n) => n.text)),
    facts: b.facts, confidence: confidenceFrom({ margin: 1, basis: BASIS.model }), followUps: ["Where are we losing time?", "One stop or two?"],
  });
}

function preTyres(ctx) {
  const b = buildCircuitBriefing({ ourTeam: ctx.ourTeam, teams: ctx.teams, track: ctx.track, appState: ctx.appState, weekendContext: ctx.weekendContext, isWet: ctx.isWet });
  const life = b.strategy.life;
  if (!life) return reply("tyres", "No tyre data.");
  return reply("tyres", `Tyre life for our lead driver here: Soft ~${life.Soft}, Medium ~${life.Medium}, Hard ~${life.Hard} laps (pace model, balanced mode).`, {
    bullets: b.strategy.plans.slice(0, 3).map((p) => `${p.label}${p.delta > 0 ? ` +${p.delta}s` : " (best)"}`),
    facts: [fact("Race laps", b.circuit.laps, BASIS.sim)], confidence: confidenceFrom({ margin: 1, basis: BASIS.model }),
  });
}

function preSC(ctx) {
  const b = buildCircuitBriefing({ ourTeam: ctx.ourTeam, teams: ctx.teams, track: ctx.track, appState: ctx.appState, weekendContext: ctx.weekendContext, isWet: ctx.isWet });
  const saving = (b.strategy.pitLoss || 21) * (1 - SC_PIT_FACTOR);
  return reply("sc", `Safety-car chance here ~${b.strategy.scChance ?? "–"}%, VSC ~${b.strategy.vscChance ?? "–"}%. A stop under the safety car costs ~${saving.toFixed(1)}s less. If one comes in the second half of your first stint, box; in the first few laps of a stint, stay out.`, {
    facts: b.facts, confidence: confidenceFrom({ margin: 0.8, basis: BASIS.model }),
  });
}

// ─── Entry point ─────────────────────────────────────────────────────────────

/**
 * Answer a question. Returns { intent, answer, bullets[], facts[], confidence, followUps[] }.
 */
export function answerQuestion(text, ctx = {}) {
  const intent = classify(text);
  const live = ctx.mode === "live" && ctx.assistant?.engine;
  try {
    if (live) {
      const L = liveCtx(ctx, text);
      switch (intent) {
        case "pit_now": return livePit(L);
        case "extend": return livePit(L, true);
        case "undercut": return liveUndercut(L, text);
        case "overcut": return liveOvercut(L);
        case "defend": return liveDefend(L);
        case "sc": return liveSC(L);
        case "tyres": return liveTyres(L);
        case "push": return livePush(L);
        case "rival_strategy": return L.hit ? liveRivalStrategy(L) : livePit(L);
        case "position": return livePosition(L);
        case "gap": return liveGap(L);
        case "beat": return beat(ctx, L, text);
        case "losing": return losing(ctx, L, text);
        case "circuit": case "stops_plan": return circuit(ctx, L, text);
        default: break;
      }
    } else if (ctx.ourTeam) {
      switch (intent) {
        case "beat": case "defend": case "undercut": case "rival_strategy": return beat(ctx, null, text);
        case "losing": return losing(ctx, null, text);
        case "circuit": case "pit_now": case "extend": case "stops_plan": return circuit(ctx, null, text);
        case "tyres": return preTyres(ctx);
        case "sc": return preSC(ctx);
        default: break;
      }
    }
  } catch (err) {
    return reply(intent, "I couldn't work that out from the current data.", { error: String(err?.message || err) });
  }
  const list = SUGGESTIONS[live ? "live" : "pre"];
  return reply("unknown", `I answer from the simulation's data, so I stick to questions I can work out. Try one of these:`, { bullets: list, followUps: list.slice(0, 3) });
}

export { round1, round2 };
