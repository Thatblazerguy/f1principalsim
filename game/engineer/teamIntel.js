/**
 * teamIntel.js: "Beat the Competition". How a rival team compares with ours at
 * this circuit, and what to do about it.
 *
 * Everything is derived from the same inputs the race simulation uses:
 *   model     the pace model (buildPaceProfile) for each driver at this track:
 *             car OVR, driver skill, circuit fit, weekend setup/form, PU health,
 *             tyre life and wear, consistency (lap scatter, mistake rate)
 *   sim       the circuit-fit pillars the pace model applies (computeCircuitSuitability)
 *   history   this save's race history: results, grid vs finish, stops, retirements
 *   estimate  anything inferred on top (strategy tendencies from the AI archetype)
 *
 * The simulation has no separate quali-vs-race car setup, no rival setup data
 * and no per-corner telemetry; nothing here pretends otherwise.
 */

import {
  buildPaceProfile, tyreLife, tyreDegPenalty, overtakeChance, DRY_COMPOUNDS, DRIVER_SECONDS_PER_POINT,
  CAR_SECONDS_PER_OVR, getOvertakingDifficulty, pitLossOf,
} from "../paceModel.js";
import { computeCircuitSuitability, PILLAR_WEIGHTS } from "../../utils/circuitSuitability.js";
import { getTeamArchetype, getArchetypeWeights } from "../../utils/raceBalance.js";
import { getCarSpecs } from "../../utils/simTeam.js";
import { teamColor } from "../../utils/championshipModel.js";
import { BASIS, fact, lastName, mean, round1, round2, sgn, clamp } from "./common.js";
import { getCircuitRecord } from "../setup/carSetup.js";

/** Pace-model weight of the circuit-fit term (paceModel: circuitDelta = timeDelta × 0.4). */
const CIRCUIT_DAMP = 0.4;
/** Seconds per unit of raw suitability (circuitSuitability: timeDelta = 1.2 × (0.5 − raw) × 2). */
const SUIT_SECONDS = 2.4;

/** What each suitability pillar actually reads in this simulation. */
export const PILLAR_INFO = {
  Power: { label: "Power & straight-line speed", source: "car performance rating", demand: "engineImportance", area: "powerUnit" },
  Aero: { label: "Aerodynamic downforce", source: "aero rating", demand: "downforceRequirement", area: "aero" },
  Mech: { label: "Mechanical grip", source: "chassis rating", demand: "mechanicalGripImportance", area: "chassis" },
  Tyres: { label: "Tyre management", source: "drivers' tyre skill", demand: "tyreDegradation", area: "drivers" },
  Braking: { label: "Braking", source: "drivers' racecraft", demand: "brakingIntensity", area: "drivers" },
  Cooling: { label: "Cooling", source: "reliability rating", demand: "coolingRequirement", area: "reliability" },
  Wet: { label: "Wet-weather", source: "drivers' wet skill", demand: "wetWeatherSensitivity", area: "drivers" },
};

const ARCHETYPE_TEXT = {
  elite: "runs the textbook plan almost every time",
  calculated: "mostly runs the textbook plan",
  opportunistic: "often gambles on an alternative plan",
  aggressive: "frequently gambles on an off-sequence plan",
};

function safeSpecs(team) {
  try {
    return getCarSpecs(team);
  } catch {
    const ovr = team?.specs?.ovr ?? team?.carPerformance ?? 85;
    return { ovr, aero: team?.specs?.aero ?? ovr, chassis: team?.specs?.chassis ?? ovr, reliability: team?.specs?.reliability ?? ovr };
  }
}

const activeDrivers = (team) => (team?.drivers || []).filter((d) => d && !d.injured && !d.isReserve).slice(0, 2);

/**
 * Pace-model summary of one team at this circuit: both drivers' profiles,
 * the faster driver, tyre life per compound, quali vs race pace.
 */
