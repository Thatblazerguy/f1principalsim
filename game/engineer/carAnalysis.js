/**
 * carAnalysis.js: Race Engineering Assistant. Where the car gains and loses
 * time against a rival or the field, and what to do about it.
 *
 * How the numbers are built:
 *   model     the pace-model terms (car OVR, circuit-fit pillars, tyre wear)
 *             exactly as the simulation applies them, in seconds per lap
 *   estimate  the split of those seconds into lap phases (high/medium/low-speed
 *             corners, straights, braking, traction). The simulation computes
 *             one lap time per car, not sector or corner times, so the split
 *             uses the circuit's demand ratings and a fixed mapping of each car
 *             attribute to the phases it mostly affects.
 *   sim       live corrected lap times from the race (when given)
 */

import { DRIVE_MODES, ERS_DELTA } from "../paceModel.js";
import { computeCircuitSuitability } from "../../utils/circuitSuitability.js";
import { getCircuitRecord, extractTrackFeatures, extractCarFeatures, genericIdealSetup, SETUP_PARAMS } from "../setup/carSetup.js";
import { teamPaceAtTrack, pillarSeconds, PILLAR_INFO } from "./teamIntel.js";
import { BASIS, fact, round2, mean, lastName } from "./common.js";

export const PHASES = [
  { key: "high", label: "High-speed corners" },
  { key: "medium", label: "Medium-speed corners" },
  { key: "low", label: "Low-speed corners" },
  { key: "straights", label: "Straights & top speed" },
  { key: "braking", label: "Braking zones" },
  { key: "traction", label: "Traction out of slow corners" },
  { key: "tyres", label: "Tyre degradation" },
  { key: "cooling", label: "Reliability & cooling rating" },
];

/** Which lap phases each circuit-fit pillar mostly acts on (estimate). */
const PILLAR_PHASES = {
  Aero: { high: 0.55, medium: 0.35, braking: 0.1 },
  Mech: { low: 0.45, medium: 0.25, traction: 0.3 },
  Power: { straights: 0.75, traction: 0.25 },
  Braking: { braking: 1 },
  Tyres: { tyres: 1 },
  Cooling: { cooling: 1 },
  Wet: { medium: 0.4, low: 0.3, braking: 0.3 },
};

/** Share of the lap each phase represents at a circuit, from its demand ratings (estimate). */
export function phaseShares(track) {
  const p = getCircuitRecord(track)?.perf || {};
  const d = (k, dflt = 5) => p[k] ?? dflt;
  const raw = {
    high: d("downforceRequirement"),
    medium: (d("downforceRequirement") + d("mechanicalGripImportance")) / 2,
    low: d("mechanicalGripImportance"),
    straights: d("engineImportance"),
    braking: d("brakingIntensity") * 0.6,
    traction: ((d("mechanicalGripImportance") + d("engineImportance")) / 2) * 0.6,
  };
  const total = Object.values(raw).reduce((s, v) => s + v, 0);
  return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, v / total]));
}

/**
 * Lap-phase breakdown of the pace gap between two teams' faster cars.
 * Positive seconds = `them` is quicker in that phase.
 */
