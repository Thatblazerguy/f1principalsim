import React from 'react';
import { state } from "../state.js";
import { ensureTeamState, ensureAcademyState } from "../utils/teamState.js";
import { syncGame } from "../lib/supabaseApi.js";
import { mountLayout, pageTitle, pageSubtitle } from '../components/HubLayout.tsx';
import { DriverNumbersBoard } from '../components/numbers/DriverNumbersBoard.tsx';

/** Race numbers: the grid's permanent numbers and the player's picks (game/driverNumbers.js). */
export function renderDriverNumbers(root: HTMLElement) {
  ensureTeamState(state.team);
  if (!state.team) {
    mountLayout(root, 'numbers', <div>{pageTitle('Race numbers')}{pageSubtitle('Create a team first.')}</div>);
    return;
  }
  ensureAcademyState(state);
  mountLayout(root, 'numbers', <DriverNumbersBoard appState={state} onPersist={async () => { await syncGame(); }} />, () => renderDriverNumbers(root));
}
