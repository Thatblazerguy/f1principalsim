// Commercial department helpers for the Sponsors and My Team screens.
//
// Contracts live in team.sponsorSlots (tier slots, see data/sponsors.js) and
// are signed, renewed and released only through game/sponsorship/registry.js,
// which enforces one team per sponsor and one sponsor per category per team.
//
// Money rules:
//   - per-race income is paid every race weekend (processRaceFinance)
//   - win/podium clauses are paid with the race; constructors/points/title
//     clauses at season end (seasonRollover) — each ledgered on the contract
//   - signing bonus is paid once per brand, ever (state.signedSponsors)
//   - ending a deal early costs a quarter of its remaining value

import { SPONSOR_SLOTS, SLOT_BY_KEY, TIER_BY_ID, TIERS, findSponsor } from "../data/sponsors.js";
import { ensureFinanceState } from "./financeSystem.js";
import { ensureSponsorSlots } from "./sponsorDeals.js";
import {
  ensureSponsorship, teamStanding, quoteOffer, signSponsor, renewContract, remainingValue, terminationFee,
  projectRevenue, preferredSeasons,
} from "../game/sponsorship/registry.js";
import { bonusesPaidThisSeason, describeBonus } from "../game/sponsorship/bonuses.js";

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const r1 = (v) => Math.round((v || 0) * 10) / 10;

export const slotLabel = (key) => SLOT_BY_KEY[key]?.label || key;
export const tierLabel = (id) => TIER_BY_ID[id]?.label || id;
export { describeBonus };

export function getPortfolio(appState) {
  const team = appState.team;
  ensureSponsorSlots(team, appState);
  const year = appState.season?.year || 1;
  return SPONSOR_SLOTS.map((slot) => {
    const c = team.sponsorSlots[slot.key];
    const base = { key: slot.key, tier: slot.tier, label: slot.label, contract: null };
    if (!c) return base;
    const seasonsLeft = Math.max(0, (c.endYear ?? year) - year);
    return {
      ...base, contract: c,
      seasonsLeft,
      status: seasonsLeft === 0 ? "Final season" : seasonsLeft === 1 ? "Renewal due" : "Active",
      remainingValue: remainingValue(appState, c),
      terminationFee: terminationFee(appState, c),
      bonusesPaid: bonusesPaidThisSeason(c, year),
      objectivesOpen: (c.objectives || []).filter((o) => !o.complete && o.lastResult !== "Missed").length,
    };
  });
}

export function getCommercialOverview(appState) {
  const finance = ensureFinanceState(appState);
  ensureSponsorship(appState);
  const port = getPortfolio(appState);
  const active = port.filter((p) => p.contract);
  const perRace = r1(active.reduce((s, p) => s + (p.contract.monthlyIncome || 0), 0));
  const annual = r1(active.reduce((s, p) => s + (p.contract.annualValue || 0), 0));
  const contractValue = r1(active.reduce((s, p) => s + p.remainingValue, 0));
  const relAvg = active.length ? Math.round(active.reduce((s, p) => s + (p.contract.relationshipLevel ?? 0), 0) / active.length) : null;
  const prestigeAvg = active.length ? Math.round(active.reduce((s, p) => s + (p.contract.brandPrestige ?? 0), 0) / active.length) : null;
  const year = appState.season?.year || 1;
  const reports = (finance.raceReports || []).filter((r) => (r.season ?? year) === year);
  const last = reports[reports.length - 1]; const prev = reports[reports.length - 2];
  const flows = finance.cashFlow || [];
  return {
    cash: appState.team?.budget ?? 0,
    filled: active.length, slots: port.length,
    perRace, annual, contractValue, relAvg, prestigeAvg,
    reputation: finance.reputation, happiness: finance.sponsorHappiness,
    standing: teamStanding(appState, appState.team),
    incomeTrend: last && prev ? r1((last.sponsorIncome || 0) - (prev.sponsorIncome || 0)) : null,
    cashTrend: flows.length ? flows[flows.length - 1].net : null,
    racesRun: reports.length,
    bonusesPaid: r1(active.reduce((s, p) => s + p.bonusesPaid, 0)),
  };
}

