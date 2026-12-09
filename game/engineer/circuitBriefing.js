/**
 * circuitBriefing.js: the engineering briefing before every Grand Prix.
 *
 * What the circuit demands (from the circuit library ratings the simulation
 * uses), how our car fits it compared with the field (circuit-fit pillars and
 * car ratings), a priority list that adapts to our strengths and weaknesses,
 * the strategy picture (tyre life, pit loss, safety-car odds, undercut history)
 * and the baseline setup direction.
 *
 * Corner-speed categories (high / medium / low) are derived from the circuit's
 * downforce and mechanical-grip ratings: the library does not list individual
 * corners by speed, so those three are estimates.
 */

import { stintTime, tyreLife, DRY_COMPOUNDS, getOvertakingDifficulty, pitLossOf, overtakeChance } from "../paceModel.js";
import { getCircuitIntel, evidenceLabel } from "../strategy/circuitIntel.js";
import { rankTeamsBySuitability } from "../../utils/circuitSuitability.js";
import { getCircuitRecord, extractTrackFeatures, extractCarFeatures, genericIdealSetup, SETUP_PARAMS } from "../setup/carSetup.js";
import { neutralisationOdds, getRaceRules } from "../raceEvents.js";
import { teamPaceAtTrack, teamHistory } from "./teamIntel.js";
import { BASIS, fact, mean, round1, round2 } from "./common.js";

const avg = (team, key, dflt) => {
  const ds = (team?.drivers || []).filter((d) => d && !d.isReserve).slice(0, 2);
  return ds.length ? mean(ds.map((d) => d[key] ?? dflt)) : dflt;
};

/** The car/driver quantity behind each circuit demand, for any team. */
function ratingOf(team, specs, area) {
  switch (area) {
    case "high": return specs.aero;
    case "medium": return (specs.aero + specs.chassis) / 2;
    case "low": return specs.chassis;
    case "straights": return team.carPerformance ?? specs.ovr;
    case "traction": return (specs.chassis + (team.carPerformance ?? specs.ovr)) / 2;
    case "braking": return avg(team, "racecraft", 80);
    case "tyres": return avg(team, "tyre", 80) * 0.6 + specs.chassis * 0.4;
    case "cooling": return specs.reliability;
    default: return specs.ovr;
  }
}

const AREA_SOURCE = {
  high: "aero rating", medium: "aero + chassis", low: "chassis rating", straights: "power / car rating",
  traction: "chassis + power", braking: "drivers' racecraft", tyres: "drivers' tyre skill + chassis", cooling: "reliability rating",
};

/** Circuit demands on a 1–10 scale. */
export function circuitDemands(track) {
  const c = getCircuitRecord(track) || {};
  const p = c.perf || {};
  const g = (k, d = 5) => p[k] ?? d;
  const straightBoost = c.longestStraightM ? Math.max(-1, Math.min(1.5, (c.longestStraightM - 900) / 500)) : 0;
  const clamp10 = (v) => Math.max(1, Math.min(10, Math.round(v * 10) / 10));
  return [
    { key: "high", label: "High-speed corners", value: clamp10(g("downforceRequirement")), basis: BASIS.estimate },
    { key: "medium", label: "Medium-speed corners", value: clamp10((g("downforceRequirement") + g("mechanicalGripImportance")) / 2), basis: BASIS.estimate },
    { key: "low", label: "Low-speed corners", value: clamp10(g("mechanicalGripImportance")), basis: BASIS.estimate },
    { key: "straights", label: "Straight-line speed", value: clamp10(g("engineImportance") + straightBoost), basis: BASIS.model },
    { key: "braking", label: "Braking", value: clamp10(g("brakingIntensity")), basis: BASIS.model },
    { key: "traction", label: "Traction", value: clamp10((g("mechanicalGripImportance") + g("engineImportance")) / 2), basis: BASIS.estimate },
    { key: "tyres", label: "Tyre degradation", value: clamp10(g("tyreDegradation")), basis: BASIS.model },
    { key: "cooling", label: "Cooling", value: clamp10(g("coolingRequirement")), basis: BASIS.model },
    { key: "overtaking", label: "Overtaking difficulty", value: clamp10((c.overtakingDifficulty ?? 50) / 10), basis: BASIS.model },
  ];
}

