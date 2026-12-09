import test from "node:test";
import assert from "node:assert/strict";
import { state, resetAiTeams } from "../../state.js";
import { calendar } from "../../data/calendar.js";
import { LiveRaceEngine } from "../LiveRaceEngine.js";
import { RaceEngineer } from "../RaceEngineer.js";
import { simulateRaceEvent } from "../raceSimulator.js";
import { tyreLife, pitLossOf, SC_PIT_FACTOR } from "../paceModel.js";
import { StrategyAssistant } from "./strategyAssistant.js";
import { RaceObserver, readCar, gapSeconds, estimatePlan } from "./rivalIntel.js";
import { undercutThreat, coverCall, neutralResponse, overcutThreat } from "./threats.js";
import { evaluateOptions } from "./decisionLab.js";
import { analyseRival, competitionOverview } from "./teamIntel.js";
import { analyseEngineering } from "./carAnalysis.js";
import { buildCircuitBriefing } from "./circuitBriefing.js";
import { answerQuestion, classify } from "./engineerChat.js";
import { buildRaceDebrief } from "./raceDebrief.js";
import { confidenceFrom, BASIS } from "./common.js";

resetAiTeams();
const byName = (frag) => calendar.find((t) => `${t.name} ${t.circuit}`.toLowerCase().includes(frag));
const teamsWithPlayer = (idx) => state.aiTeams.map((t, i) => (i === idx ? Object.assign(Object.create(Object.getPrototypeOf(t)), t, { isPlayerTeam: true }) : t));
const McLAREN = state.aiTeams.findIndex((t) => t.name === "McLaren");
const bahrain = byName("bahrain");
const monaco = byName("monaco");
const monza = byName("monza");

function makeRace(teamIdx, track, seed, { assistant = true } = {}) {
  const teams = teamsWithPlayer(teamIdx);
  const e = new LiveRaceEngine(teams, track, track.laps, null, {}, null, { seed });
  const eng = new RaceEngineer(e, { autoByDefault: true });
  const a = assistant ? new StrategyAssistant(e, { engineer: eng }) : null;
  const step = () => { e.tick(0.25); eng.update(); a?.update(); };
  const runTo = (lap) => { let n = 0; while (!e.raceCompleted && e.cars[0].lap < lap && n++ < 200000) step(); };
  const finish = () => { let n = 0; while (!e.raceCompleted && n++ < 400000) step(); };
  return { teams, e, eng, a, step, runTo, finish };
}

/** Put `rival` directly behind `us`, `gap` seconds back, with the given tyre ages. */
function arrange(e, us, rival, gap, { usAge, rivalAge, usCompound = "Medium", rivalCompound = "Medium" } = {}) {
  e.cars.splice(e.cars.indexOf(rival), 1);
  e.cars.splice(e.cars.indexOf(us) + 1, 0, rival);
  const ref = rival.basePace || e.track.baseTime;
  rival.distance = us.distance - gap / ref;
  rival.lap = Math.floor(rival.distance) + 1;
  us.tireCompound = usCompound; rival.tireCompound = rivalCompound;
  if (usAge != null) us.tyreAge = usAge;
  if (rivalAge != null) rival.tyreAge = rivalAge;
  us.pitStopStatus = "None"; rival.pitStopStatus = "None";
  rival.stops = us.stops;
  us.usedCompounds = ["Soft", usCompound]; rival.usedCompounds = ["Soft", rivalCompound];
}

const firstRival = (e, us) => e.cars.find((c) => !c.retired && c !== us && c.team !== us.team && c.pitStopStatus === "None");

// ─── Undercut / overcut detection ──────────────────────────────────────────

test("undercut threat: a close car behind on worn tyres is flagged, with a feasible margin", () => {
  const R = makeRace(McLAREN, bahrain, 11);
  R.runTo(14);
  const us = R.e.cars.find((c) => c.isPlayer && !c.retired);
  const rival = firstRival(R.e, us);
  const life = tyreLife(rival.profile, "Medium");
  arrange(R.e, us, rival, 0.5, { usAge: Math.round(life * 0.98), rivalAge: Math.round(life * 0.95) });
  const obs = new RaceObserver(R.e); obs.observe();
  const t = undercutThreat(R.e, us, rival, { read: readCar(R.e, obs, rival, { us }), trend: -0.25, circuitUndercut: 0.5 });
  assert.ok(t, "threat detected");
  assert.equal(t.rivalId, rival.id);
  assert.ok(t.feasible, `feasible (margin ${t.margin})`);
  assert.ok(t.gain > t.gap, `fresh-tyre gain ${t.gain} beats the ${t.gap}s gap`);
  assert.ok(t.intent >= 0.42, `intent ${t.intent} high enough to alert`);
  assert.ok(t.signals.some((s) => /pit window/.test(s)));
});

