import test from "node:test";
import assert from "node:assert/strict";
import { state, resetAiTeams } from "../../state.js";
import { calendar } from "../../data/calendar.js";
import { buildStrategyInputs } from "./strategyInputs.js";
import { generateStrategies, evaluateWhatIf, planIsLegal, planExecutionIssue, encodeLabel } from "./strategyGenerator.js";
import { getCircuitIntel } from "./circuitIntel.js";
import { buildPrediction, reviewStrategy, summariseCalibration } from "./strategyReview.js";
import { simulateRaceEvent } from "../raceSimulator.js";
import { planFromLabel, parseScWindow } from "../../utils/strategyModel.js";

resetAiTeams();
const teams = state.aiTeams.map((t, i) => (i === 0 ? { ...t, isPlayerTeam: true } : t));
const byName = (frag) => calendar.find((t) => `${t.name} ${t.circuit}`.toLowerCase().includes(frag));
const inputsFor = (track, isWet = false, driver = teams[3].drivers[0].name) =>
  buildStrategyInputs({ appState: state, teams, track, totalLaps: track.laps, driverName: driver, isWet, playerTeamName: teams[0].name });

const DRY_TRACKS = ["bahrain", "monaco", "monza", "silverstone"].map(byName).filter(Boolean);
const cache = new Map();
const gen = (track, isWet = false, count = 4) => {
  const k = `${track.round}|${isWet}|${count}`;
  if (!cache.has(k)) cache.set(k, generateStrategies(inputsFor(track, isWet), { count }));
  return cache.get(k);
};

test("strategy generator: same inputs give the same strategies (reproducible)", () => {
  const track = DRY_TRACKS[0];
  const a = generateStrategies(inputsFor(track));
  const b = generateStrategies(structuredClone(inputsFor(track)));
  assert.deepEqual(a.strategies.map((s) => [s.label, s.sim.meanFinish, s.risk]), b.strategies.map((s) => [s.label, s.sim.meanFinish, s.risk]));
  assert.equal(a.seed, b.seed);
});

test("strategy generator: four distinct, legal, executable strategies at each circuit", () => {
  for (const track of DRY_TRACKS) {
    const res = gen(track);
    assert.equal(res.strategies.length, 4, track.name);
    const labels = new Set(res.strategies.map((s) => s.label));
    assert.equal(labels.size, 4, `${track.name}: strategies must differ`);
    assert.deepEqual(res.strategies.map((s) => s.letter), ["A", "B", "C", "D"]);
    assert.equal(res.strategies.filter((s) => s.recommended).length >= 1, true);
    for (const s of res.strategies) {
      assert.ok(planIsLegal(s.plan, track.laps, false), `${track.name} ${s.label} breaks the tyre rules`);
      const profile = inputsFor(track).field.find((f) => f.id === res.driverName).profile;
      assert.equal(planExecutionIssue(profile, s.plan, track.laps), null, `${track.name} ${s.label} would be changed mid-race`);
      assert.ok(new Set(s.plan.compounds).size >= 2, "two dry compounds");
      for (const k of ["pace", "tyres", "pitEfficiency", "risk", "scSensitivity"]) {
        assert.ok(s.indicators[k] >= 0 && s.indicators[k] <= 100, `${k} in 0–100`);
      }
      assert.ok(s.explanations.length > 0 && s.explanations.every((e) => ["historical", "model", "simulation"].includes(e.source)));
      assert.ok(s.sim.p10 <= s.sim.meanFinish + 1e-9 && s.sim.meanFinish <= s.sim.p90 + 1e-9);
      // The label round-trips into the plan the race engines run
      assert.deepEqual(planFromLabel(s.label, profile, track.laps).pitLaps, s.plan.pitLaps);
      if (s.plan.scWindow) assert.equal(parseScWindow(s.label), s.plan.scWindow);
    }
  }
});

test("strategy generator: the count is configurable", () => {
  const res = gen(DRY_TRACKS[0], false, 6);
  assert.ok(res.strategies.length >= 5 && res.strategies.length <= 6);
  assert.equal(gen(DRY_TRACKS[0], false, 3).strategies.length, 3);
});

test("strategy generator: wet races only get wet-weather tyres", () => {
  const res = gen(DRY_TRACKS[0], true);
  assert.equal(res.conditions, "wet");
  for (const s of res.strategies) {
    assert.ok(s.plan.compounds.every((c) => c === "Intermediate" || c === "Wet"), s.label);
    assert.match(s.label, /^[IW]( -> [IW])*/);
  }
  // dry profiles for a wet plan are refused
  const dry = inputsFor(DRY_TRACKS[0], false);
  assert.throws(() => generateStrategies({ ...dry, isWet: true }));
});