export function teamPaceAtTrack(team, track, { appState = null, weekendContext = null, isWet = false } = {}) {
  const drivers = activeDrivers(team);
  const profiles = drivers.map((driver) => {
    let p;
    try { p = buildPaceProfile({ team, driver, track, isWet, weekendContext, appState }); } catch { p = null; }
    if (!p) return null;
    const qualiSkill = -((driver.quali ?? driver.pace ?? 85) + (p.formBoost || 0) - p.raceSkill) * DRIVER_SECONDS_PER_POINT;
    return { driver, profile: p, race: p.staticDelta, quali: p.staticDelta + qualiSkill };
  }).filter(Boolean);
  if (!profiles.length) return null;
  const best = profiles.slice().sort((a, b) => a.race - b.race)[0];
  const life = {};
  DRY_COMPOUNDS.forEach((c) => { life[c] = mean(profiles.map((x) => tyreLife(x.profile, c))); });
  const specs = safeSpecs(team);
  const suit = (() => { try { return computeCircuitSuitability(team, getCircuitRecord(track)?.circuitId || track?.circuit || ""); } catch { return null; } })();
  return {
    team,
    name: team.name,
    profiles,
    best,
    race: mean(profiles.map((x) => x.race)),
    bestRace: best.race,
    bestQuali: Math.min(...profiles.map((x) => x.quali)),
    life,
    wearMult: mean(profiles.map((x) => x.profile.wearMult)),
    noise: mean(profiles.map((x) => x.profile.noiseSigma)),
    mistakes: mean(profiles.map((x) => x.profile.mistakeChance)),
    racecraft: mean(profiles.map((x) => x.profile.racecraft)),
    pitLoss: pitLossOf(best.profile),
    specs,
    suit,
  };
}

/** Seconds per lap a pillar is worth to `a` relative to `b` (negative = a is faster). */
export function pillarSeconds(aSuit, bSuit, key) {
  const w = PILLAR_WEIGHTS[key.toLowerCase()] || 0;
  return -SUIT_SECONDS * CIRCUIT_DAMP * w * ((aSuit?.pillars?.[key] ?? 0) - (bSuit?.pillars?.[key] ?? 0));
}

/**
 * Decompose the pace gap between two teams' best drivers into its pace-model
 * terms, in seconds per lap (positive = the rival is faster).
 */
export function paceDecomposition(us, them) {
  const a = us.best.profile;
  const b = them.best.profile;
  const terms = [
    { key: "car", label: "Car performance (OVR)", value: a.carDelta - b.carDelta, basis: BASIS.model, note: `${round1(a.carOvr)} vs ${round1(b.carOvr)} OVR, ${CAR_SECONDS_PER_OVR}s/lap per point` },
    { key: "driver", label: "Driver race pace", value: a.driverDelta - b.driverDelta, basis: BASIS.model, note: `${lastName(us.best.driver.name)} ${Math.round(a.raceSkill)} vs ${lastName(them.best.driver.name)} ${Math.round(b.raceSkill)} race rating` },
    { key: "circuit", label: "Circuit fit", value: a.circuitDelta - b.circuitDelta, basis: BASIS.model, note: "car and driver strengths vs this circuit's demands" },
    { key: "weekend", label: "Setup & form this weekend", value: a.weekendDelta - b.weekendDelta, basis: BASIS.sim, note: "setup quality, form and outliers from this weekend's sessions" },
    { key: "pu", label: "Power unit health", value: a.puDelta - b.puDelta, basis: BASIS.sim, note: "component wear (player team only is tracked in detail)" },
    { key: "confidence", label: "Driver confidence", value: a.confidenceDelta - b.confidenceDelta, basis: BASIS.model, note: "development-system confidence" },
  ];
  if (a.isWet) terms.push({ key: "wet", label: "Wet skill", value: a.wetDelta - b.wetDelta, basis: BASIS.model, note: "rain pace" });
  return terms.map((t) => ({ ...t, value: round2(t.value) })).filter((t) => Math.abs(t.value) >= 0.005 || ["car", "driver", "circuit"].includes(t.key));
}