test("undercut threat: a car far behind or on fresh tyres is not a threat", () => {
  const R = makeRace(McLAREN, bahrain, 11);
  R.runTo(14);
  const us = R.e.cars.find((c) => c.isPlayer && !c.retired);
  const rival = firstRival(R.e, us);
  const life = tyreLife(rival.profile, "Medium");
  arrange(R.e, us, rival, 9, { usAge: Math.round(life * 0.8), rivalAge: Math.round(life * 0.8) });
  assert.equal(undercutThreat(R.e, us, rival, {}), null, "9s back is out of range");
  arrange(R.e, us, rival, 1.0, { usAge: 3, rivalAge: 2 });
  const t = undercutThreat(R.e, us, rival, { trend: 0 });
  assert.ok(!t || t.intent < 0.42, "fresh tyres: no alert-level intent");
});

test("cover call: a rival that boxed from just behind can jump us if we respond a lap late", () => {
  const R = makeRace(McLAREN, bahrain, 5);
  R.runTo(15);
  const us = R.e.cars.find((c) => c.isPlayer && !c.retired);
  const rival = firstRival(R.e, us);
  const life = tyreLife(us.profile, "Medium");
  arrange(R.e, us, rival, 0.9, { usAge: Math.round(life * 0.9), rivalAge: Math.round(life * 0.9) });
  rival.pitStopStatus = "InLap"; rival.nextTire = "Hard";
  const cv = coverCall(R.e, us, rival, { preStopGap: 0.9 });
  assert.ok(cv, "cover evaluated");
  assert.ok(cv.gain > 0, "their fresh tyres gain time");
  assert.ok(Number.isFinite(cv.deficit));
});

test("overcut threat margins stay physical (no lap-offset blow-ups)", () => {
  const R = makeRace(McLAREN, bahrain, 7);
  R.runTo(18);
  const us = R.e.cars.find((c) => c.isPlayer && !c.retired);
  R.e.cars.filter((r) => r !== us && !r.retired).slice(0, 8).forEach((r) => {
    const ot = overcutThreat(R.e, us, r, { usPreStopGap: 1.5 });
    if (ot) assert.ok(Math.abs(ot.margin) < 40, `margin ${ot.margin} within a pit-stop's worth`);
  });
});

// ─── Safety car ─────────────────────────────────────────────────────────────

test("safety car: stop saving, due cars and a box/stay call", () => {
  const R = makeRace(McLAREN, bahrain, 3);
  R.runTo(16);
  const us = R.e.cars.find((c) => c.isPlayer && !c.retired && c.pitStopStatus === "None");
  us.tyreAge = Math.round(tyreLife(us.profile, us.tireCompound) * 0.7);
  R.e.neutralisation = "SC";
  const nr = neutralResponse(R.e, us);
  assert.ok(nr);
  assert.equal(nr.kind, "SC");
  assert.ok(nr.due, "70% worn set is due");
  assert.ok(Math.abs(nr.saving - pitLossOf(us.profile) * (1 - SC_PIT_FACTOR)) < 0.15, "saving = pit loss × (1 − SC factor)");
  const ev = evaluateOptions(R.e, us.id);
  const now = ev.options.find((o) => o.id === "pit_now");
  assert.ok(now, "pit-now option evaluated");
  R.a.key = null; R.a.update();
  const rec = R.a.getState().cars.find((c) => c.carId === us.id)?.recs.find((r) => r.type === "neutral");
  assert.ok(rec, "safety-car recommendation raised");
  assert.ok(/box now|stay out/i.test(rec.title));
  ["situation", "threat", "action", "why", "risk"].forEach((k) => assert.ok(rec[k], `rec has ${k}`));
});

// ─── Full live race ────────────────────────────────────────────────────────

test("full live race: assistant is read-only (same result with and without it)", () => {
  const A = makeRace(McLAREN, bahrain, 42);
  A.finish();
  const B = makeRace(McLAREN, bahrain, 42, { assistant: false });
  B.finish();
  const order = (e) => e.finalClassification.results.map((r) => `${r.driver.name}:${Math.round(r.time * 1000)}`).join("|");
  assert.equal(order(A.e), order(B.e));
});

