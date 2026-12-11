/**
 * nextAction.js
 * ─────────────
 * The one thing the player does next, read from the save. The fixed bottom
 * bar shows it as its single primary button.
 *
 * Nothing here decides the order of play: it reads the session state machine
 * (weekendState.js), the season clock (utils/seasonTimeline.js) and the
 * calendar, and names the step they already allow. Sprint weekends, skipped
 * sessions and legacy saves all come out right because weekendSessions()
 * handles them. Pure: never mutates the state it is given.
 *
 * Kinds:
 *   offseason   the season is over: open the offseason
 *   advance     factory days before the track opens: run the season clock to the weekend
 *   nextWeekend the Grand Prix is done: run the season clock to the next round
 *   session     move to the next session (practice / qualifying)
 *   strategy    the next session is a race: open its strategy room
 *   resume      a session is under way: go back to it
 *   here        the player is already on the next session: finish it there
 */

import { weekendSessions, SESSION_STATUS } from "./weekendState.js";
import { WEEKEND_FORMATS, weekendFormatFor } from "./regulations.js";
import { getDaysUntilRound } from "../../utils/seasonTimeline.js";

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Button text for moving to a session that hasn't started. */
function moveLabel(sess) {
  if (sess.id === "RACE") return "Continue to Race Strategy";
  if (sess.id === "SPRINT") return "Continue to Sprint Strategy";
  return `Move to ${sess.kind === "practice" ? sess.short : sess.label}`;
}

/**
 * @param {object} appState the game state
 * @param {{ screen?: string, view?: string|null, sessionId?: string|null }} [where]
 *   what the player is looking at, so a button never offers to go where they already are
 * @returns {{ kind: string, label: string, kicker: string, detail: string, sessionId?: string, disabled?: boolean }}
 */
export function resolveNextAction(appState, where = {}) {
  const season = appState?.season || {};
  const calendar = season.calendar || [];
  const totalRounds = Math.min(season.totalRounds || calendar.length || 24, calendar.length || 24);
  const roundNo = season.round || 1;

  if (roundNo > totalRounds) {
    return { kind: "offseason", label: "Continue to Offseason", kicker: "Season complete", detail: "Review the year and set up the next one" };
  }

  const round = calendar.find((r) => r.round === roundNo) || calendar[roundNo - 1] || null;
  const daysUntil = getDaysUntilRound(roundNo, season.currentDay);
  const roundName = round?.name || `Round ${roundNo}`;
  const wpAll = appState?.weekendProgress || null;

  // The Grand Prix just finished: the round has already moved on
  const lastDone = wpAll && wpAll.raceComplete && wpAll.round === roundNo - 1;
  if (daysUntil > 0) {
    const detail = `Round ${roundNo} · ${roundName} · in ${plural(daysUntil, "day")}`;
    return lastDone
      ? { kind: "nextWeekend", label: "Continue to Next Race Weekend", kicker: "Weekend complete", detail }
      : { kind: "advance", label: "Advance to Race Weekend", kicker: "Factory days", detail };
  }

  // Race window open: the weekend's own state machine says what's next
  const wp = wpAll && wpAll.round === roundNo ? wpAll : null;
  const format = (wp?.format && WEEKEND_FORMATS[wp.format]) || weekendFormatFor(round, appState);
  const sessions = weekendSessions(wp || {}, { raceWindowOpen: true, format });
  const next = sessions.find((s) => s.status === SESSION_STATUS.AVAILABLE || s.status === SESSION_STATUS.IN_PROGRESS) || null;

  if (!next) {
    // Every session done but the round hasn't rolled over (post-race processing pending)
    return { kind: "nextWeekend", label: "Continue to Next Race Weekend", kicker: "Weekend complete", detail: roundName };
  }

  const idx = sessions.indexOf(next);
  const prev = idx > 0 ? sessions[idx - 1] : null;
  const after = sessions[idx + 1] || null;
  const kicker = next.status === SESSION_STATUS.IN_PROGRESS
    ? `${next.short} in progress`
    : prev ? `${prev.short} ${prev.record?.skipped ? "skipped" : "complete"}` : `${format.id === "sprint" ? "Sprint weekend" : "Race weekend"} · track open`;
  const detail = `${next.label} · ${next.day}${after ? ` · then ${after.short}` : ""}`;

  const onIt = where.screen === "weekend" && where.view === "session" && where.sessionId === next.id;
  if (onIt) {
    const isRace = next.kind === "race" || next.kind === "sprint";
    const label = next.status === SESSION_STATUS.IN_PROGRESS
      ? `${next.short} under way`
      : isRace ? `Start the ${next.id === "SPRINT" ? "Sprint" : "Grand Prix"} to continue` : `Run ${next.short} to continue`;
    return { kind: "here", label, kicker, detail, sessionId: next.id, disabled: true };
  }
  if (next.status === SESSION_STATUS.IN_PROGRESS) {
    return { kind: "resume", label: `Resume ${next.kind === "practice" ? next.short : next.label}`, kicker, detail, sessionId: next.id };
  }
  const isRace = next.kind === "race" || next.kind === "sprint";
  return { kind: isRace ? "strategy" : "session", label: moveLabel(next), kicker, detail, sessionId: next.id };
}
