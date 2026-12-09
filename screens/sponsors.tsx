import React from 'react';
import { state } from "../state.js";
import { ensureTeamState } from "../utils/teamState.js";
import { ensureSponsorship } from "../game/sponsorship/registry.js";
import { ensureBranding } from "../utils/teamBranding.js";
import { ensureFinanceState } from "../utils/financeSystem.js";
import { syncGame } from "../lib/supabaseApi.js";
import { mountLayout, pageTitle, pageSubtitle } from '../components/HubLayout.tsx';
import { CommercialHQ } from '../components/commercial/CommercialHQ.tsx';

export function renderSponsors(root, flashMessage = "") {
  ensureTeamState(state.team);
  if (!state.team) {
    const content = (<div><div style={{ marginBottom: '32px' }}>{pageTitle('Sponsors')}{pageSubtitle('Create a team first.')}</div></div>);
    mountLayout(root, 'sponsors', content);
    return;
  }

  if (!state.signedSponsors) state.signedSponsors = {};
  ensureFinanceState(state);
  ensureSponsorship(state);
  ensureBranding(state.team, { isPlayer: true });
  const openMyTeam = async () => (await import('./myTeam.tsx')).renderMyTeam(root, 'placements');

  mountLayout(
    root,
    'sponsors',
    <CommercialHQ appState={state} initialMessage={flashMessage} onPersist={async () => { await syncGame(); }} onOpenMyTeam={openMyTeam} />,
    () => renderSponsors(root),
  );
}