/** Circuit-fit pillars, us vs them, in seconds per lap (positive = they gain). */
export function pillarComparison(us, them, track) {
  const circuit = getCircuitRecord(track);
  return Object.keys(PILLAR_INFO).map((key) => {
    const demand = circuit?.perf?.[PILLAR_INFO[key].demand] ?? null;
    return {
      key,
      label: PILLAR_INFO[key].label,
      source: PILLAR_INFO[key].source,
      demand,
      ours: round2(us.suit?.pillars?.[key] ?? 0),
      theirs: round2(them.suit?.pillars?.[key] ?? 0),
      seconds: round2(pillarSeconds(us.suit, them.suit, key)),
      basis: BASIS.model,
    };
  });
}

/** Stint-average tyre-degradation cost over a typical stint, seconds per lap. */
function degOverStint(profile, compound, laps) {
  let s = 0;
  for (let age = 0; age < laps; age++) s += tyreDegPenalty(profile, compound, age);
  return s / Math.max(1, laps);
}

/** What this save's race history says about a team. */
export function teamHistory(appState, teamName, ourTeamName, circuitName = null) {
  const races = (appState?.raceHistory || []).filter((r) => r.type !== "sprint" && Array.isArray(r.driverResults));
  if (!races.length) return null;
  const rows = races.map((r) => {
    const mine = r.driverResults.filter((d) => d.team === teamName);
    const ours = r.driverResults.filter((d) => d.team === ourTeamName);
    if (!mine.length) return null;
    const best = Math.min(...mine.map((d) => d.finishPos));
    const ourBest = ours.length ? Math.min(...ours.map((d) => d.finishPos)) : null;
    const gained = mine.filter((d) => d.gridPos && !d.retired).map((d) => d.gridPos - d.finishPos);
    const pits = (r.replayData?.events || []).filter((ev) => ev.type === "PIT_STOP" && ev.team === teamName);
    const scPits = pits.filter((ev) => /\((SC|VSC)\)/.test(ev.strategy || ""));
    return {
      round: r.round, season: r.season, name: r.name, circuit: r.circuit,
      best, ourBest, aheadOfUs: ourBest != null ? best < ourBest : null,
      retired: mine.filter((d) => d.retired).length,
      gained: gained.length ? mean(gained) : null,
      stops: pits.length ? pits.length / mine.length : null,
      scPits: scPits.length,
      points: mine.reduce((s, d) => s + (d.points || 0), 0),
    };
  }).filter(Boolean);
  if (!rows.length) return null;
  const recent = rows.slice(-6);
  const withStops = rows.filter((r) => r.stops != null);
  const here = circuitName ? rows.filter((r) => r.circuit === circuitName || r.name === circuitName) : [];
  return {
    races: rows.length,
    recent,
    avgBest: round1(mean(recent.map((r) => r.best))),
    gainedPerRace: round1(mean(rows.map((r) => r.gained))),
    retirements: rows.reduce((s, r) => s + r.retired, 0),
    aheadOfUs: rows.filter((r) => r.aheadOfUs === true).length,
    behindUs: rows.filter((r) => r.aheadOfUs === false).length,
    avgStops: withStops.length ? round1(mean(withStops.map((r) => r.stops))) : null,
    scPitRaces: rows.filter((r) => r.scPits > 0).length,
    here: here.length ? here[here.length - 1] : null,
    basis: BASIS.history,
  };
}

/** Development area that would close a pillar gap. */
const PILLAR_RND = {
  Power: { area: "Power unit", items: "ICE development, turbocharger", stat: "top speed / acceleration" },
  Aero: { area: "Aerodynamics", items: "floor, front wing, diffuser", stat: "downforce / cornering" },
  Mech: { area: "Chassis", items: "suspension, mechanical grip package", stat: "mechanical grip" },
  Cooling: { area: "Reliability", items: "cooling package", stat: "reliability" },
  Tyres: { area: "Drivers", items: "driver tyre-management training", stat: "tyre skill" },
  Braking: { area: "Drivers", items: "driver racecraft development", stat: "racecraft" },
  Wet: { area: "Drivers", items: "driver wet-weather development", stat: "wet skill" },
};

