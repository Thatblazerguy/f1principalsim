import { SPONSOR_SLOTS } from "../data/sponsors.js";
import { normalizeTeamSlots, ensureSponsorship, signSponsor, releaseContract } from "../game/sponsorship/registry.js";

/**
 * Sponsor offers are no longer a random shortlist: the marketplace reads the
 * whole registry (getSponsorMarket). Kept so older callers keep working; it
 * makes sure the registry exists and clears last season's "turned down" list.
 */
export function rotateSponsorOffers(appState) {
  ensureSponsorship(appState);
  appState.sponsorOffers = [];
}

/**
 * Normalise the team's slots to the tier layout and migrate the legacy single
 * `team.sponsor` field to the title slot.
 */
export function ensureSponsorSlots(team, appState = null) {
  if (!team) return;
  if (!team.sponsorSlots || typeof team.sponsorSlots !== "object") team.sponsorSlots = {};
  if (team.sponsor && !team.sponsorSlots.title && !Object.values(team.sponsorSlots).some(Boolean)) {
    team.sponsorSlots.title = team.sponsor;
  }
  normalizeTeamSlots(team, appState);
}

export function getTotalSponsorRaceBonus(team) {
  ensureSponsorSlots(team);
  return SPONSOR_SLOTS.reduce((sum, s) => sum + (team.sponsorSlots[s.key]?.monthlyIncome || 0), 0);
}

export function countActiveSponsorDeals(team) {
  ensureSponsorSlots(team);
  return SPONSOR_SLOTS.filter((slot) => team.sponsorSlots[slot.key]).length;
}

/**
 * Sign (sponsorId) or release (null) a slot through the registry, so the
 * one-team-per-sponsor rule always applies.
 * @returns {{ signingBonusPaid: number, cleared: boolean, error?: string, fee?: number }}
 */
export function assignSponsorToSlot(team, slotKey, sponsorId, _unused, appState) {
  ensureSponsorSlots(team, appState);
  if (!SPONSOR_SLOTS.some((s) => s.key === slotKey)) return { signingBonusPaid: 0, cleared: false, error: "Unknown slot." };
  if (!sponsorId) {
    const r = releaseContract(appState, team, slotKey, { reason: "terminated" });
    return { signingBonusPaid: 0, cleared: true, fee: r?.fee || 0 };
  }
  const res = signSponsor(appState, team, { sponsorId, slotKey });
  if (!res.ok) return { signingBonusPaid: 0, cleared: false, error: res.error };
  return { signingBonusPaid: res.paid || 0, cleared: false };
}
