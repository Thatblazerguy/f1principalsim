/**
 * raceDebrief.js: what happened in the race, strategically, from the race's own
 * record. Works for both quick-sim and live races (same results + replayData
 * shape: per-lap position snapshots and PIT_STOP events).
 *
 *   sim       positions, pit laps, lap times, safety-car laps from the race record
 *   model     fuel/track-evolution corrections from the shared pace model constants
 *   estimate  classification of pit exchanges as undercuts/overcuts
 */

import { FUEL_EFFECT_FULL_TANK, TRACK_EVOLUTION } from "../paceModel.js";
import { BASIS, fact, lastName, median, mean, slope, round2 } from "./common.js";

const nameOf = (r) => r?.driver?.name || r?.name || r?.id;
const teamOf = (r) => r?.team?.name || r?.team;

/** lap → (driver → position), from replay snapshots (last snapshot of each lap wins). */
function positionsByLap(replay) {
  const out = new Map();
  (replay?.snapshots || []).forEach((s) => {
    const m = new Map();
    (s.cars || []).forEach((c) => m.set(c.id, c.pos));
    out.set(s.lap, m);
  });
  return out;
}

function posAt(byLap, lap, id) {
  for (let l = lap; l >= 0; l--) {
    const m = byLap.get(l);
    if (m?.has(id)) return m.get(id);
  }
  return null;
}

/** Laps that are not representative of pace: first lap, pit in/out laps, neutralised laps (+1). */
function excludedLaps(replay, driver) {
  const ex = new Set([1]);
  (replay?.events || []).filter((e) => e.type === "PIT_STOP" && e.driver === driver).forEach((e) => { ex.add(e.lap); ex.add(e.lap + 1); });
  const add = (range) => { if (range?.length === 2) for (let l = range[0]; l <= range[1] + 1; l++) ex.add(l); };
  add(replay?.scLaps);
  add(replay?.vscLaps);
  return ex;
}

const corrected = (t, lap, total) => t - (1 - lap / total) * FUEL_EFFECT_FULL_TANK + (lap / total) * TRACK_EVOLUTION;

/**
 * Build the debrief.
 * @param results  classification (finishers / finalClassification.results)
 * @param replay   replayData (snapshots, events, scLaps, vscLaps, totalLaps, engineerLog?)
 * @param playerTeam our team name
 * @param grid     optional starting grid (entries with driver)
 */