/** Best one- and two-stop plans for one driver profile (pace model, no traffic or safety cars). */
export function planOptions(profile, laps) {
  const pit = pitLossOf(profile);
  const run = (compound, startLap, n) => stintTime(profile, compound, 0, n, { startLap, totalLaps: laps });
  const plans = [];
  const dry = DRY_COMPOUNDS;
  // One stop
  dry.forEach((a) => dry.forEach((b) => {
    if (a === b) return;
    let best = null;
    for (let l = 6; l <= laps - 5; l++) {
      const t = run(a, 1, l) + pit + run(b, l + 1, laps - l);
      if (!best || t < best.time) best = { time: t, laps: [l] };
    }
    if (best) plans.push({ seq: [a, b], stops: 1, ...best });
  }));
  // Two stops
  const twoSeq = [["Soft", "Medium", "Hard"], ["Soft", "Hard", "Hard"], ["Medium", "Hard", "Hard"], ["Soft", "Medium", "Medium"], ["Medium", "Hard", "Medium"], ["Soft", "Hard", "Medium"], ["Medium", "Medium", "Hard"]];
  twoSeq.forEach((seq) => {
    let best = null;
    for (let l1 = 6; l1 <= laps - 10; l1++) {
      const t1 = run(seq[0], 1, l1) + pit;
      for (let l2 = l1 + 5; l2 <= laps - 4; l2 += 1) {
        const t = t1 + run(seq[1], l1 + 1, l2 - l1) + pit + run(seq[2], l2 + 1, laps - l2);
        if (!best || t < best.time) best = { time: t, laps: [l1, l2] };
      }
    }
    if (best) plans.push({ seq, stops: 2, ...best });
  });
  plans.sort((x, y) => x.time - y.time);
  const top = plans[0]?.time ?? 0;
  const short = (c) => c[0];
  return plans.map((p) => ({
    ...p,
    label: `${p.seq.map(short).join("–")} (${p.stops === 1 ? `stop L${p.laps[0]}` : `stops L${p.laps.join(", L")}`})`,
    delta: round1(p.time - top),
  }));
}

/**
 * The full pre-race engineering briefing.
 * @param opts { ourTeam, teams, track, appState, weekendContext, isWet }
 */