test("full live race: alerts are meaningful, never about our team-mate, and well-formed", () => {
  for (const [idx, track, seed] of [[McLAREN, bahrain, 42], [McLAREN, byName("silverstone"), 7], [0, monza, 3]]) {
    const R = makeRace(idx, track, seed);
    const seen = new Map();
    let n = 0;
    while (!R.e.raceCompleted && n++ < 400000) {
      R.step();
      R.a.getState()?.alerts?.forEach((al) => seen.set(al.id, al));
    }
    const all = [...seen.values()];
    assert.ok(all.length <= 30, `${track.name}: ${all.length} alerts in a race is not spam`);
    const ourIds = new Set(R.e.cars.filter((c) => c.isPlayer).map((c) => c.id));
    all.forEach((al) => {
      assert.ok(!al.rivalId || !ourIds.has(al.rivalId), `${al.title}: rival is not our team-mate`);
      assert.ok(al.title && al.action && al.why, "has title/action/why");
      assert.ok(al.confidence?.value >= 0.15 && al.confidence.value <= 0.9);
      assert.ok(Object.values(BASIS).includes(al.basis), `basis ${al.basis}`);
      assert.ok(!/NaN|undefined|Infinity/.test(`${al.title} ${al.threat} ${al.action} ${al.why} ${al.risk}`), `clean text: ${al.title}`);
    });
    const log = R.a.exportLog();
    assert.ok(log.length <= 24);
    const json = JSON.stringify(log);
    assert.ok(json.length < 6000, `engineer log stays small (${json.length} bytes)`);
  }
});

test("save/load: replay data with the engineer log round-trips through JSON and debriefs", () => {
  const R = makeRace(McLAREN, monaco, 9);
  R.finish();
  const replay = JSON.parse(JSON.stringify({ ...R.e.getReplayData(), engineerLog: R.a.exportLog() }));
  const results = JSON.parse(JSON.stringify(R.e.finalClassification.results.map((r) => ({ ...r, team: { name: r.team.name }, driver: { name: r.driver.name } }))));
  const d = buildRaceDebrief({ results, replay, playerTeam: "McLaren" });
  assert.ok(d);
  assert.equal(d.drivers.length, 2);
  assert.ok(d.paceTable.length >= 8);
  assert.ok(d.lessons.length >= 1);
});

// ─── Quick sim ─────────────────────────────────────────────────────────────

test("quick sim: debrief reads stops, safety-car stops and corrected pace", () => {
  const teams = teamsWithPlayer(McLAREN);
  const { finishers, replayData } = simulateRaceEvent(teams, monza, monza.laps, null, {}, null, "points", { seed: 3 });
  const d = buildRaceDebrief({ results: finishers, replay: replayData, playerTeam: "McLaren" });
  assert.equal(d.drivers.length, 2);
  d.drivers.forEach((x) => {
    assert.ok(x.sequence.length >= 2 || x.retired, "two compounds used");
    assert.ok(x.stops.every((s) => s.lap >= 1 && s.lap <= monza.laps));
  });
  for (let i = 1; i < d.paceTable.length; i++) assert.ok(d.paceTable[i].gap >= d.paceTable[i - 1].gap);
  if (replayData.scLaps?.length === 2) assert.ok(d.safetyCar, "safety car summarised");
});

// ─── Rival teams, engineering, circuit ──────────────────────────────────────

test("beat the competition: decomposition adds up and tyre life tracks driver skill", () => {
  const teams = teamsWithPlayer(McLAREN);
  const ours = teams[McLAREN];
  const merc = teams.find((t) => t.name === "Mercedes");
  const r = analyseRival({ ourTeam: ours, rivalTeam: merc, track: bahrain });
  const sum = r.terms.reduce((s, t) => s + t.value, 0);
  assert.ok(Math.abs(sum - r.raceGap) < 0.03, `terms ${sum.toFixed(3)} ≈ race gap ${r.raceGap}`);
  assert.equal(r.tyres.length, 3);
  assert.ok(r.recs.length >= 2);
  // A better tyre manager gets longer tyre life
  const better = { ...merc, drivers: merc.drivers.map((d) => ({ ...d, tyre: 99 })) };
  const worse = { ...merc, drivers: merc.drivers.map((d) => ({ ...d, tyre: 70 })) };
  const rb = analyseRival({ ourTeam: ours, rivalTeam: better, track: bahrain });
  const rw = analyseRival({ ourTeam: ours, rivalTeam: worse, track: bahrain });
  assert.ok(rb.tyres[1].theirs > rw.tyres[1].theirs);
  const ov = competitionOverview({ ourTeam: ours, teams, track: bahrain });
  assert.equal(ov.length, teams.length - 1);
});

