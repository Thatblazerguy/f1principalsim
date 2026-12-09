/**
 * practiceSession.js
 * ──────────────────
 * A free practice session, lap by lap, on the shared pace model
 * (game/paceModel.js) so practice pace lines up with qualifying and the race.
 *
 * Every car runs a programme made of runs (out lap, timed laps, in lap, time
 * in the garage). A lap's time is the car's race-pace profile at that fuel
 * load and tyre age, plus the green-track penalty at that point of the
 * session, plus one-lap skill on push laps, plus lap noise and mistakes from
 * consistency. Each lap carries its start and end minute, so the screen can
 * replay the session and place cars on track from the simulation itself.
 *
 * Pure: reads state, never writes it. Side effects (car XP, setup-lab test
 * runs) are applied when the session is completed (weekendSessions.js).
 */

import { buildPaceProfile, expectedLapTime, gaussian, clamp, FUEL_EFFECT_FULL_TANK } from "../paceModel.js";
import { makeRng } from "../raceEvents.js";
import { makeSectorModel } from "./sectorModel.js";
import { gripAt, gripPenalty } from "./conditions.js";
import { REGULATIONS, sessionGrip } from "./regulations.js";
import { oneLapDelta } from "./qualifyingSession.js";

export const PRACTICE_PROGRAMMES = {
  quali: {
    id: "quali", label: "Qualifying simulation",
    brief: "Low fuel, new softs, push laps. Shows one-lap pace and the gap to the front.",
  },
  long: {
    id: "long", label: "Long-run simulation",
    brief: "Race fuel on the race tyre. Measures degradation and race pace.",
  },
  tyre: {
    id: "tyre", label: "Tyre evaluation",
    brief: "Short runs on every dry compound. Compares their pace and warm-up.",
  },
  setup: {
    id: "setup", label: "Setup experimentation",
    brief: "Back-to-back setup test runs. Each run feeds the setup model and driver feedback.",
  },
};

const install = (compound = "Medium") => ({ compound, laps: 2, fuel: 0.5, push: false, kind: "install" });

/** Runs for a programme. `longCompound` is the race tyre for the long run. */
function runsFor(programme, { isWet, longCompound = "Medium", rng }) {
  if (isWet) {
    return [install("Intermediate"), { compound: "Intermediate", laps: 5, fuel: 0.4, push: true, kind: "push" }, { compound: "Intermediate", laps: 6, fuel: 0.6, push: false, kind: "long" }];
  }
  switch (programme) {
    case "quali":
      return [install(), { compound: "Soft", laps: 2, fuel: 0.08, push: true, kind: "push" }, { compound: "Soft", laps: 2, fuel: 0.08, push: true, kind: "push" }, { compound: "Soft", laps: 2, fuel: 0.1, push: true, kind: "push" }];
    case "long":
      return [install(), { compound: longCompound, laps: 11 + Math.floor(rng() * 4), fuel: 0.8, push: false, kind: "long" }, { compound: "Soft", laps: 2, fuel: 0.15, push: true, kind: "push" }];
    case "tyre":
      return [{ compound: "Soft", laps: 4, fuel: 0.45, push: false, kind: "tyre" }, { compound: "Medium", laps: 5, fuel: 0.45, push: false, kind: "tyre" }, { compound: "Hard", laps: 5, fuel: 0.45, push: false, kind: "tyre" }];
    case "setup":
      return [1, 2, 3, 4].map(() => ({ compound: "Medium", laps: 3, fuel: 0.45, push: false, kind: "setup" }));
    case "mixed": // AI Friday afternoon: qualifying runs, then a long run
    default:
      return [{ compound: "Soft", laps: 2, fuel: 0.1, push: true, kind: "push" }, { compound: "Soft", laps: 2, fuel: 0.1, push: true, kind: "push" }, { compound: longCompound, laps: 10 + Math.floor(rng() * 4), fuel: 0.8, push: false, kind: "long" }];
  }
}

/** What AI teams run in each session. */
function aiProgramme(sessionId, formatId, rng) {
  if (formatId === "sprint") return rng() < 0.5 ? "mixed" : rng() < 0.5 ? "quali" : "long";
  if (sessionId === "FP1") return rng() < 0.5 ? "setup" : "tyre";
  if (sessionId === "FP2") return "mixed";
  return "quali";
}

/** Linear fit slope of y over x. */
function slope(ys) {
  const n = ys.length;
  if (n < 3) return null;
  const mx = (n - 1) / 2;
  const my = ys.reduce((s, v) => s + v, 0) / n;
  let num = 0; let den = 0;
  ys.forEach((y, i) => { num += (i - mx) * (y - my); den += (i - mx) ** 2; });
  return den ? num / den : null;
}
const stdev = (xs) => {
  if (xs.length < 2) return null;
  const m = xs.reduce((s, v) => s + v, 0) / xs.length;
  return Math.sqrt(xs.reduce((s, v) => s + (v - m) ** 2, 0) / (xs.length - 1));
};

