/**
 * regulations.js
 * ──────────────
 * Sporting regulations in one place. Every engine and screen that needs a
 * points table, a session list, a knockout size or a tyre rule reads it from
 * here, so a rule change is a one-line edit.
 *
 * Modelled on the current Formula 1 sporting regulations:
 *  - Standard weekend: FP1, FP2 (Fri) · FP3, Qualifying (Sat) · Grand Prix (Sun)
 *  - Sprint weekend:   FP1, Sprint Qualifying (Fri) · Sprint, Qualifying (Sat) · Grand Prix (Sun)
 *  - Sprint grid comes only from Sprint Qualifying; the Grand Prix grid only
 *    from Grand Prix Qualifying.
 *  - Sprint ≈ 100 km, no mandatory stop, points to the top eight.
 *  - No fastest-lap point.
 */

export const REGULATIONS = {
  points: {
    grandPrix: [25, 18, 15, 12, 10, 8, 6, 4, 2, 1],
    sprint: [8, 7, 6, 5, 4, 3, 2, 1],
    /** Extra point for the fastest lap (top ten finishers). Off in the current rules. */
    fastestLap: { enabled: false, points: 1, mustFinishInside: 10 },
  },

  /** Knockout qualifying. Minutes per stage, and which tyres each stage allows. */
  qualifying: {
    grandPrix: {
      label: "Qualifying",
      stages: [
        { id: "Q1", minutes: 18, compounds: ["Soft", "Medium"] },
        { id: "Q2", minutes: 15, compounds: ["Soft", "Medium"] },
        { id: "Q3", minutes: 12, compounds: ["Soft"] },
      ],
      /** New soft sets available across the whole session (per driver). */
      softSets: 5,
      mediumSets: 2,
    },
    sprint: {
      label: "Sprint Qualifying",
      stages: [
        { id: "SQ1", minutes: 12, compounds: ["Medium"] },
        { id: "SQ2", minutes: 10, compounds: ["Medium"] },
        { id: "SQ3", minutes: 8, compounds: ["Soft"] },
      ],
      softSets: 2,
      mediumSets: 4,
      /** Every Sprint Qualifying run must start on a new set of the mandated compound. */
      requireNewSets: true,
    },
    /** Cars that reach the final stage. */
    finalStageCars: 10,
    /** A run: out lap (× lap time), flying lap, in lap (× lap time), then garage turnaround (minutes). */
    outLapFactor: 1.32,
    inLapFactor: 1.4,
    garageTurnaroundMin: 2,
    /** Chance a flying lap is deleted for track limits. */
    trackLimitsChance: 0.035,
    /** Car XP for completing each qualifying session. */
    carXp: { Q: 8, SQ: 4 },
  },

  practice: {
    minutes: 60,
    /** Car XP for completing each practice session (total matches the old single session). */
    carXp: { FP1: 2, FP2: 2, FP3: 1, sprintFP1: 5 },
  },

  sprint: {
    /** Sprint distance in km; laps = ceil(distance / lap length). */
    distanceKm: 100,
    /** Fallback when the lap length is unknown: share of Grand Prix laps. */
    fallbackShare: 1 / 3,
    minLaps: 8,
  },

  /** Track rubber: grip (0..1 of race-day peak) at the start of each session. */
  trackEvolution: {
    FP1: 0.86, FP2: 0.9, FP3: 0.93, SQ: 0.9, SPRINT: 0.95, Q: 0.92, RACE: 0.97,
    /** Seconds per lap lost at grip 0 relative to grip 1. */
    secondsAtZeroGrip: 9,
    /** Grip gained across one session (fraction of the gap to 1). */
    inSessionGain: 0.45,
    /** Qualifying rubbers in faster: many cars on soft tyres, all on push laps. */
    qualifyingGain: 0.75,
  },
};

