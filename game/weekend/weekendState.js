/**
 * weekendState.js
 * ───────────────
 * The race weekend as an explicit session state machine.
 *
 * state.weekendProgress keeps every field older code reads (practiceComplete,
 * qualifyingComplete, grid, sprintComplete, raceComplete, isWet,
 * selectedStrategies, weekendContext, qualiSeed …) and adds:
 *
 *   format:   "standard" | "sprint"
 *   sessions: { [sessionId]: { status: "in_progress" | "completed", result?, skipped?, legacy? } }
 *   sprintGrid: the sprint's starting grid (from Sprint Qualifying only)
 *
 * Only started/finished sessions are stored. "upcoming" and "available" are
 * derived: the first unfinished session in running order is available once the
 * race window is open; everything after it is upcoming. That makes skipping or
 * repeating a session impossible by construction: startSession() refuses any
 * session that isn't the next one, and completeSession() refuses one that
 * isn't in progress.
 *
 * Saves from before this system carry only the legacy flags; sessionsFrom()
 * maps them onto sessions without losing the grid or results.
 */

import { weekendFormatFor, sessionsFor, WEEKEND_FORMATS, sessionDef } from "./regulations.js";

export const SESSION_STATUS = {
  UPCOMING: "upcoming",
  AVAILABLE: "available",
  IN_PROGRESS: "in_progress",
  COMPLETED: "completed",
};

const done = (rec) => rec?.status === SESSION_STATUS.COMPLETED;

/**
 * Stored sessions for a weekendProgress, upgrading a legacy save in memory.
 * Pure: never mutates `wp`.
 */
export function sessionsFrom(wp, format) {
  if (wp?.sessions && typeof wp.sessions === "object" && Object.keys(wp.sessions).length) return wp.sessions;
  const out = {};
  if (!wp) return out;
  const legacy = { status: SESSION_STATUS.COMPLETED, legacy: true };
  const ids = format.sessions.map((s) => s.id);
  if (wp.raceComplete) {
    ids.forEach((id) => { out[id] = { ...legacy }; });
    return out;
  }
  if (wp.practiceComplete || wp.qualifyingComplete) out.FP1 = { ...legacy, skipped: !wp.practiceComplete };
  if (wp.qualifyingComplete) {
    // Old weekends ran one qualifying that set both grids
    ids.filter((id) => sessionDef(id).kind === "practice").forEach((id) => { out[id] = out[id] || { ...legacy, skipped: true }; });
    out.Q = { ...legacy };
    if (format.id === "sprint") out.SQ = { ...legacy };
  }
  if (wp.sprintComplete && format.id === "sprint") out.SPRINT = { ...legacy };
  return out;
}

/** Create or return this round's weekendProgress, upgraded to the session model. */
export function ensureWeekend(appState, round) {
  if (!round) return null;
  const format = weekendFormatFor(round, appState);
  let wp = appState.weekendProgress;
  if (!wp || wp.round !== round.round) {
    wp = {
      round: round.round,
      practiceComplete: false,
      qualifyingComplete: false,
      grid: null,
      raceComplete: false,
      selectedStrategies: {},
      weekendContext: null,
    };
    appState.weekendProgress = wp;
  }
  if (wp.raceComplete === undefined) wp.raceComplete = false;
  if (!wp.selectedStrategies) wp.selectedStrategies = {};
  // A season setting change can't swap the format of a weekend already under way
  if (!wp.format || (!Object.keys(wp.sessions || {}).length && wp.format !== format.id)) wp.format = format.id;
  wp.sessions = { ...sessionsFrom(wp, WEEKEND_FORMATS[wp.format]) };
  if (wp.format === "sprint" && !wp.sprintGrid && done(wp.sessions.SQ) && wp.sessions.SQ.legacy) wp.sprintGrid = wp.grid;
  wp.version = 2;
  syncLegacyFlags(wp);
  return wp;
}

export function formatOf(wp) {
  return WEEKEND_FORMATS[wp?.format] || WEEKEND_FORMATS.standard;
}

/**
 * Sessions in running order with their status.
 * @param {object} wp weekendProgress
 * @param {{ raceWindowOpen: boolean, format?: object }} opts
 */
export function weekendSessions(wp, { raceWindowOpen, format = null } = {}) {
  const fmt = format || formatOf(wp);
  const stored = sessionsFrom(wp, fmt);
  let foundNext = false;
  return sessionsFor(fmt).map((s) => {
    const rec = stored[s.id];
    let status;
    if (done(rec)) status = SESSION_STATUS.COMPLETED;
    else if (!raceWindowOpen) status = SESSION_STATUS.UPCOMING;
    else if (!foundNext) {
      foundNext = true;
      status = rec?.status === SESSION_STATUS.IN_PROGRESS ? SESSION_STATUS.IN_PROGRESS : SESSION_STATUS.AVAILABLE;
    } else status = SESSION_STATUS.UPCOMING;
    return { ...s, status, record: rec || null };
  });
}