test("strategy generator: circuit history changes the answer", () => {
  const monaco = getCircuitIntel(byName("monaco"));
  const bahrain = getCircuitIntel(byName("bahrain"));
  assert.ok(monaco.historical && bahrain.historical);
  assert.ok(bahrain.calibration.wearLevel > monaco.calibration.wearLevel, "Bahrain wears tyres harder than Monaco");
  const stops = (r) => r.strategies.find((s) => s.recommended).stops;
  assert.ok(stops(gen(byName("bahrain"))) >= stops(gen(byName("monaco"))));
  // A circuit with no lap data falls back to neutral calibration
  const none = getCircuitIntel({ name: "Nowhere GP", circuit: "Test Track" });
  assert.equal(none.historical, false);
  assert.equal(none.calibration.pitLossMult, 1);
});

test("what-if: an edited plan runs on the same simulated races and reports problems", () => {
  const track = DRY_TRACKS[0];
  const inputs = inputsFor(track);
  const res = gen(track);
  const ref = res.strategies[0];
  const same = evaluateWhatIf(inputs, ref.plan, { reference: ref });
  assert.equal(same.legal, true);
  assert.equal(same.sim.meanFinish, ref.sim.meanFinish, "same plan, same races, same result");
  assert.equal(same.vs.finish, 0);
  assert.equal(evaluateWhatIf(inputs, { compounds: ["Soft", "Soft"], pitLaps: [20] }).legal, false, "one dry compound is illegal");
  const longSoft = evaluateWhatIf(inputs, { compounds: ["Soft", "Hard"], pitLaps: [track.laps - 10] });
  assert.ok(longSoft.executionIssue, "a soft stint far past its life is flagged");
});

test("strategy: the chosen plan has a measurable effect on the race", () => {
  const track = DRY_TRACKS[0];
  const name = teams[0].drivers[0].name;
  const res = generateStrategies(inputsFor(track, false, name));
  const run = (s) => {
    const r = simulateRaceEvent(teams, track, track.laps, null, { [name]: s.label }, null, "points");
    const me = r.finishers.find((f) => f.driver.name === name);
    return { compounds: me.stints.map((x) => x.compound), firstStop: me.stints[1] ? me.stints[1].startLap - 1 : null };
  };
  // Each generated plan is what the race runs: its tyres, and its first stop (before any safety car can move it)
  const seen = new Set();
  for (const s of res.strategies) {
    const got = run(s);
    assert.equal(got.compounds[0], s.plan.compounds[0], `${s.label}: start tyre`);
    if (got.firstStop != null && got.firstStop <= s.plan.pitLaps[0]) seen.add(`${got.compounds[0]}:${got.firstStop}`);
  }
  assert.ok(seen.size >= 2, "different strategies produce different races");
});

test("strategy review: predicted vs actual from a simulated race", () => {
  const track = DRY_TRACKS[0];
  const name = teams[0].drivers[0].name;
  const inputs = inputsFor(track, false, name);
  const res = generateStrategies(inputs);
  const s = res.strategies.find((x) => x.recommended);
  const profile = inputs.field.find((f) => f.id === name).profile;
  const pred = buildPrediction({ driverName: name, label: s.label, plan: s.plan, profile, totalLaps: track.laps, strategy: s, source: "generated" });
  assert.equal(pred.predicted.lapTimes.length, track.laps);
  const r = simulateRaceEvent(teams, track, track.laps, null, { [name]: s.label }, null, "points");
  const rev = reviewStrategy(pred, r.finishers, { scLaps: r.replayData.scLaps, vscLaps: r.replayData.vscLaps, isWet: false });
  assert.ok(rev);
  assert.deepEqual(rev.pits.planned, s.plan.pitLaps);
  const kinds = rev.time.byKind;
  assert.ok(Math.abs(kinds.clean.delta + kinds.pit.delta + kinds.neutral.delta + kinds.start.delta - rev.time.delta) < 0.5, "time breakdown adds up");
  assert.ok(["beat", "met", "below", "dnf"].includes(rev.verdict));
  const cal = summariseCalibration([{ error: 1, inside: true, followed: true }, { error: -1, inside: false, followed: true }]);
  assert.equal(cal.races, 2);
  assert.equal(cal.bias, 0);
  assert.equal(cal.insideShare, 0.5);
});