/**
 * Full "Beat the Competition" read of one rival team.
 * @param ctx { ourTeam, rivalTeam, track, appState, weekendContext, isWet, round, strategies }
 */
export function analyseRival({ ourTeam, rivalTeam, track, appState = null, weekendContext = null, isWet = false, roundStrategies = null }) {
  const us = teamPaceAtTrack(ourTeam, track, { appState, weekendContext, isWet });
  const them = teamPaceAtTrack(rivalTeam, track, { appState, weekendContext, isWet });
  if (!us || !them) return null;
  const difficulty = getOvertakingDifficulty(track);
  const passNeed = round2(0.3 + difficulty);
  const circuit = getCircuitRecord(track);
  const laps = track?.laps || circuit?.laps || 57;

  // Pace
  const raceGap = round2(us.bestRace - them.bestRace); // + = they're faster
  const teamGap = round2(us.race - them.race);
  const qualiGap = round2(us.bestQuali - them.bestQuali);
  const terms = paceDecomposition(us, them);
  const pillars = pillarComparison(us, them, track);

  // Tyres: life per compound and the stint-average degradation on Mediums
  const tyres = DRY_COMPOUNDS.map((c) => ({
    compound: c,
    ours: Math.round(us.life[c]),
    theirs: Math.round(them.life[c]),
    diff: Math.round(them.life[c] - us.life[c]),
  }));
  const stintLen = Math.round(Math.min(us.life.Medium, them.life.Medium) * 0.85);
  const degUs = degOverStint(us.best.profile, "Medium", stintLen);
  const degThem = degOverStint(them.best.profile, "Medium", stintLen);
  const degGap = round2(degUs - degThem); // + = we lose more to deg

  // Consistency
  const consistency = {
    noiseUs: round2(us.noise), noiseThem: round2(them.noise),
    mistakesUs: round2(us.mistakes * 100 * laps) / 100, mistakesThem: round2(them.mistakes * 100 * laps) / 100,
  };

  // Strategy tendencies (AI archetype + the round's ranked plans)
  const archetype = getTeamArchetype(rivalTeam);
  const weights = getArchetypeWeights(archetype);
  const ranked = (roundStrategies || []).slice().sort((a, b) => a.rank - b.rank);
  const tendencies = {
    archetype,
    text: `${rivalTeam.name} ${ARCHETYPE_TEXT[archetype] || "varies its plans"} (${Math.round(weights[0] * 100)}% chance of the top-ranked plan).`,
    likelyPlan: ranked[0]?.label || null,
    alternative: ranked[1]?.label || null,
    basis: BASIS.estimate,
  };

  const history = teamHistory(appState, rivalTeam.name, ourTeam.name, circuit?.circuitId || track?.circuit);

  // Pass odds for a straight fight on equal tyres (pace model's overtaking formula)
  const passOdds = (attackerAdv, attacker, defender) => overtakeChance({
    paceAdvantage: attackerAdv, attackerRacecraft: attacker.racecraft, defenderRacecraft: defender.racecraft, difficulty,
  });
  const weOnThem = raceGap < 0 ? passOdds(-raceGap, us, them) : passOdds(0.05, us, them);
  const themOnUs = raceGap > 0 ? passOdds(raceGap, them, us) : passOdds(0.05, them, us);

  // Strengths and weaknesses (positive seconds = the rival gains)
  const items = [
    ...terms.filter((t) => t.key !== "circuit").map((t) => ({ label: t.label, seconds: t.value, basis: t.basis, note: t.note, kind: "term", key: t.key })),
    ...pillars.map((p) => ({ label: p.label, seconds: p.seconds, basis: p.basis, note: `${p.source}; circuit demand ${p.demand ?? "–"}/10`, kind: "pillar", key: p.key })),
    { label: "Tyre degradation (Mediums)", seconds: degGap, basis: BASIS.model, note: `stint-average over ${stintLen} laps`, kind: "tyre", key: "deg" },
  ].filter((x) => Math.abs(x.seconds) >= 0.01);
  const theirEdges = items.filter((x) => x.seconds > 0).sort((a, b) => b.seconds - a.seconds);
  const ourEdges = items.filter((x) => x.seconds < 0).sort((a, b) => a.seconds - b.seconds);
  const biggest = theirEdges[0] || null;

  // Recommendations, each with numbers
  const recs = [];
  const rl = rivalTeam.name;
  if (raceGap > 0.05) {
    recs.push({
      area: "Track position",
      text: raceGap < passNeed
        ? `${rl} are ~${raceGap.toFixed(2)}s/lap quicker on race pace, but passing here needs ~${passNeed.toFixed(2)}s/lap for a 50/50 move. Qualify ahead and they have to find a way past (per-lap pass odds ~${Math.round(themOnUs * 100)}%).`
        : `${rl} are ~${raceGap.toFixed(2)}s/lap quicker, more than the ~${passNeed.toFixed(2)}s/lap needed to pass here. Track position alone won't hold them: beat them on strategy.`,
      basis: BASIS.model,
    });
  } else if (raceGap < -0.05) {
    recs.push({
      area: "Race pace",
      text: `We're ~${(-raceGap).toFixed(2)}s/lap quicker on race pace. ${-raceGap >= passNeed ? "That's enough to pass on track here" : `Passing here needs ~${passNeed.toFixed(2)}s/lap, so if we start behind, use the undercut rather than relying on an on-track move (per-lap pass odds ~${Math.round(weOnThem * 100)}%)`}.`,
      basis: BASIS.model,
    });
  }
  if (Math.abs(qualiGap - raceGap) >= 0.06) {
    const edge = (v) => (v >= 0 ? `${v.toFixed(2)}s quicker` : `${(-v).toFixed(2)}s slower`);
    recs.push({
      area: "Qualifying vs race",
      text: qualiGap > raceGap
        ? `They're relatively stronger over one lap: ${edge(qualiGap)} than us in qualifying, ${edge(raceGap)} in the race. Expect them ahead on the grid${raceGap < qualiGap - 0.1 ? "; the race is where we close up" : ""}.`
        : `We're relatively stronger over one lap: they're ${edge(qualiGap)} in qualifying but ${edge(raceGap)} in the race. Bank the grid position and defend in the race.`,
      basis: BASIS.model,
    });
  }
  const med = tyres.find((t) => t.compound === "Medium");
  if (med && Math.abs(med.diff) >= 2) {
    recs.push({
      area: "Tyres",
      text: med.diff < 0
        ? `Their Mediums last ~${-med.diff} laps less (${med.theirs} vs ${med.ours}). Run longer than them: they open the window first, and an overcut or a one-stop against their two can work.`
        : `Their Mediums last ~${med.diff} laps longer (${med.theirs} vs ${med.ours}). Don't race them on stint length: stop first and use the undercut, or cover their stop.`,
      basis: BASIS.model,
    });
  }
  if (consistency.noiseThem - consistency.noiseUs >= 0.05) {
    recs.push({ area: "Pressure", text: `Their drivers are less consistent (±${consistency.noiseThem}s lap scatter vs ±${consistency.noiseUs}s). Staying within a second keeps them under pressure to make a mistake.`, basis: BASIS.model });
  }
  if (["opportunistic", "aggressive"].includes(archetype)) {
    recs.push({ area: "Strategy", text: `${tendencies.text} Expect an off-sequence stop or a safety-car gamble: watch their pit window rather than assuming the standard plan.`, basis: BASIS.estimate });
  } else if (tendencies.likelyPlan) {
    recs.push({ area: "Strategy", text: `${tendencies.text} Their most likely plan: ${tendencies.likelyPlan}.`, basis: BASIS.estimate });
  }
  const carTerm = terms.find((t) => t.key === "car");
  const rnd = theirEdges.find((x) => x.kind === "pillar" && PILLAR_RND[x.key] && x.seconds >= 0.02);
  if (carTerm && carTerm.value >= 0.1) {
    recs.push({
      area: "Development",
      text: `Most of the gap is overall car performance: ${carTerm.note.split(",")[0]} is worth ${carTerm.value.toFixed(2)}s/lap everywhere.${rnd ? ` At this circuit the next biggest edge is ${rnd.label.toLowerCase()} (${rnd.seconds.toFixed(2)}s/lap): ${PILLAR_RND[rnd.key].area.toLowerCase()} work (${PILLAR_RND[rnd.key].items}).` : ""}`,
      basis: BASIS.model,
    });
  } else if (rnd) {
    const r = PILLAR_RND[rnd.key];
    recs.push({ area: "Development", text: `Their biggest circuit-fit edge here is ${rnd.label.toLowerCase()} (${rnd.seconds.toFixed(2)}s/lap). ${r.area} work (${r.items}) closes it.`, basis: BASIS.model });
  }
  if (history?.races >= 2) {
    recs.push({
      area: "Form",
      text: `This save: they've finished ahead of our best car in ${history.aheadOfUs} of ${history.aheadOfUs + history.behindUs} races, average best finish P${history.avgBest}${history.gainedPerRace != null ? `, ${history.gainedPerRace >= 0 ? "+" : ""}${history.gainedPerRace} places grid to flag` : ""}.`,
      basis: BASIS.history,
    });
  }

  return {
    team: rivalTeam.name,
    color: teamColor(rivalTeam.name),
    ovr: round1(them.specs.ovr ?? rivalTeam.carPerformance),
    specs: { aero: round1(them.specs.aero), chassis: round1(them.specs.chassis), reliability: round1(them.specs.reliability), power: round1(rivalTeam.carPerformance ?? them.specs.ovr) },
    ourSpecs: { aero: round1(us.specs.aero), chassis: round1(us.specs.chassis), reliability: round1(us.specs.reliability), power: round1(ourTeam.carPerformance ?? us.specs.ovr), ovr: round1(us.specs.ovr) },
    drivers: them.profiles.map((x) => ({ name: x.driver.name, race: round2(x.race - us.bestRace), quali: round2(x.quali - us.bestQuali) })),
    raceGap, teamGap, qualiGap, passNeed,
    terms, pillars, tyres, degGap, stintLen, consistency, tendencies, history,
    biggest, theirEdges: theirEdges.slice(0, 4), ourEdges: ourEdges.slice(0, 4),
    recs,
    facts: [
      fact("Race pace gap", `${sgn(raceGap)}s/lap`, BASIS.model),
      fact("Qualifying gap", `${sgn(qualiGap)}s`, BASIS.model),
      fact("Pass needs", `${passNeed.toFixed(2)}s/lap`, BASIS.model),
    ],
    signNote: "Positive seconds = the rival is quicker",
  };
}

/** Every rival ranked by race-pace gap to us at this track. */
export function competitionOverview({ ourTeam, teams, track, appState = null, weekendContext = null, isWet = false }) {
  const us = teamPaceAtTrack(ourTeam, track, { appState, weekendContext, isWet });
  if (!us) return [];
  return (teams || []).filter((t) => t && t.name !== ourTeam.name).map((t) => {
    const them = teamPaceAtTrack(t, track, { appState, weekendContext, isWet });
    if (!them) return null;
    return {
      team: t.name,
      color: teamColor(t.name),
      raceGap: round2(us.bestRace - them.bestRace),
      qualiGap: round2(us.bestQuali - them.bestQuali),
      suitability: them.suit?.suitabilityScore ?? null,
      medLife: Math.round(them.life.Medium),
    };
  }).filter(Boolean).sort((a, b) => b.raceGap - a.raceGap);
}

export { clamp };
