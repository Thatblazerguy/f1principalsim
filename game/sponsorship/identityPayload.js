/** The payload lib/identitySync.js sends to the sync_team_identity RPC (supabase/team_identity.sql). */
import { SPONSOR_SLOTS } from "../../data/sponsors.js";

/** Pure: the RPC payload for a career state. */
export function buildIdentityPayload(state) {
  const teams = [state.team, ...(state.aiTeams || [])].filter(Boolean);
  const contracts = [];
  for (const team of teams) {
    for (const s of SPONSOR_SLOTS) {
      const c = team.sponsorSlots?.[s.key];
      if (!c?.sponsorId) continue;
      contracts.push({
        contractId: c.contractId, sponsorId: c.sponsorId, team: team.name, isPlayer: team === state.team,
        tier: c.tier || s.tier, slotKey: s.key, startYear: c.startYear, endYear: c.endYear,
        annualValue: c.annualValue || 0, perRace: c.monthlyIncome || 0, signingBonus: c.signingBonus || 0,
        bonuses: c.bonuses || [],
      });
    }
  }
  const ended = (state.sponsorship?.history || []).filter((h) => h.contractId && h.sponsorId);
  const branding = teams.filter((t) => t.branding).map((t) => {
    const b = t.branding;
    return {
      team: t.name, isPlayer: t === state.team,
      colors: { primary: b.primary, secondary: b.secondary, accent: b.accent, tertiary: b.tertiary ?? null, presetId: b.presetId ?? null },
      livery: { pattern: b.pattern, zones: b.zones },
      kit: { style: b.kitStyle ?? "team", includeTitleInName: b.includeTitleInName },
      placements: b.placements || {},
      logo: { ...(b.logo || {}), nationality: b.nationality ?? null, principal: b.principal ?? null, sponsorLogoColors: b.logoColors || {} },
    };
  });
  const liveries = teams.flatMap((t) => (t.branding?.history || []).map((h) => ({ team: t.name, season: h.year, snapshot: h })));
  return { contracts, ended, branding, liveries };
}