/**
 * @param {object} p
 * @param {Array}  p.teams           all teams (player first, flagged isPlayerTeam)
 * @param {object} p.track           calendar round
 * @param {string} p.sessionId       FP1 | FP2 | FP3
 * @param {string} p.formatId        standard | sprint
 * @param {object} p.weekendContext  per-driver setup/form
 * @param {boolean} p.isWet
 * @param {number} p.seed
 * @param {object} p.programmes      player driver name → programme id
 * @param {object} p.appState
 */
export function simulatePracticeSession({ teams, track, sessionId, formatId = "standard", weekendContext = null, isWet = false, seed = 1, programmes = {}, appState = null }) {
  const rng = makeRng(`${seed}:${sessionId}`);
  const sectorRng = makeRng(`${seed}:${sessionId}:sectors`);
  const minutes = REGULATIONS.practice.minutes;
  const totalLaps = track.laps || 57;
  const grip0 = sessionGrip(sessionId);
  const sectors = makeSectorModel(track, teams);
  const fuelPerLap = FUEL_EFFECT_FULL_TANK / totalLaps;

  const drivers = teams.flatMap((team) => team.drivers.map((driver) => {
    const isPlayer = Boolean(team.isPlayerTeam);
    const profile = buildPaceProfile({ team, driver, track, isWet, weekendContext, appState });
    const programme = isPlayer && programmes[driver.name] ? programmes[driver.name] : aiProgramme(sessionId, formatId, rng);
    const longCompound = rng() < 0.6 ? "Medium" : "Hard";
    const runs = runsFor(programme, { isWet, longCompound, rng });
    const skill = oneLapDelta(profile, driver, team);
    const laps = [];
    let t = 2 + rng() * 12; // first car out a couple of minutes in, the rest over the first quarter hour
    let tyreAge = 0;
    let setNo = 0;
    for (const run of runs) {
      if (t > minutes - 4) break;
      setNo += 1;
      // New set for every run, except back-to-back setup runs on the same set
      if (!(run.kind === "setup" && setNo > 1)) tyreAge = 0;
      let fuel = run.fuel;
      const lapTimeAt = (minute, push) => {
        const g = gripAt(grip0, minute / minutes);
        const base = expectedLapTime(profile, { compound: run.compound, tyreAge, lap: totalLaps, totalLaps, fuelFrac: fuel });
        let lap = base + gripPenalty(g) + (push ? skill : 0.45);
        lap += clamp(gaussian(rng) * profile.noiseSigma * (push ? 0.75 : 1), -2.5 * profile.noiseSigma, 2.5 * profile.noiseSigma);
        return lap;
      };
      // Out lap
      const outTime = lapTimeAt(t, false) * REGULATIONS.qualifying.outLapFactor;
      laps.push({ kind: "out", start: t, end: t + outTime / 60, time: null, compound: run.compound, tyreAge, timed: false });
      t += outTime / 60;
      tyreAge += 0.5;
      for (let i = 0; i < run.laps; i++) {
        if (t > minutes) break;
        // Quali-sim runs: push, cool-down, push. Every other lap of a 2-lap run is a cool-down lap.
        const cool = run.push && run.laps === 2 && i === 1 && run.kind === "push" && rng() < 0.35;
        let time = lapTimeAt(t, run.push && !cool) + (cool ? 6 : 0);
        let valid = !cool;
        let mistake = false;
        if (rng() < profile.mistakeChance * (run.push ? 3 : 1.5)) {
          time += 0.7 + rng() * 2.2;
          mistake = true;
          if (run.push && rng() < 0.5) valid = false; // track limits
        }
        const split = sectors.split(time, team, sectorRng);
        laps.push({ kind: cool ? "cool" : run.kind, start: t, end: t + time / 60, time, sectors: split, compound: run.compound, tyreAge, fuel, timed: true, valid, mistake, set: setNo });
        t += time / 60;
        tyreAge += 1;
        fuel = Math.max(0.02, fuel - 1 / totalLaps);
      }
      // In lap and garage time (the chequered flag ends the session wherever the car is)
      if (t < minutes) {
        const inTime = lapTimeAt(t, false) * REGULATIONS.qualifying.inLapFactor;
        laps.push({ kind: "in", start: t, end: t + inTime / 60, time: null, compound: run.compound, tyreAge, timed: false });
        t += inTime / 60 + 4 + rng() * 7;
      }
    }

    const timed = laps.filter((l) => l.timed && l.valid && l.end <= minutes);
    const best = timed.reduce((b, l) => (!b || l.time < b.time ? l : b), null);
    const bestSectors = [0, 1, 2].map((k) => timed.reduce((m, l) => Math.min(m, l.sectors[k]), Infinity));
    const longLaps = laps.filter((l) => l.kind === "long" && l.timed && l.end <= minutes && !l.mistake);
    // Fuel- and track-corrected long-run pace and degradation (s/lap)
    const pen0 = longLaps.length ? gripPenalty(gripAt(grip0, longLaps[0].start / minutes)) : 0;
    const corrected = longLaps.map((l, i) => l.time + i * fuelPerLap + (pen0 - gripPenalty(gripAt(grip0, l.start / minutes))));
    const deg = slope(corrected);
    const compoundBests = {};
    timed.forEach((l) => { if (!compoundBests[l.compound] || l.time < compoundBests[l.compound]) compoundBests[l.compound] = l.time; });
    return {
      name: driver.name,
      teamName: team.name,
      isPlayer,
      programme,
      laps,
      lapCount: laps.filter((l) => l.timed && l.end <= minutes).length,
      best: best?.time ?? null,
      bestCompound: best?.compound ?? null,
      bestSectors: bestSectors.map((v) => (Number.isFinite(v) ? v : null)),
      longRun: longLaps.length >= 4 ? {
        laps: longLaps.length,
        compound: longLaps[0].compound,
        avg: longLaps.reduce((s, l) => s + l.time, 0) / longLaps.length,
        deg,
        consistency: stdev(corrected.map((v, i) => v - (deg ?? 0) * i)),
      } : null,
      compoundBests,
      setupRuns: programme === "setup" ? runs.length : programme === "long" || programme === "tyre" ? 1 : 0,
    };
  }));

  return {
    sessionId,
    minutes,
    isWet,
    gripStart: grip0,
    gripEnd: gripAt(grip0, 1),
    sectorTypes: sectors.types,
    drivers,
  };
}