export function getRevenueAnalytics(appState) {
  const finance = ensureFinanceState(appState);
  const year = appState.season?.year || 1;
  const reports = (finance.raceReports || []).filter((r) => (r.season ?? year) === year);
  const timeline = reports.map((r) => ({
    round: r.round, name: r.raceName,
    sponsor: (r.sponsorIncome || 0) + (r.sponsorBonusIncome || 0),
    other: Math.max(0, (r.raceIncome || 0) - (r.sponsorIncome || 0) - (r.sponsorBonusIncome || 0)) + (r.prizeMoney || 0) + (r.merchandiseSales || 0),
  }));
  const seasonSponsor = r1(timeline.reduce((s, t) => s + t.sponsor, 0));
  const seasonAll = r1(timeline.reduce((s, t) => s + t.sponsor + t.other, 0));
  const signed = Object.keys(appState.signedSponsors || {});
  const bonusLog = appState.sponsorBonusLog || {};
  const bonuses = r1(signed.reduce((s, id) => s + (bonusLog[id] ?? 0), 0));
  const port = getPortfolio(appState).filter((p) => p.contract);
  const byContract = port.map((p) => ({ key: p.key, tier: p.tier, label: p.label, name: p.contract.name, perRace: p.contract.monthlyIncome || 0, annual: p.contract.annualValue || 0, bonusesPaid: p.bonusesPaid, endYear: p.contract.endYear }))
    .sort((a, b) => b.annual - a.annual);
  const byTier = TIERS.map((t) => ({ tier: t.id, label: t.label, annual: r1(byContract.filter((c) => c.tier === t.id).reduce((s, c) => s + c.annual, 0)) }));
  const expiring = port.filter((p) => p.seasonsLeft === 0).sort((a, b) => b.contract.annualValue - a.contract.annualValue);
  return { timeline, seasonSponsor, seasonAll, bonuses, signedCount: signed.length, byContract, byTier, expiring, projection: projectRevenue(appState) };
}

export function getSponsorObjectives(appState) {
  const round = appState.season?.round || 1;
  const out = [];
  getPortfolio(appState).forEach((p) => (p.contract?.objectives || []).forEach((o) => out.push({
    ...o, sponsor: p.contract.name, slot: p.label,
    state: o.complete ? "Achieved" : o.lastResult === "Missed" ? "Missed" : round > o.deadline ? "Missed" : "Open",
    roundsLeft: Math.max(0, o.deadline - round),
  })));
  return out.sort((a, b) => (a.state === "Open" ? 0 : 1) - (b.state === "Open" ? 0 : 1) || a.deadline - b.deadline);
}

/** Portfolio milestones: progress tracking only, the game pays nothing for these. */
export function getMilestones(appState) {
  const ov = getCommercialOverview(appState);
  const port = getPortfolio(appState);
  const title = appState.team?.sponsorSlots?.title;
  const principals = port.filter((p) => p.tier === "principal" && p.contract).length;
  return [
    { id: "title", label: "Secure a title partner", progress: title ? 1 : 0, detail: title ? title.name : "Title slot vacant", done: !!title },
    { id: "principal", label: "Two principal sponsors", progress: principals / 2, detail: `${principals} of 2 signed`, done: principals >= 2 },
    { id: "fill", label: "Fill every slot", progress: ov.filled / ov.slots, detail: `${ov.filled} of ${ov.slots} slots signed`, done: ov.filled === ov.slots },
    { id: "rel", label: "Relationship at 70% or more", progress: Math.min(1, (ov.happiness || 0) / 70), detail: `Sponsor relationship ${ov.happiness}%`, done: ov.happiness >= 70 },
  ];
}

// ─── Negotiation ────────────────────────────────────────────────────────────
/**
 * Leverage = commercial standing against the brand's prestige. Asking above
 * the quote costs odds; a length more than one season from what the brand
 * wants costs a little more. A miss within 25 points of the odds brings a
 * counter-offer halfway; two rejections suspend talks until the next round.
 * Renewals change only value and length (no new signing bonus) and a
 * rejection costs 3 relationship.
 */
