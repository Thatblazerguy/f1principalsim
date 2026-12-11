/*
 * Messages between the hub's bottom bar and the weekend screen.
 *
 *  - The weekend screen reports what it shows (view + session) and a signature
 *    of the session states, so the bar's next action never offers to go where
 *    the player already is and refreshes as sessions finish.
 *  - The bar asks the weekend screen to open a session: by event when the
 *    weekend is mounted, or as a pending request it picks up on mount.
 */

export const WEEKEND_STATE_EVENT = 'f1p:weekend-state';
export const WEEKEND_OPEN_EVENT = 'f1p:weekend-open';

export interface WeekendViewState { view: string | null; sessionId: string | null; sig: string }

let pending: string | null = null;

/** Open a session on the weekend screen; `mounted` says whether it is on screen now. */
export function requestWeekendSession(sessionId: string, mounted: boolean) {
  if (mounted) window.dispatchEvent(new CustomEvent(WEEKEND_OPEN_EVENT, { detail: { sessionId } }));
  else pending = sessionId;
}

/** The session the bar asked for before the weekend screen mounted (once). */
export function takePendingWeekendSession(): string | null {
  const id = pending;
  pending = null;
  return id;
}

export function publishWeekendState(s: WeekendViewState) {
  window.dispatchEvent(new CustomEvent(WEEKEND_STATE_EVENT, { detail: s }));
}