export function phaseBreakdown(us, them, track) {
  const shares = phaseShares(track);
  const out = Object.fromEntries(PHASES.map((ph) => [ph.key, { seconds: 0, parts: [] }]));
  // Whole-car performance (OVR). For the grid's cars OVR is the mean of the aero,
  // chassis and reliability ratings, so the OVR gap is attributed to those three
  // and each is mapped to the phases it affects. Anything OVR carries beyond
  // that mean (engineering upgrades) is spread by where this circuit spends its lap.
  const carTerm = us.best.profile.carDelta - them.best.profile.carDelta;
  const per = carTerm / Math.max(1e-6, Math.abs(us.specs.ovr - them.specs.ovr) || 1) * Math.sign(us.specs.ovr - them.specs.ovr || 1);
  const comp = {
    aero: ((us.specs.aero ?? us.specs.ovr) - (them.specs.aero ?? them.specs.ovr)) / 3,
    chassis: ((us.specs.chassis ?? us.specs.ovr) - (them.specs.chassis ?? them.specs.ovr)) / 3,
    reliability: ((us.specs.reliability ?? us.specs.ovr) - (them.specs.reliability ?? them.specs.ovr)) / 3,
  };
  const ovrGap = us.specs.ovr - them.specs.ovr;
  const explained = comp.aero + comp.chassis + comp.reliability;
  const secPerOvr = Math.abs(ovrGap) > 1e-6 ? carTerm / ovrGap : 0;
  const add = (k, sec, source) => { out[k].seconds += sec; out[k].parts.push({ source, seconds: sec }); };
  if (Math.abs(ovrGap) > 1e-6) {
    Object.entries(PILLAR_PHASES.Aero).forEach(([k, w]) => add(k, comp.aero * secPerOvr * w, "Aero rating"));
    Object.entries(PILLAR_PHASES.Mech).forEach(([k, w]) => add(k, comp.chassis * secPerOvr * w, "Chassis rating"));
    add("cooling", comp.reliability * secPerOvr, "Reliability rating");
    const rest = (ovrGap - explained) * secPerOvr;
    if (Math.abs(rest) >= 0.005) Object.entries(shares).forEach(([k, s]) => add(k, rest * s, "Engineering upgrades"));
  }
  void per;
  // Circuit-fit pillars: mapped to the phases each attribute affects
  Object.entries(PILLAR_PHASES).forEach(([pillar, map]) => {
    if (pillar === "Wet" && !us.best.profile.isWet) return;
    const sec = pillarSeconds(us.suit, them.suit, pillar);
    Object.entries(map).forEach(([k, w]) => {
      out[k].seconds += sec * w;
      out[k].parts.push({ source: PILLAR_INFO[pillar].label, seconds: sec * w });
    });
  });
  return PHASES.map((ph) => {
    const o = out[ph.key];
    const main = o.parts.slice().sort((a, b) => Math.abs(b.seconds) - Math.abs(a.seconds))[0];
    return { ...ph, seconds: round2(o.seconds), mainCause: main && Math.abs(main.seconds) >= 0.005 ? main.source : null, basis: BASIS.estimate };
  });
}

const poss = (n) => (/s$/i.test(n || "") ? `${n}'` : `${n}'s`);

const RATING_LABEL = { aero: "aero", chassis: "chassis", power: "power", reliability: "reliability" };

/** Model seconds per lap the circuit-fit term would gain from +3 on one car rating, over a set of circuits. */
function ratingGain(team, key, tracks) {
  const bump = (t) => {
    const specs = { ...(t.specs || {}) };
    if (key === "power") return { ...t, carPerformance: (t.carPerformance ?? 85) + 3 };
    specs[key] = (specs[key] ?? t.carPerformance ?? 85) + 3;
    return { ...t, specs };
  };
  const plus = bump(team);
  let sum = 0;
  tracks.forEach((tr) => {
    const id = getCircuitRecord(tr)?.circuitId || tr?.circuit || "";
    try { sum += (computeCircuitSuitability(team, id).timeDelta - computeCircuitSuitability(plus, id).timeDelta) * 0.4; } catch { /* skip */ }
  });
  return sum;
}

/**
 * Engineering analysis for our car at this circuit.
 * @param opts {
 *   ourTeam, rivalTeam (optional; else the closest car ahead on pace), teams,
 *   track, appState, weekendContext, isWet,
 *   live: { observed: { [teamName]: correctedLapSeconds } } (optional, in-race),
 *   remainingTracks: calendar rounds still to run (for R&D priorities),
 *   ourDriverNames: names of our race drivers (setup quality lookup)
 * }
 */