test("engineering: phase split sums to the car gap and recommendations cover all four areas", () => {
  const teams = teamsWithPlayer(McLAREN);
  const r = analyseEngineering({ ourTeam: teams[McLAREN], rivalTeam: teams.find((t) => t.name === "Mercedes"), teams, track: bahrain, remainingTracks: calendar.slice(4) });
  assert.ok(/Mercedes/.test(r.headline));
  ["setup", "driver", "rnd", "strategy"].forEach((k) => assert.ok(Array.isArray(r.recommendations[k])));
  assert.ok(r.recommendations.setup.length && r.recommendations.driver.length && r.recommendations.rnd.length);
  r.phases.forEach((p) => assert.equal(p.basis, BASIS.estimate));
  const live = analyseEngineering({ ourTeam: teams[McLAREN], teams, track: bahrain, live: { observed: {} } });
  assert.ok(/Parc fermé/.test(live.recommendations.setup[0].text), "no fake in-race setup changes");
});

test("circuit briefing adapts: qualifying first at Monaco, straight-line speed first at Monza", () => {
  const teams = teamsWithPlayer(McLAREN);
  const mon = buildCircuitBriefing({ ourTeam: teams[McLAREN], teams, track: monaco });
  assert.equal(mon.priorities[0].key, "qualifying");
  const mza = buildCircuitBriefing({ ourTeam: teams[McLAREN], teams, track: monza });
  assert.equal(mza.priorities[0].key, "straights");
  assert.ok(mza.strategy.plans.length >= 2);
  assert.ok(mon.strategy.passNeed > mza.strategy.passNeed, "harder to pass at Monaco");
});

// ─── Chat ──────────────────────────────────────────────────────────────────

test("chat: intents route and every live suggestion gets a data-backed answer", () => {
  assert.equal(classify("Should I pit now?"), "pit_now");
  assert.equal(classify("Is McLaren preparing an undercut?"), "undercut");
  assert.equal(classify("How do I defend against Ferrari?"), "defend");
  assert.equal(classify("Where are we losing time?"), "losing");
  assert.equal(classify("How can I improve our performance at this circuit?"), "circuit");
  assert.equal(classify("Should I extend this stint?"), "extend");
  assert.equal(classify("One stop or two?"), "stops_plan");
  const R = makeRace(McLAREN, bahrain, 21);
  R.runTo(12);
  ["Should I pit now?", "Should I extend this stint?", "Is Ferrari preparing an undercut?", "How do I defend against Mercedes?",
    "Where are we losing time?", "How can I improve our performance at this circuit?", "What happens if there's a safety car?", "Where will we finish?"].forEach((q) => {
    const a = answerQuestion(q, { mode: "live", assistant: R.a, appState: state });
    assert.ok(!a.error, `${q}: ${a.error}`);
    assert.ok(a.answer && a.answer.length > 10, q);
    assert.ok(!/NaN|undefined/.test(a.answer + a.bullets.join(" ")), `${q}: ${a.answer}`);
  });
  const unknown = answerQuestion("tell me a joke", { mode: "live", assistant: R.a });
  assert.equal(unknown.intent, "unknown");
  assert.ok(unknown.bullets.length > 0, "offers the questions it can answer");
});

test("confidence rises with a decisive margin and falls for estimates", () => {
  const close = confidenceFrom({ margin: 0.1, basis: BASIS.model });
  const clear = confidenceFrom({ margin: 3, basis: BASIS.model });
  const est = confidenceFrom({ margin: 3, basis: BASIS.estimate });
  assert.ok(clear.value > close.value);
  assert.ok(est.value < clear.value);
});

test("rival plan estimates are sane for every car mid-race", () => {
  const R = makeRace(McLAREN, bahrain, 13);
  R.runTo(10);
  R.e.cars.filter((c) => !c.retired).forEach((c) => {
    const p = estimatePlan(R.e, c);
    assert.ok(p.stopsLeft >= 0 && p.stopsLeft <= 2);
    if (p.stopsLeft > 0) assert.ok(p.onLap >= 1 && p.onLap <= R.e.totalLaps);
  });
  const us = R.e.cars.find((c) => c.isPlayer);
  const other = R.e.cars.find((c) => !c.isPlayer);
  assert.ok(Number.isFinite(gapSeconds(R.e, R.e.cars[0], other === R.e.cars[0] ? us : other)));
});
