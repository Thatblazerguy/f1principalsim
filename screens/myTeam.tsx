import React from 'react';
import { state } from "../state.js";
import { ensureTeamState } from "../utils/teamState.js";
import { ensureFinanceState } from "../utils/financeSystem.js";
import { ensureSponsorship } from "../game/sponsorship/registry.js";
import { ensureBranding } from "../utils/teamBranding.js";
import { syncGame } from "../lib/supabaseApi.js";
import { mountLayout, pageTitle, pageSubtitle } from '../components/HubLayout.tsx';
import { MyTeamHQ } from '../components/myteam/MyTeamHQ.tsx';

export function renderMyTeam(root: HTMLElement, initialTab: any = 'overview') {
  ensureTeamState(state.team);
  if (!state.team) {
    mountLayout(root, 'myteam', <div>{pageTitle('My Team')}{pageSubtitle('Create a team first.')}</div>);
    return;
  }
  ensureFinanceState(state);
  ensureSponsorship(state);
  ensureBranding(state.team, { isPlayer: true });
  const openSponsors = async () => (await import('./sponsors.tsx')).renderSponsors(root);
  mountLayout(
    root,
    'myteam',
    <MyTeamHQ key={`${state.team.name}-${state.season?.year}`} appState={state} initialTab={initialTab} onPersist={async () => { await syncGame(); }} onOpenSponsors={openSponsors} />,
    () => renderMyTeam(root, initialTab),
  );
}