export function analyseEngineering({ ourTeam, rivalTeam = null, teams = [], track, appState = null, weekendContext = null, isWet = false, live = null, remainingTracks = null, ourDriverNames = null }) {
  const opts = { appState, weekendContext, isWet };
  const us = teamPaceAtTrack(ourTeam, track, opts);
  if (!us) return null;
  const field = (teams || []).filter((t) => t && t.name !== ourTeam.name).map((t) => teamPaceAtTrack(t, track, opts)).filter(Boolean);
  // Default comparison: the slowest team that is still quicker than us, else the fastest rival
  let rival = rivalTeam ? field.find((f) => f.name === rivalTeam.name) || teamPaceAtTrack(rivalTeam, track, opts) : null;
  if (!rival && field.length) {
    const quicker = field.filter((f) => f.bestRace < us.bestRace).sort((a, b) => b.bestRace - a.bestRace);
    rival = quicker[0] || field.slice().sort((a, b) => a.bestRace - b.bestRace)[0];
  }
  const circuit = getCircuitRecord(track);
  const phases = rival ? phaseBreakdown(us, rival, track) : [];
  // Versus the field average: every rival's breakdown averaged
  const fieldPhases = PHASES.map((ph) => ({
    ...ph,
    seconds: round2(mean(field.map((f) => phaseBreakdown(us, f, track).find((x) => x.key === ph.key)?.seconds ?? 0)) ?? 0),
    basis: BASIS.estimate,
  }));
  const losses = phases.filter((p) => p.seconds >= 0.01).sort((a, b) => b.seconds - a.seconds);
  const gains = phases.filter((p) => p.seconds <= -0.01).sort((a, b) => a.seconds - b.seconds);
  const rl = rival?.name;

  const where = (l) => (l.key === "cooling"
    ? "through the reliability rating (it counts towards overall car performance in this simulation)"
    : l.key === "tyres" ? "on tyre degradation" : `in ${l.label.toLowerCase()}${l.mainCause ? `, mainly ${l.mainCause.toLowerCase()}` : ""}`);
  const driverTerm = rival ? round2(us.best.profile.driverDelta - rival.best.profile.driverDelta) : 0;
  const carTotal = round2(phases.reduce((s, p) => s + p.seconds, 0));
  const headline = losses[0]
    ? `Losing ~${losses[0].seconds.toFixed(2)}s/lap to ${rl} ${where(losses[0])}.${Math.abs(driverTerm) >= 0.03 ? ` Driver pace ${driverTerm < 0 ? `makes back ${(-driverTerm).toFixed(2)}` : `costs a further ${driverTerm.toFixed(2)}`}s/lap.` : ""}`
    : rival ? `No phase where ${rl} are measurably quicker on the model.` : "No rival to compare.";

  // Live check: does the observed gap match the model's?
  let observed = null;
  if (live?.observed && rival) {
    const ourObs = live.observed[ourTeam.name];
    const theirObs = live.observed[rival.name];
    if (ourObs != null && theirObs != null) {
      const modelGap = round2(us.bestRace - rival.bestRace);
      const obsGap = round2(ourObs - theirObs);
      observed = {
        modelGap, obsGap, diff: round2(obsGap - modelGap), basis: BASIS.sim,
        text: `On track: ${obsGap >= 0 ? `${obsGap.toFixed(2)}s/lap slower` : `${(-obsGap).toFixed(2)}s/lap quicker`} than ${rl} (fuel-corrected, clean laps) vs ${modelGap >= 0 ? `${modelGap.toFixed(2)}s slower` : `${(-modelGap).toFixed(2)}s quicker`} on the model.${Math.abs(obsGap - modelGap) > 0.25 ? " The difference is tyres, traffic and driving modes, not the car." : ""}`,
      };
    }
  }

  // ── Recommendations by category ─────────────────────────────────────────
  const setup = [];
  const driver = [];
  const rnd = [];
  const strategy = [];
  const loseKey = new Set(losses.slice(0, 3).map((l) => l.key));

  // Immediate setup
  if (live) {
    setup.push({ text: "Parc fermé: the setup is locked for the race. The simulation applies the setup quality from practice; nothing changes it mid-race.", basis: BASIS.sim });
  } else {
    const wc = weekendContext?.drivers || {};
    const names = ourDriverNames || us.profiles.map((x) => x.driver.name);
    names.forEach((n) => {
      const sq = wc[n]?.setupQualityScore;
      if (sq == null) return;
      const loss = Math.max(0, (1 - sq) * 0.3);
      setup.push({
        text: `${lastName(n)}: setup ${Math.round(sq * 100)}% of optimum${loss >= 0.02 ? `, costing ~${loss.toFixed(2)}s/lap against a perfect setup. More practice running closes it` : ", close to the optimum"}.`,
        basis: BASIS.sim,
      });
    });
    if (circuit) {
      const ideal = genericIdealSetup(extractTrackFeatures(circuit), extractCarFeatures(ourTeam));
      const level = (v) => (v < 0.35 ? "low" : v > 0.65 ? "high" : "medium");
      const byKey = Object.fromEntries(SETUP_PARAMS.map((p, i) => [p.key, ideal[i]]));
      setup.push({
        text: `Baseline direction here: ${level(byKey.rearWing)} rear wing, ${level(byKey.rideHeight)} ride height, ${level(byKey.suspension)} suspension stiffness, brake bias ${level(byKey.brakeBias) === "high" ? "forward" : level(byKey.brakeBias) === "low" ? "rearward" : "neutral"}. Each circuit has its own quirk on top that only practice running finds.`,
        basis: BASIS.model,
      });
    }
    if (!setup.length) setup.push({ text: "No practice data yet: setup quality is set by the practice programme.", basis: BASIS.sim });
  }

  // Driver management
  if (loseKey.has("straights")) {
    driver.push({ text: `Straight-line deficit: use ERS Deploy when defending (${Math.abs(ERS_DELTA.Deploy).toFixed(2)}s/lap, drains the battery) and Overtake (${Math.abs(ERS_DELTA.Overtake).toFixed(2)}s/lap) only for a pass you can complete.`, basis: BASIS.model });
  }
  const tyrePhase = phases.find((p) => p.key === "tyres");
  if (tyrePhase && tyrePhase.seconds >= 0.01) {
    driver.push({ text: `Tyre management is weaker than ${poss(rl)}: Conserve costs ${DRIVE_MODES.Conserve.delta.toFixed(2)}s/lap but cuts wear to ×${DRIVE_MODES.Conserve.wear}; use it early in long stints rather than at the cliff.`, basis: BASIS.model });
  } else if (tyrePhase && tyrePhase.seconds <= -0.01) {
    driver.push({ text: `Our tyre management is better than ${poss(rl)}: Push (${Math.abs(DRIVE_MODES.Push.delta).toFixed(2)}s/lap quicker, wear ×${DRIVE_MODES.Push.wear}) is affordable in the laps around their stop.`, basis: BASIS.model });
  }
  if (rival && us.noise - rival.noise >= 0.04) {
    driver.push({ text: `Our drivers' lap scatter is higher (±${round2(us.noise)}s vs ±${round2(rival.noise)}s): avoid Attack mode for long spells, it adds mistakes.`, basis: BASIS.model });
  }
  if (!driver.length) driver.push({ text: "Balanced is the reference mode; push only in undercut or overcut laps where the time gained is converted into position.", basis: BASIS.model });

  // Future R&D: which rating gains most over the rest of the season
  const future = (remainingTracks && remainingTracks.length ? remainingTracks : [track]).filter(Boolean);
  const gainsByRating = ["aero", "chassis", "power", "reliability"].map((k) => ({ key: k, seconds: ratingGain(ourTeam, k, future) }))
    .sort((a, b) => b.seconds - a.seconds);
  const areaOf = { aero: "Aerodynamics (floor, front wing, diffuser)", chassis: "Chassis (suspension, mechanical grip package)", power: "Power unit (ICE, turbo, ERS)", reliability: "Reliability (cooling package)" };
  const n = future.length;
  rnd.push({ text: `Every rating point lifts overall pace (${(0.075 / 3).toFixed(3)}s/lap per aero, chassis or reliability point on the grid's OVR average). What differs between areas is circuit fit over the ${n} remaining race${n === 1 ? "" : "s"}:`, basis: BASIS.model });
  gainsByRating.slice(0, 3).forEach((g, i) => {
    rnd.push({ text: `${i + 1}. ${areaOf[g.key]}: +3 ${RATING_LABEL[g.key]} adds ~${(g.seconds / n).toFixed(3)}s/lap of circuit fit per race.`, basis: BASIS.model });
  });
  const worstVsRival = losses.find((l) => ["high", "medium", "low", "straights", "traction"].includes(l.key));
  if (worstVsRival && rival) rnd.push({ text: `Against ${rl} specifically, the biggest phase loss is ${worstVsRival.label.toLowerCase()} (${worstVsRival.seconds.toFixed(2)}s/lap), from ${String(worstVsRival.mainCause || "the car").toLowerCase()}.`, basis: BASIS.estimate });

  // Strategic compensation
  const passNeed = round2(0.3 + ((circuit?.overtakingDifficulty ?? 50) / 100));
  if (rival && rival.bestRace < us.bestRace) {
    const gap = round2(us.bestRace - rival.bestRace);
    strategy.push({ text: gap < passNeed ? `${rl} are ${gap.toFixed(2)}s/lap quicker, below the ~${passNeed.toFixed(2)}s/lap needed to pass here: start ahead and defend; their only way by is the pit stops.` : `${rl} are ${gap.toFixed(2)}s/lap quicker, enough to pass here. Use the strategy offset (different compound or stop lap) rather than racing them on track.`, basis: BASIS.model });
  }
  if (loseKey.has("straights")) strategy.push({ text: "Weak on the straights: we're vulnerable to passes and struggle to make them. Prioritise track position: qualify well and use the undercut.", basis: BASIS.estimate });
  if (tyrePhase && tyrePhase.seconds >= 0.01) strategy.push({ text: "Higher degradation than our rival: stop first (undercut) rather than trying to outlast them.", basis: BASIS.model });
  else if (tyrePhase && tyrePhase.seconds <= -0.01) strategy.push({ text: "Lower degradation than our rival: a longer first stint gives the overcut and a fresher-tyre attack late in the race.", basis: BASIS.model });

  const playerSpecs = appState?.engineering?.carSpecs || null;
  return {
    rival: rl || null,
    rivalColor: rival ? null : null,
    raceGap: rival ? round2(us.bestRace - rival.bestRace) : null,
    headline,
    carTotal,
    driverTerm,
    phases,
    fieldPhases,
    losses: losses.slice(0, 3),
    gains: gains.slice(0, 3),
    observed,
    ratings: {
      ours: { aero: round2(us.specs.aero), chassis: round2(us.specs.chassis), power: ourTeam.carPerformance ?? null, reliability: round2(us.specs.reliability), ovr: round2(us.specs.ovr) },
      theirs: rival ? { aero: round2(rival.specs.aero), chassis: round2(rival.specs.chassis), power: rival.team.carPerformance ?? null, reliability: round2(rival.specs.reliability), ovr: round2(rival.specs.ovr) } : null,
    },
    playerSpecs: playerSpecs ? {
      cornering: playerSpecs.cornering, downforce: playerSpecs.downforce, mechanicalGrip: playerSpecs.mechanicalGrip, tyreWear: playerSpecs.tyreWear,
      balance: playerSpecs.balance, topSpeed: playerSpecs.topSpeed, acceleration: playerSpecs.acceleration, dragRatio: playerSpecs.dragRatio,
    } : null,
    recommendations: { setup, driver, rnd, strategy },
    facts: rival ? [fact("Race pace gap", `${round2(us.bestRace - rival.bestRace)}s/lap`, BASIS.model)] : [],
    note: "Lap-phase splits are estimates: the simulation computes one lap time per car, so the car-attribute gaps are split by the circuit's demand ratings.",
  };
}