/** Classification at a point in the session (minute), fastest valid lap first. */
export function practiceStandings(result, minute = Infinity) {
  const rows = result.drivers.map((d) => {
    const doneLaps = d.laps.filter((l) => l.end <= minute);
    const timed = doneLaps.filter((l) => l.timed);
    const valid = timed.filter((l) => l.valid);
    const best = valid.reduce((b, l) => (!b || l.time < b.time ? l : b), null);
    const last = timed[timed.length - 1] || null;
    const live = d.laps.find((l) => l.start <= minute && l.end > minute) || null;
    return {
      name: d.name, teamName: d.teamName, isPlayer: d.isPlayer, programme: d.programme,
      best: best?.time ?? null, bestCompound: best?.compound ?? null,
      last: last?.time ?? null, lastValid: last ? last.valid : true,
      laps: timed.length,
      compound: live?.compound ?? last?.compound ?? null,
      status: !live ? "Garage" : live.kind === "out" ? "Out lap" : live.kind === "in" ? "In lap" : live.kind === "cool" ? "Cool-down" : live.kind === "long" ? "Long run" : "Flying lap",
      progress: live ? (minute - live.start) / Math.max(1e-6, live.end - live.start) : null,
      bestSectors: [0, 1, 2].map((k) => valid.reduce((m, l) => Math.min(m, l.sectors[k]), Infinity)).map((v) => (Number.isFinite(v) ? v : null)),
    };
  });
  rows.sort((a, b) => (a.best == null) - (b.best == null) || (a.best ?? 0) - (b.best ?? 0) || b.laps - a.laps);
  const leader = rows[0]?.best ?? null;
  rows.forEach((r, i) => {
    r.pos = i + 1;
    r.gap = r.best != null && leader != null ? r.best - leader : null;
  });
  return rows;
}

/** Compact result kept in the save (laps only for the player's drivers). */
export function compactPractice(result) {
  const rows = practiceStandings(result);
  return {
    sessionId: result.sessionId,
    isWet: result.isWet,
    gripStart: result.gripStart,
    gripEnd: result.gripEnd,
    sectorTypes: result.sectorTypes,
    classification: rows.map((r) => {
      const d = result.drivers.find((x) => x.name === r.name);
      return {
        pos: r.pos, name: r.name, teamName: r.teamName, isPlayer: r.isPlayer, programme: r.programme,
        best: r.best, bestCompound: r.bestCompound, laps: r.laps, gap: r.gap,
        bestSectors: d.bestSectors, longRun: d.longRun, compoundBests: d.compoundBests,
        lapTrace: d.isPlayer ? d.laps.filter((l) => l.timed && l.end <= result.minutes).map((l) => ({ t: +l.time.toFixed(3), c: l.compound, k: l.kind, v: l.valid, s: l.sectors.map((x) => +x.toFixed(3)) })) : undefined,
      };
    }),
  };
}