/** The session to run next (available or in progress), or null when the weekend is over / closed. */
export function currentSession(wp, opts) {
  return weekendSessions(wp, opts).find((s) => s.status === SESSION_STATUS.AVAILABLE || s.status === SESSION_STATUS.IN_PROGRESS) || null;
}

export function sessionRecord(wp, id) {
  return wp?.sessions?.[id] || null;
}

export function isSessionDone(wp, id) {
  return done(sessionsFrom(wp, formatOf(wp))[id]);
}

/**
 * Mark a session in progress. Refuses (returns false) unless it is the next
 * session of an open weekend. Re-starting one already in progress is a no-op
 * that returns true, so a page refresh can resume it.
 */
export function startSession(wp, id, { raceWindowOpen = true } = {}) {
  const next = currentSession(wp, { raceWindowOpen });
  if (!next || next.id !== id) return false;
  if (wp.sessions?.[id]?.status === SESSION_STATUS.IN_PROGRESS) return true;
  wp.sessions = { ...(wp.sessions || {}), [id]: { ...(wp.sessions?.[id] || {}), status: SESSION_STATUS.IN_PROGRESS, startedAt: Date.now() } };
  return true;
}

/** Save partial progress (stage results, live race inputs) on a session in progress. */
export function updateSession(wp, id, patch) {
  const rec = wp.sessions?.[id];
  if (!rec || rec.status !== SESSION_STATUS.IN_PROGRESS) return false;
  wp.sessions[id] = { ...rec, ...patch };
  return true;
}

/**
 * Finish a session: store its result and move the weekend on. Refuses unless
 * the session is in progress, so results can't be applied twice.
 */
export function completeSession(wp, id, result = null, extra = {}) {
  const rec = wp.sessions?.[id];
  if (!rec || rec.status !== SESSION_STATUS.IN_PROGRESS) return false;
  wp.sessions[id] = { ...rec, ...extra, status: SESSION_STATUS.COMPLETED, completedAt: Date.now(), result };
  syncLegacyFlags(wp);
  return true;
}

/**
 * Skip a practice session on purpose (the player chose not to run it).
 * Only practice can be skipped, and only when it is the next session.
 */
export function skipSession(wp, id, opts = {}) {
  if (sessionDef(id)?.kind !== "practice") return false;
  if (!startSession(wp, id, opts)) return false;
  return completeSession(wp, id, null, { skipped: true });
}

/** Parc fermé: the setup is frozen once the format's first competitive session has started. */
export function isParcFerme(wp) {
  const fmt = formatOf(wp);
  const stored = sessionsFrom(wp, fmt);
  const from = fmt.sessions.findIndex((s) => s.id === fmt.parcFermeFrom);
  return fmt.sessions.slice(from).some((s) => stored[s.id]?.status);
}

/** Keep the fields older modules read in step with the sessions. */
export function syncLegacyFlags(wp) {
  const s = wp.sessions || {};
  const fmt = formatOf(wp);
  wp.practiceComplete = fmt.sessions.some((x) => sessionDef(x.id).kind === "practice" && done(s[x.id]) && !s[x.id].skipped);
  wp.qualifyingComplete = done(s.Q);
  wp.sprintComplete = fmt.id === "sprint" ? done(s.SPRINT) : false;
  wp.raceComplete = done(s.RACE) || Boolean(wp.raceComplete);
  return wp;
}

/**
 * Summary used by the header, overview and older callers (utils/weekendModel.js
 * getSessionState wraps this).
 */
export function weekendSummary(wp, { raceWindowOpen, daysUntilRace = 0, format = null } = {}) {
  const sessions = weekendSessions(wp, { raceWindowOpen, format });
  const next = sessions.find((s) => s.status === SESSION_STATUS.AVAILABLE || s.status === SESSION_STATUS.IN_PROGRESS) || null;
  const raceDone = sessions.find((s) => s.id === "RACE")?.status === SESSION_STATUS.COMPLETED;
  const lastDone = [...sessions].reverse().find((s) => s.status === SESSION_STATUS.COMPLETED) || null;
  let current; let nextLabel;
  if (raceDone) { current = "Race complete"; nextLabel = "Simulate days to reach the next round"; }
  else if (!raceWindowOpen) { current = "Factory days"; nextLabel = `Track opens in ${daysUntilRace} day${daysUntilRace === 1 ? "" : "s"}`; }
  else if (next?.status === SESSION_STATUS.IN_PROGRESS) { current = `${next.short} in progress`; nextLabel = `${next.label} · ${next.day}`; }
  else { current = lastDone ? `${lastDone.short} complete` : "Track open"; nextLabel = next ? `${next.label} · ${next.day}` : "–"; }
  return { sessions, next, raceDone, current, nextLabel, parcFerme: isParcFerme(wp) };
}