export function negotiationOdds(appState, sponsor, quote, terms, mode = "new") {
  const st = teamStanding(appState, appState.team);
  const prestige = sponsor.prestige ?? sponsor.brandPrestige ?? 70;
  const leverage = (st.score - prestige + 20) / 100;
  const pAnnual = quote.annualValue ? terms.annualValue / quote.annualValue - 1 : 0;
  const pBonus = mode === "new" && quote.signingBonus ? terms.signingBonus / quote.signingBonus - 1 : 0;
  const premium = mode === "new" ? pAnnual * 0.75 + pBonus * 0.25 : pAnnual;
  const want = quote.preferredSeasons ?? preferredSeasons(sponsor, quote.tier);
  const lenOff = Math.max(0, Math.abs(terms.seasons - want) - 1);
  const talks = appState.sponsorTalks?.[sponsor.id];
  const round = appState.season?.round || 1;
  const suspended = !!talks && talks.round === round && talks.rejections >= 2;
  const factors = [{ text: `Commercial standing ${st.score} against prestige ${prestige}`, effect: leverage >= 0 ? "for" : "against", value: Math.round(leverage * 60) }];
  if (premium > 0.001) factors.push({ text: `Asking ${Math.round(premium * 100)}% over their quote`, effect: "against", value: -Math.round(premium * 280) });
  else factors.push({ text: "At or below their quote", effect: "for", value: 0 });
  if (lenOff) factors.push({ text: `${terms.seasons} seasons; they want ${want}`, effect: "against", value: -lenOff * 8 });
  if (suspended) return { odds: 0, suspended: true, premium, factors: [...factors, { text: "Talks suspended after two rejections. They reopen next round.", effect: "against", value: 0 }] };
  const odds = premium <= 0.001 && !lenOff ? 97 : clamp(Math.round(80 + leverage * 60 - premium * 280 - lenOff * 8), 3, 97);
  return { odds, suspended: false, premium, factors };
}

/**
 * Propose terms. On acceptance a new deal goes through signSponsor (registry
 * rules apply) and a renewal through renewContract.
 * @param {{ sponsorId: string, tier: string, slotKey?: string|null, terms: {annualValue:number, signingBonus:number, seasons:number}, mode?: 'new'|'renew' }} p
 */
export function runNegotiation(appState, { sponsorId, tier, slotKey = null, terms, mode = "new" }, roll = Math.random()) {
  const sponsor = findSponsor(sponsorId) || { id: sponsorId, name: sponsorId, prestige: 70 };
  const team = appState.team;
  const quote = quoteOffer(appState, team, sponsor, tier, terms.seasons);
  const { odds, suspended } = negotiationOdds(appState, sponsor, quote, terms, mode);
  const round = appState.season?.round || 1;
  appState.sponsorTalks = appState.sponsorTalks || {};
  if (suspended) return { outcome: "suspended", message: `${sponsor.name} has suspended talks until next round.` };
  if (roll * 100 < odds) return acceptTerms(appState, { sponsor, tier, slotKey, terms, mode });
  const near = roll * 100 < odds + 25;
  if (near && (terms.annualValue > quote.annualValue || terms.signingBonus > quote.signingBonus)) {
    const mid = (a, b) => Math.round(((a + b) / 2) * 10) / 10;
    const counter = { annualValue: mid(quote.annualValue, terms.annualValue), signingBonus: mode === "new" ? mid(quote.signingBonus, terms.signingBonus) : 0, seasons: quote.preferredSeasons };
    return { outcome: "counter", counter, message: `${sponsor.name} came back with a counter-offer.` };
  }
  const t = appState.sponsorTalks[sponsor.id];
  const rejections = t && t.round === round ? t.rejections + 1 : 1;
  appState.sponsorTalks[sponsor.id] = { round, rejections };
  if (mode === "renew" && slotKey) {
    const c = team.sponsorSlots[slotKey];
    if (c) c.relationshipLevel = clamp((c.relationshipLevel ?? 60) - 3, 0, 100);
  }
  return rejections >= 2
    ? { outcome: "suspended", message: `${sponsor.name} rejected the offer again and suspended talks until next round.` }
    : { outcome: "rejected", message: `${sponsor.name} rejected the offer. One more rejection suspends talks this round.` };
}

/** Write agreed terms (also used to accept a counter-offer). */
export function acceptTerms(appState, { sponsor, tier, slotKey = null, terms, mode = "new" }) {
  const team = appState.team;
  if (mode === "renew") {
    const r = renewContract(appState, team, slotKey, { seasons: terms.seasons, annualValue: terms.annualValue });
    if (!r.ok) return { outcome: "error", message: r.error };
    return { outcome: "accepted", message: `${sponsor.name} renewed: $${r.contract.annualValue}M a season to the end of season ${r.contract.endYear}.` };
  }
  const res = signSponsor(appState, team, { sponsorId: sponsor.id, tier, slotKey, terms });
  if (!res.ok) return { outcome: "error", message: res.error };
  const c = res.contract;
  return {
    outcome: "accepted",
    message: `${sponsor.name} signed as ${tierLabel(c.tier)}: $${c.annualValue}M a season to season ${c.endYear}${res.paid ? `, $${res.paid}M signing bonus paid` : ", signing bonus already paid before"}${res.replaced?.fee ? `. Buy-out of $${res.replaced.fee}M for ${res.replaced.contract.name}` : ""}.`,
    contract: c,
  };
}