export function buildCircuitBriefing({ ourTeam, teams = [], track, appState = null, weekendContext = null, isWet = false }) {
  const circuit = getCircuitRecord(track) || {};
  const laps = track?.laps || circuit.laps || 57;
  const demands = circuitDemands(track);
  const intel = getCircuitIntel(track);
  const all = [ourTeam, ...(teams || []).filter((t) => t && t.name !== ourTeam.name)];
  const paces = all.map((t) => teamPaceAtTrack(t, track, { appState, weekendContext, isWet })).filter(Boolean);
  const us = paces.find((p) => p.name === ourTeam.name);
  const field = paces.filter((p) => p.name !== ourTeam.name);

  // Fit: suitability rank and pace rank
  let suitRank = null;
  let suitScore = null;
  try {
    const ranked = rankTeamsBySuitability(all, circuit.circuitId || track?.circuit || "");
    suitRank = ranked.findIndex((r) => r.team.name === ourTeam.name) + 1;
    suitScore = ranked.find((r) => r.team.name === ourTeam.name)?.suitabilityScore ?? null;
  } catch { /* neutral */ }
  const paceOrder = paces.slice().sort((a, b) => a.bestRace - b.bestRace);
  const paceRank = paceOrder.findIndex((p) => p.name === ourTeam.name) + 1;
  const leader = paceOrder[0];

  // Where we stand on each demand vs the field
  const standing = {};
  demands.forEach((d) => {
    if (d.key === "overtaking" || !us) return;
    const ours = ratingOf(ourTeam, us.specs, d.key);
    const fieldVals = field.map((f) => ratingOf(f.team, f.specs, d.key));
    const fieldAvg = mean(fieldVals);
    const best = Math.max(...fieldVals);
    const rank = fieldVals.filter((v) => v > ours).length + 1;
    standing[d.key] = { ours: round1(ours), fieldAvg: round1(fieldAvg), best: round1(best), rank, of: fieldVals.length + 1, source: AREA_SOURCE[d.key] };
  });

  // Priority list: demand × how far we are from the best in that area
  const difficulty = getOvertakingDifficulty(track);
  const passNeed = round2(0.3 + difficulty);
  const priorities = [];
  demands.forEach((d) => {
    if (d.key === "overtaking") return;
    const st = standing[d.key];
    if (!st) return;
    const deficit = Math.max(0, st.best - st.ours);
    // Lap-time relevance of each area in the pace model (cooling acts only through the reliability rating)
    const relevance = { cooling: 0.6, braking: 0.85, traction: 0.85 }[d.key] ?? 1;
    const score = relevance * ((d.value / 10) * (0.4 + 0.6 * Math.min(1, deficit / 12)) + (st.ours < st.fieldAvg - 1 ? 0.08 : 0));
    priorities.push({
      key: d.key, score, label: d.label, demand: d.value, standing: st,
      text: `${d.label}: demand ${d.value}/10. Our ${st.source} ${st.ours} vs field average ${st.fieldAvg} (P${st.rank} of ${st.of})${st.ours >= st.fieldAvg + 1 ? ": a strength to lean on" : st.ours <= st.fieldAvg - 1 ? ": a weakness to manage" : ": on par with the field"}.`,
      basis: d.basis,
    });
  });
  priorities.push({
    key: "qualifying",
    score: difficulty + (us && leader && us.bestRace - leader.bestRace < passNeed ? 0.05 : 0),
    label: "Qualifying position",
    demand: round1((circuit.overtakingDifficulty ?? 50) / 10),
    text: `Qualifying position: overtaking difficulty ${circuit.overtakingDifficulty ?? 50}/100. A pass needs ~${passNeed.toFixed(2)}s/lap of pace for a 50/50 move, ${difficulty >= 0.6 ? "so grid position largely decides the race order" : difficulty >= 0.45 ? "so grid position matters but a clear pace edge gets through" : "so overtaking is realistic and race pace matters more than the grid slot"}.`,
    basis: BASIS.model,
  });
  priorities.sort((a, b) => b.score - a.score);

  // Strategy
  const rules = (() => { try { return getRaceRules(appState); } catch { return { scFrequency: 1 }; } })();
  const odds = (() => { try { return neutralisationOdds(rules, track); } catch { return null; } })();
  const lead = us?.best?.profile || null;
  const life = lead ? Object.fromEntries(DRY_COMPOUNDS.map((c) => [c, Math.round(tyreLife(lead, c))])) : null;
  const plans = lead && !isWet ? planOptions(lead, laps).slice(0, 4) : [];
  const undercut = intel.calibration?.undercutSuccess;
  const strategy = {
    pitLoss: lead ? round1(pitLossOf(lead)) : null,
    scChance: odds ? Math.round(odds.sc * 100) : null,
    vscChance: odds ? Math.round(odds.vsc * 100) : null,
    undercutSuccess: undercut != null ? Math.round(undercut * 100) : null,
    life,
    plans,
    passNeed,
    evidence: evidenceLabel(intel),
    notes: [],
  };
  if (plans.length >= 2) {
    const one = plans.find((p) => p.stops === 1);
    const two = plans.find((p) => p.stops === 2);
    if (one && two) {
      const [win, lose] = plans[0].stops === 1 ? [one, two] : [two, one];
      strategy.notes.push({
        text: `${win.stops === 1 ? "One stop" : "Two stops"} is quicker on the pace model by ~${Math.abs(two.time - one.time).toFixed(1)}s: ${win.label} vs ${lose.label}, before traffic.${win.stops === 2 && difficulty > 0.6 ? " The extra stop means re-passing cars on track here, which is hard: the one-stop is the safer race unless the gap is large." : ""}`,
        basis: BASIS.model,
      });
    }
  }
  if (odds && odds.sc >= 0.35) strategy.notes.push({ text: `Safety-car chance ~${Math.round(odds.sc * 100)}%: a stop under it costs ~45% less, so keep the first stint flexible rather than committing early.`, basis: BASIS.model });
  if (undercut != null) {
    strategy.notes.push(intel.historical
      ? { text: `Historically ${Math.round(undercut * 100)}% of undercut attempts here worked (${evidenceLabel(intel)}).`, basis: BASIS.history }
      : { text: `No race history for this circuit: across all circuits ${Math.round(undercut * 100)}% of undercut attempts work.`, basis: BASIS.history });
  }

  // Setup baseline
  let setup;
  try {
    const ideal = genericIdealSetup(extractTrackFeatures(circuit), extractCarFeatures(ourTeam));
    setup = SETUP_PARAMS.map((p, i) => ({ key: p.key, label: p.label || p.key, value: Math.round(ideal[i] * 100) }));
  } catch { setup = null; }

  // Probability we pass the car ahead on equal tyres with a typical 0.3s/lap edge
  const passOdds = round2(overtakeChance({ paceAdvantage: 0.3, difficulty }));

  const history = teamHistory(appState, ourTeam.name, ourTeam.name, circuit.circuitId || track?.circuit);
  const top3 = priorities.slice(0, 3).map((p) => p.label.toLowerCase());

  return {
    circuit: {
      name: circuit.name || track?.circuit || track?.name,
      grandPrix: circuit.grandPrix || track?.name,
      laps, lengthKm: circuit.lengthKm ?? null, corners: circuit.corners ?? null,
      longestStraightM: circuit.longestStraightM ?? null, downforceDemand: circuit.downforceDemand ?? null,
      overtakingDifficulty: circuit.overtakingDifficulty ?? null, keyCharacteristics: circuit.keyCharacteristics || [],
      idealCar: circuit.idealCar || null, type: circuit.type || null,
    },
    demands,
    fit: {
      suitabilityScore: suitScore, suitabilityRank: suitRank, paceRank, of: paces.length,
      leader: leader?.name || null, gapToLeader: us && leader ? round2(us.bestRace - leader.bestRace) : null,
    },
    standing,
    priorities,
    summary: `${circuit.name || track?.name}: ${us ? `P${paceRank} of ${paces.length} on race pace${leader && leader.name !== ourTeam.name ? ` (${round2(us.bestRace - leader.bestRace).toFixed(2)}s/lap off ${leader.name})` : ""}` : ""}. Priorities: ${top3.join(", ")}.`,
    strategy,
    setup,
    passOdds,
    history: history?.here || null,
    facts: [
      fact("Overtake 50/50 needs", `${passNeed.toFixed(2)}s/lap`, BASIS.model),
      fact("Pit loss", strategy.pitLoss != null ? `${strategy.pitLoss}s` : "–", BASIS.model),
      fact("Safety car chance", strategy.scChance != null ? `${strategy.scChance}%` : "–", BASIS.model),
    ],
  };
}