/** Session catalogue: what each session is. `day` is the weekend day it runs. */
const SESSION_DEFS = {
  FP1: { id: "FP1", kind: "practice", label: "Free Practice 1", short: "FP1", evo: "FP1" },
  FP2: { id: "FP2", kind: "practice", label: "Free Practice 2", short: "FP2", evo: "FP2" },
  FP3: { id: "FP3", kind: "practice", label: "Free Practice 3", short: "FP3", evo: "FP3" },
  SQ: { id: "SQ", kind: "qualifying", label: "Sprint Qualifying", short: "SQ", evo: "SQ", format: "sprint" },
  SPRINT: { id: "SPRINT", kind: "sprint", label: "Sprint", short: "Sprint", evo: "SPRINT" },
  Q: { id: "Q", kind: "qualifying", label: "Qualifying", short: "Quali", evo: "Q", format: "grandPrix" },
  RACE: { id: "RACE", kind: "race", label: "Grand Prix", short: "Race", evo: "RACE" },
};

export const WEEKEND_FORMATS = {
  standard: {
    id: "standard",
    label: "Standard weekend",
    sessions: [
      { id: "FP1", day: "Friday" },
      { id: "FP2", day: "Friday" },
      { id: "FP3", day: "Saturday" },
      { id: "Q", day: "Saturday", gridFor: "RACE" },
      { id: "RACE", day: "Sunday" },
    ],
    /** Setup is frozen once this session starts. */
    parcFermeFrom: "Q",
  },
  sprint: {
    id: "sprint",
    label: "Sprint weekend",
    sessions: [
      { id: "FP1", day: "Friday" },
      { id: "SQ", day: "Friday", gridFor: "SPRINT" },
      { id: "SPRINT", day: "Saturday" },
      { id: "Q", day: "Saturday", gridFor: "RACE" },
      { id: "RACE", day: "Sunday" },
    ],
    parcFermeFrom: "SQ",
  },
};

export function sessionDef(id) {
  return SESSION_DEFS[id] || null;
}

/** Whether a calendar round runs the sprint format (calendar flag + season setting). */
export function isSprintRound(round, appState = null) {
  return Boolean(round?.sprint) && appState?.season?.rules?.sprints !== false;
}

export function weekendFormatFor(round, appState = null) {
  return isSprintRound(round, appState) ? WEEKEND_FORMATS.sprint : WEEKEND_FORMATS.standard;
}

/** Sessions for a format with their full definitions, in running order. */
export function sessionsFor(format) {
  return format.sessions.map((s, i) => ({ ...SESSION_DEFS[s.id], ...s, order: i }));
}

/**
 * Knockout sizes for a field. Final stage has `finalStageCars`; the cars
 * between are split evenly between the first two eliminations
 * (20 cars → 5 + 5 out; 22 cars → 6 + 6 out).
 */
export function knockoutPlan(fieldSize) {
  const final = Math.min(REGULATIONS.qualifying.finalStageCars, fieldSize);
  const out = Math.max(0, fieldSize - final);
  const firstOut = Math.ceil(out / 2);
  const secondOut = out - firstOut;
  return {
    fieldSize,
    /** Cars running in each stage. */
    running: [fieldSize, fieldSize - firstOut, final],
    /** Cars eliminated at the end of each stage. */
    eliminated: [firstOut, secondOut, 0],
  };
}

/** Sprint race distance in laps for a round. */
export function sprintLapsFor(round, lengthKm = null) {
  const { distanceKm, fallbackShare, minLaps } = REGULATIONS.sprint;
  if (Number.isFinite(lengthKm) && lengthKm > 0) return Math.max(minLaps, Math.ceil(distanceKm / lengthKm));
  return Math.max(minLaps, Math.round((round?.laps || 57) * fallbackShare));
}

/** Points for a classified position (1-based) in a race kind ("grandPrix" | "sprint"). */
export function pointsFor(kind, position) {
  const table = REGULATIONS.points[kind] || REGULATIONS.points.grandPrix;
  return table[position - 1] || 0;
}

/** Practice car XP for a session in a format. */
export function practiceXpFor(formatId, sessionId) {
  const xp = REGULATIONS.practice.carXp;
  if (formatId === "sprint" && sessionId === "FP1") return xp.sprintFP1;
  return xp[sessionId] ?? 0;
}

/** Track grip (0..1) at the start of a session. */
export function sessionGrip(sessionId) {
  const evo = REGULATIONS.trackEvolution;
  const key = SESSION_DEFS[sessionId]?.evo || sessionId;
  return evo[key] ?? 0.95;
}