export function buildRaceDebrief({ results = [], replay = null, playerTeam, grid = null }) {
  if (!results.length) return null;
  const total = replay?.totalLaps || Math.max(...results.map((r) => r.lapTimes?.length || 0)) || 1;
  const byLap = positionsByLap(replay);
  const pits = (replay?.events || []).filter((e) => e.type === "PIT_STOP");
  const isOurs = (r) => teamOf(r) === playerTeam;
  const ours = results.filter(isOurs);
  const scRange = replay?.scLaps?.length === 2 ? replay.scLaps : null;
  const vscRange = replay?.vscLaps?.length === 2 ? replay.vscLaps : null;
  const neutralAt = (lap) => (scRange && lap >= scRange[0] && lap <= scRange[1] ? "SC" : vscRange && lap >= vscRange[0] && lap <= vscRange[1] ? "VSC" : null);
  const gridPos = (r) => {
    if (r.gridPos) return r.gridPos;
    const i = (grid || []).findIndex((g) => g.driver?.name === nameOf(r));
    return i >= 0 ? i + 1 : null;
  };

  // ── Our drivers ──────────────────────────────────────────────────────────
  const drivers = ours.map((r) => {
    const name = nameOf(r);
    const finish = results.indexOf(r) + 1;
    const stops = pits.filter((p) => p.driver === name).sort((a, b) => a.lap - b.lap);
    const startCompound = (r.stints?.[0]?.compound) || (stops[0]?.strategy || "").split(" → ")[0] || null;
    const seq = [startCompound, ...stops.map((p) => (p.strategy || "").split(" → ")[1]?.replace(/\s*\(.*\)/, ""))].filter(Boolean);
    // Degradation per stint: slope of corrected lap time over stint laps
    const ex = excludedLaps(replay, name);
    const bounds = [0, ...stops.map((p) => p.lap), (r.lapTimes || []).length];
    const stintDeg = [];
    for (let i = 0; i < bounds.length - 1; i++) {
      const pts = [];
      for (let lap = bounds[i] + 1; lap <= bounds[i + 1]; lap++) {
        const t = r.lapTimes?.[lap - 1];
        if (!Number.isFinite(t) || ex.has(lap) || t > 400) continue;
        pts.push({ x: lap - bounds[i], y: corrected(t, lap, total) });
      }
      const s = slope(pts, 4);
      if (s != null) stintDeg.push({ compound: seq[i] || "?", laps: bounds[i + 1] - bounds[i], deg: round2(s) });
    }
    return {
      name, finish, grid: gridPos(r), gained: gridPos(r) ? gridPos(r) - finish : null, retired: !!r.retired,
      stops: stops.map((p) => ({ lap: p.lap, change: p.strategy, under: neutralAt(p.lap) || (/\((SC|VSC)\)/.exec(p.strategy || "")?.[1] ?? null), from: p.oldPos, to: p.newPos })),
      sequence: seq, stintDeg,
    };
  });

  // ── Pit exchanges with nearby rivals (undercuts / overcuts) ─────────────────
  const exchanges = [];
  drivers.forEach((d) => {
    d.stops.forEach((ourStop) => {
      if (ourStop.under) return; // safety-car stops are a different story
      pits.filter((p) => p.driver !== d.name && p.team !== playerTeam && Math.abs(p.lap - ourStop.lap) <= 4 && !neutralAt(p.lap)).forEach((theirs) => {
        const first = Math.min(ourStop.lap, theirs.lap);
        const last = Math.max(ourStop.lap, theirs.lap);
        const beforeUs = posAt(byLap, first - 1, d.name);
        const beforeThem = posAt(byLap, first - 1, theirs.driver);
        if (beforeUs == null || beforeThem == null || Math.abs(beforeUs - beforeThem) > 2) return;
        const afterUs = posAt(byLap, last + 2, d.name);
        const afterThem = posAt(byLap, last + 2, theirs.driver);
        if (afterUs == null || afterThem == null) return;
        const wasAhead = beforeUs < beforeThem;
        const nowAhead = afterUs < afterThem;
        const weFirst = ourStop.lap < theirs.lap;
        const same = ourStop.lap === theirs.lap;
        let kind;
        if (same) kind = wasAhead === nowAhead ? "same-lap" : nowAhead ? "won-in-pits" : "lost-in-pits";
        else if (weFirst) kind = !wasAhead && nowAhead ? "undercut-won" : wasAhead && !nowAhead ? "undercut-failed" : wasAhead ? "stopped-first-held" : "undercut-no-gain";
        else kind = wasAhead && !nowAhead ? "undercut-against" : !wasAhead && nowAhead ? "overcut-won" : wasAhead ? "covered" : "overcut-no-gain";
        exchanges.push({ driver: d.name, rival: theirs.driver, rivalTeam: theirs.team, ourLap: ourStop.lap, theirLap: theirs.lap, wasAhead, nowAhead, kind, basis: BASIS.estimate });
      });
    });
  });
  const keyExchanges = exchanges.filter((x) => x.wasAhead !== x.nowAhead);

  // ── Safety car ────────────────────────────────────────────────────────────
  let safetyCar = null;
  const nRange = scRange || vscRange;
  if (nRange) {
    const kind = scRange ? "SC" : "VSC";
    const stoppers = pits.filter((p) => p.lap >= nRange[0] && p.lap <= nRange[1] + 1);
    const ourStops = stoppers.filter((p) => p.team === playerTeam).map((p) => p.driver);
    safetyCar = {
      kind, laps: nRange, stoppers: stoppers.length,
      ours: drivers.map((d) => ({ name: d.name, pitted: ourStops.includes(d.name), before: posAt(byLap, nRange[0] - 1, d.name), after: posAt(byLap, Math.min(total, nRange[1] + 3), d.name) })),
      basis: BASIS.sim,
    };
  }

  // ── Corrected race pace per team ────────────────────────────────────────────
  const teamPace = new Map();
  results.forEach((r) => {
    const name = nameOf(r);
    const ex = excludedLaps(replay, name);
    const laps = (r.lapTimes || []).map((t, i) => ({ t, lap: i + 1 })).filter((o) => Number.isFinite(o.t) && !ex.has(o.lap) && o.t < 400);
    if (laps.length < 5) return;
    const p = median(laps.map((o) => corrected(o.t, o.lap, total)));
    const k = teamOf(r);
    if (!teamPace.has(k) || p < teamPace.get(k)) teamPace.set(k, p);
  });
  const paceTable = [...teamPace.entries()].map(([team, p]) => ({ team, pace: p })).sort((a, b) => a.pace - b.pace);
  const fastest = paceTable[0]?.pace ?? 0;
  paceTable.forEach((x) => { x.gap = round2(x.pace - fastest); x.isPlayer = x.team === playerTeam; });
  const ourPace = paceTable.find((x) => x.isPlayer) || null;
  const paceRank = ourPace ? paceTable.indexOf(ourPace) + 1 : null;

  // ── Engineer log (live races) ───────────────────────────────────────────────
  const log = Array.isArray(replay?.engineerLog) ? replay.engineerLog : [];
  const engineer = log.length ? {
    alerts: log.length,
    applied: log.filter((x) => x.applied).length,
    critical: log.filter((x) => x.severity === "critical").length,
    items: log.slice(-8),
  } : null;

  // ── Lessons ───────────────────────────────────────────────────────────────
  const lessons = [];
  const kindText = {
    "undercut-won": (x) => `${lastName(x.driver)} undercut ${lastName(x.rival)} (stopped L${x.ourLap}, they stopped L${x.theirLap}) and gained the place.`,
    "undercut-failed": (x) => `${lastName(x.driver)} stopped first (L${x.ourLap}) but lost the place to ${lastName(x.rival)}: fresh tyres didn't gain enough over the out-lap.`,
    "undercut-against": (x) => `${lastName(x.rival)} (${x.rivalTeam}) undercut ${lastName(x.driver)} by stopping on L${x.theirLap}; we responded L${x.ourLap}. Covering a lap earlier would have kept the place.`,
    "overcut-won": (x) => `${lastName(x.driver)} overcut ${lastName(x.rival)}: staying out until L${x.ourLap} gained the place.`,
    "won-in-pits": (x) => `${lastName(x.driver)} passed ${lastName(x.rival)} in the pits on L${x.ourLap}.`,
    "lost-in-pits": (x) => `${lastName(x.driver)} lost a place to ${lastName(x.rival)} in the pits on L${x.ourLap}.`,
  };
  keyExchanges.forEach((x) => kindText[x.kind] && lessons.push({ text: kindText[x.kind](x), basis: BASIS.estimate }));
  if (safetyCar) {
    safetyCar.ours.forEach((o) => {
      if (o.before == null || o.after == null) return;
      const delta = o.before - o.after;
      lessons.push({ text: `${safetyCar.kind} (laps ${safetyCar.laps[0]}–${safetyCar.laps[1]}): ${lastName(o.name)} ${o.pitted ? "pitted" : "stayed out"}, P${o.before} → P${o.after}${delta ? ` (${delta > 0 ? "+" : ""}${delta})` : ""}. ${safetyCar.stoppers} car${safetyCar.stoppers === 1 ? "" : "s"} stopped under it.`, basis: BASIS.sim });
    });
  }
  if (ourPace && paceTable.length > 1) {
    lessons.push({
      text: paceRank === 1 ? `Fastest car on corrected race pace (clean laps, fuel- and track-corrected), ${round2(paceTable[1].pace - ourPace.pace).toFixed(2)}s/lap clear of ${paceTable[1].team}.` : `P${paceRank} on corrected race pace, ${ourPace.gap.toFixed(2)}s/lap off ${paceTable[0].team}.`,
      basis: BASIS.sim,
    });
  }
  drivers.forEach((d) => {
    const worst = d.stintDeg.slice().sort((a, b) => b.deg - a.deg)[0];
    if (worst && worst.deg > 0.12) lessons.push({ text: `${lastName(d.name)}'s ${worst.compound} stint lost ~${worst.deg.toFixed(2)}s more each lap as it aged: a shorter stint or Conserve mode early would have helped.`, basis: BASIS.sim });
  });
  if (engineer) lessons.push({ text: `Race engineer raised ${engineer.alerts} call${engineer.alerts === 1 ? "" : "s"} (${engineer.critical} critical); ${engineer.applied} applied from the pit wall.`, basis: BASIS.sim });

  return {
    drivers,
    exchanges: keyExchanges,
    allExchanges: exchanges.length,
    safetyCar,
    paceTable: paceTable.slice(0, 11),
    paceRank,
    engineer,
    lessons,
    facts: [
      fact("Pace rank", paceRank ? `P${paceRank}` : "–", BASIS.sim),
      fact("Undercuts won/lost", `${keyExchanges.filter((x) => ["undercut-won", "overcut-won", "won-in-pits"].includes(x.kind)).length}/${keyExchanges.filter((x) => ["undercut-against", "undercut-failed", "lost-in-pits"].includes(x.kind)).length}`, BASIS.estimate),
    ],
    note: "Pace is the median of clean laps (no first lap, pit laps or neutralised laps), corrected for fuel and track evolution with the pace model's constants.",
  };
}

export { mean };
