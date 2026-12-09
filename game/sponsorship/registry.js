/**
 * Sponsor registry and allocation engine.
 *
 * Every team (player and AI) holds its contracts in `team.sponsorSlots[slotKey]`,
 * the same objects finance pays from. `state.sponsorship.index` reserves each
 * sponsor for exactly one team: { [sponsorId]: { team, slotKey, contractId, tier, endYear } }.
 *
 * Rules enforced here (not in the UI):
 *   - A sponsor holds at most one active contract in the championship.
 *   - A team holds at most one sponsor per exclusivity group (one airline, one bank, ...).
 *   - A sponsor only funds tiers up to its own ceiling, and top brands need a
 *     minimum commercial standing.
 *   - signSponsor() checks and writes in one synchronous step, so two teams can
 *     never sign the same brand: whoever signs first reserves it.
 *
 * The index can always be rebuilt from the teams (ensureSponsorship), which is
 * what keeps saves consistent after load: duplicates from older saves are
 * resolved in favour of the player, then the earlier AI team.
 */

import {
  TIERS, TIER_BY_ID, SPONSOR_SLOTS, SLOT_BY_KEY, LEGACY_SLOT_MAP, SPONSOR_CATALOG, INDUSTRIES,
  findSponsor, canonicalSponsorId,
} from "../../data/sponsors.js";
import { hydrateSponsorContract, ensureFinanceState, getDriverCommercialValue } from "../../utils/financeSystem.js";

const r1 = (v) => Math.round((v || 0) * 10) / 10;
const r2 = (v) => Math.round((v || 0) * 100) / 100;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const hash = (s) => [...String(s)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);

export const allTeams = (state) => [state.team, ...(state.aiTeams || [])].filter(Boolean);
const findTeam = (state, name) => allTeams(state).find((t) => t.name === name) || null;
const yearOf = (state) => state.season?.year || 1;
const roundsOf = (state) => state.season?.totalRounds || state.season?.calendar?.length || 24;
const isPlayer = (state, team) => !!team && team === state.team;

/** AI teams lean towards brands like these; the engine still decides. */
const AI_AFFINITY = {
  Ferrari: ["shell", "hp", "santander", "ray-ban", "puma", "unicredit"],
  Mercedes: ["petronas", "microsoft", "adidas", "tommy-hilfiger", "ups", "ineos"],
  McLaren: ["mastercard", "google", "dell", "castrol", "deloitte", "monster-energy"],
  "Red Bull Racing": ["oracle", "mobil-1", "bybit", "tag-heuer", "red-bull", "puma"],
  "Aston Martin": ["aramco", "salesforce", "standard-chartered", "glenfiddich", "booking"],
  Alpine: ["bp", "microsoft", "castore", "orbit-games", "mastercard"],
  Williams: ["atlassian", "santander", "dura", "puma", "kestrel-aero"],
  "Racing Bulls": ["red-bull", "visa", "hugo-boss", "orange"],
  Haas: ["totalenergies", "maersk", "asus", "uber"],
  Audi: ["revolut", "adidas", "bosch", "allianz"],
  Cadillac: ["att", "verizon", "fedex", "delta", "american-express"],
};

// ─── Registry state ─────────────────────────────────────────────────────────
function registry(state) {
  if (!state.sponsorship || typeof state.sponsorship !== "object") state.sponsorship = {};
  const reg = state.sponsorship;
  reg.v = 1;
  if (!reg.index || typeof reg.index !== "object") reg.index = {};
  if (!Array.isArray(reg.history)) reg.history = [];
  if (!reg.declined || typeof reg.declined !== "object") reg.declined = {};
  if (!reg.lastPositions || typeof reg.lastPositions !== "object") reg.lastPositions = {};
  if (!Array.isArray(reg.log)) reg.log = [];
  reg.seq = reg.seq || 0;
  return reg;
}
const nextId = (state) => { const reg = registry(state); reg.seq += 1; return `C${yearOf(state)}-${reg.seq}`; };
const log = (state, text) => { const reg = registry(state); reg.log.unshift({ year: yearOf(state), round: state.season?.round || 1, text }); reg.log = reg.log.slice(0, 80); };

// ─── Slot normalisation (cheap; safe to call often) ─────────────────────────
/**
 * Bring a team's slots to the tier layout. Older five-slot saves are moved
 * slot by slot (LEGACY_SLOT_MAP) and their contracts keep paying what they paid.
 */
export function normalizeTeamSlots(team, state = null) {
  if (!team) return team;
  if (!team.sponsorSlots || typeof team.sponsorSlots !== "object") team.sponsorSlots = {};
  const slots = team.sponsorSlots;
  const year = state ? yearOf(state) : 1;
  const rounds = state ? roundsOf(state) : 24;
  for (const [oldKey, newKey] of Object.entries(LEGACY_SLOT_MAP)) {
    if (oldKey === newKey || !(oldKey in slots)) continue;
    const c = slots[oldKey];
    delete slots[oldKey];
    if (c && !slots[newKey]) slots[newKey] = c;
  }
  for (const key of Object.keys(slots)) if (!SLOT_BY_KEY[key]) delete slots[key];
  for (const s of SPONSOR_SLOTS) {
    if (!(s.key in slots)) { slots[s.key] = null; continue; }
    const c = slots[s.key];
    if (!c) continue;
    const sponsorId = canonicalSponsorId(c.sponsorId || c.id);
    const cat = findSponsor(sponsorId);
    c.sponsorId = sponsorId;
    c.id = sponsorId;
    if (cat) {
      if (c.name && c.name !== cat.name && !c.legacyName) c.legacyName = c.name;
      c.name = cat.name; c.industry = cat.industry; c.group = cat.group; c.fictional = cat.fictional;
    }
    c.group = c.group || `legacy-${sponsorId}`;
    c.tier = s.tier;
    c.slotKey = s.key;
    c.teamName = team.name;
    c.status = "active";
    if (!c.contractId) c.contractId = `L-${team.name}-${s.key}`;
    if (c.monthlyIncome == null) c.monthlyIncome = c.fee || 0;
    // Year-based fields need the season; without state (ensureTeamState) they wait for ensureSponsorship.
    if (state) {
      if (c.startYear == null) c.startYear = year;
      if (c.endYear == null) c.endYear = year;
      if (c.seasons == null) c.seasons = c.endYear - c.startYear + 1;
      if (c.annualValue == null) c.annualValue = r1(c.monthlyIncome * rounds);
    }
    if (!Array.isArray(c.bonuses)) { c.bonuses = []; c.legacyPayout = true; }
    if (c.exclusive == null) c.exclusive = true;
  }
  team.sponsor = slots.title ?? null;
  return team;
}

export const activeContracts = (team) => SPONSOR_SLOTS.map((s) => team?.sponsorSlots?.[s.key]).filter(Boolean);

/**
 * Normalise every team, rebuild the reservation index and resolve conflicts.
 * Seeds AI sponsors the first time a career has none.
 * @returns {{ conflicts: Array<{sponsorId: string, kept: string, dropped: string}> }}
 */
export function ensureSponsorship(state, { rng = Math.random, seedAi = true } = {}) {
  const reg = registry(state);
  const teams = allTeams(state);
  teams.forEach((t) => normalizeTeamSlots(t, state));
  const conflicts = rebuildIndex(state);
  if (seedAi && state.team && (state.aiTeams || []).length && !reg.aiSeededYear) {
    const anyAi = (state.aiTeams || []).some((t) => activeContracts(t).length);
    if (!anyAi) runAiSponsorMarket(state, rng);
    reg.aiSeededYear = yearOf(state);
  }
  return { conflicts };
}

function rebuildIndex(state) {
  const reg = registry(state);
  const index = {};
  const conflicts = [];
  for (const team of allTeams(state)) {
    const groups = new Map();
    for (const s of SPONSOR_SLOTS) {
      const c = team.sponsorSlots?.[s.key];
      if (!c) continue;
      const holder = index[c.sponsorId];
      const groupHolder = groups.get(c.group);
      if (holder || groupHolder) {
        conflicts.push({ sponsorId: c.sponsorId, kept: holder ? holder.team : team.name, dropped: team.name, reason: holder ? "duplicate sponsor" : "category clash" });
        reg.history.push({ ...summary(c), endedYear: yearOf(state), reason: holder ? "Void: already contracted elsewhere" : "Void: category clash" });
        team.sponsorSlots[s.key] = null;
        continue;
      }
      index[c.sponsorId] = { team: team.name, slotKey: s.key, contractId: c.contractId, tier: c.tier, endYear: c.endYear };
      groups.set(c.group, c.sponsorId);
    }
    team.sponsor = team.sponsorSlots?.title ?? null;
  }
  reg.index = index;
  return conflicts;
}

const summary = (c) => ({
  contractId: c.contractId, sponsorId: c.sponsorId, name: c.name, team: c.teamName, tier: c.tier, slotKey: c.slotKey,
  startYear: c.startYear, endYear: c.endYear, annualValue: c.annualValue, perRace: c.monthlyIncome,
});

// ─── Standing and pricing ───────────────────────────────────────────────────
/** Constructors' order now: by points once a race is run, otherwise by car pace. */
export function constructorsOrder(state) {
  const table = state.standings?.teams || {};
  const pts = (n) => { const v = table[n]; return typeof v === "number" ? v : Number(v?.points) || 0; };
  const teams = allTeams(state);
  const anyPoints = teams.some((t) => pts(t.name) > 0);
  return [...teams].sort((a, b) => (anyPoints ? pts(b.name) - pts(a.name) : 0) || (b.carPerformance || 0) - (a.carPerformance || 0)).map((t) => t.name);
}

/**
 * Commercial standing 0–100: reputation, championship position, last
 * season's position and driver popularity.
 */
export function teamStanding(state, team) {
  const order = constructorsOrder(state);
  const n = Math.max(2, order.length);
  const position = Math.max(1, order.indexOf(team.name) + 1);
  const prevPosition = registry(state).lastPositions[team.name] || position;
  const reputation = isPlayer(state, team)
    ? ensureFinanceState(state).reputation
    : clamp(Math.round(42 + ((team.carPerformance || 80) - 78) * 3.2), 25, 96);
  const drivers = (team.drivers || []).filter(Boolean);
  const popularity = drivers.length ? Math.round(drivers.reduce((s, d) => s + getDriverCommercialValue(d).popularity, 0) / drivers.length) : 55;
  const posScore = (100 * (n - position)) / (n - 1);
  const prevScore = (100 * (n - Math.min(prevPosition, n))) / (n - 1);
  const score = Math.round(clamp(reputation * 0.35 + posScore * 0.3 + prevScore * 0.15 + popularity * 0.2, 0, 100));
  return { score, reputation, position, prevPosition, popularity, teams: n };
}

const tierRank = (id) => TIER_BY_ID[id]?.rank ?? 9;
export const preferredSeasons = (sponsor, tierId) => clamp(({ title: 3, principal: 2, official: 2, technical: 2, associate: 1 }[tierId] || 2) + (hash(sponsor.id) % 3 === 0 ? 1 : 0) - (sponsor.scale === "emerging" ? 1 : 0), 1, 4);
export const requiredStanding = (sponsor, tierId) => clamp(Math.round(sponsor.prestige - 38 - tierRank(tierId) * 8), 0, 80);

/**
 * Whether a brand will sponsor this team at this tier, and why not.
 * @returns {{ ok: boolean, reason?: string, code?: string }}
 */
export function sponsorInterest(state, team, sponsor, tierId, { standing = null, ignoreSlot = null } = {}) {
  const reg = registry(state);
  const tier = TIER_BY_ID[tierId];
  if (!tier || !sponsor) return { ok: false, code: "unknown", reason: "Unknown sponsor or tier." };
  const held = reg.index[sponsor.id];
  if (held && !(held.team === team.name && held.slotKey === ignoreSlot)) {
    return held.team === team.name
      ? { ok: false, code: "own", reason: `Already your ${TIER_BY_ID[held.tier]?.label || "partner"}.` }
      : { ok: false, code: "reserved", reason: `Contracted to ${held.team} until the end of season ${held.endYear}.` };
  }
  if (tier.rank < tierRank(sponsor.maxTier)) return { ok: false, code: "ceiling", reason: `${sponsor.name} funds up to ${TIER_BY_ID[sponsor.maxTier].label} level.` };
  if (tier.industries && !tier.industries.includes(sponsor.industry)) return { ok: false, code: "industry", reason: `Technical partners come from engineering, energy and technology firms.` };
  const clash = activeContracts(team).find((c) => c.group === sponsor.group && c.slotKey !== ignoreSlot);
  if (clash) return { ok: false, code: "clash", reason: `Clashes with ${clash.name}: one ${sponsor.industry.toLowerCase()} partner per category.` };
  if (isPlayer(state, team) && reg.declined[sponsor.id] === yearOf(state)) return { ok: false, code: "declined", reason: "You turned this offer down this season." };
  const need = requiredStanding(sponsor, tierId);
  const st = standing || teamStanding(state, team);
  if (st.score < need) return { ok: false, code: "standing", reason: `Needs commercial standing ${need} (team is ${st.score}).` };
  return { ok: true };
}

function bonusClauses(tier, annual, st) {
  const target = clamp(st.position - 1, 1, 10);
  const all = {
    constructors: { id: "constructors", target, amount: r1(annual * 0.12) },
    win: { id: "win", amount: r2(annual * 0.018) },
    podium: { id: "podium", amount: r2(annual * 0.007) },
    driversTitle: { id: "driversTitle", amount: r1(annual * 0.2) },
    points: { id: "points", target: Math.max(10, Math.round((st.teams - st.position + 1) * 22 / 10) * 10), amount: r1(annual * 0.05) },
  };
  return tier.bonusKinds.map((k) => all[k]);
}

/**
 * What a brand pays this team at a tier for a number of seasons.
 * Longer deals pay a little less per year but a larger signing bonus.
 */
export function quoteOffer(state, team, sponsor, tierId, seasons = null, { standing = null } = {}) {
  const tier = TIER_BY_ID[tierId];
  const st = standing || teamStanding(state, team);
  const len = clamp(Math.round(seasons || preferredSeasons(sponsor, tierId)), 1, 4);
  const prestigeF = 0.72 + (sponsor.prestige - 50) / 95;
  const teamF = 0.62 + (st.score / 100) * 0.8;
  const industryF = INDUSTRIES[sponsor.industry]?.value ?? 1;
  const lengthF = [1.06, 1.0, 0.96, 0.93][len - 1];
  const jitter = 0.94 + (hash(`${sponsor.id}:${team.name}:${yearOf(state)}`) % 13) / 100;
  const annual = r1(tier.base * prestigeF * teamF * industryF * lengthF * jitter);
  const rounds = roundsOf(state);
  return {
    sponsorId: sponsor.id, name: sponsor.name, tier: tierId, seasons: len,
    annualValue: annual,
    perRace: r2(annual / rounds),
    signingBonus: r1(annual * (0.08 + 0.03 * (len - 1))),
    bonuses: bonusClauses(tier, annual, st),
    totalValue: r1(annual * len + annual * (0.08 + 0.03 * (len - 1))),
    preferredSeasons: preferredSeasons(sponsor, tierId),
    requiredStanding: requiredStanding(sponsor, tierId),
  };
}

// ─── Contracts ──────────────────────────────────────────────────────────────
const firstFreeSlot = (team, tierId) => SPONSOR_SLOTS.find((s) => s.tier === tierId && !team.sponsorSlots?.[s.key])?.key || null;

function buildContract(state, team, sponsor, slotKey, q) {
  const year = yearOf(state);
  const base = {
    contractId: nextId(state), sponsorId: sponsor.id, id: sponsor.id, name: sponsor.name,
    industry: sponsor.industry, group: sponsor.group, fictional: sponsor.fictional,
    tier: SLOT_BY_KEY[slotKey].tier, slotKey, teamName: team.name,
    startYear: year, endYear: year + q.seasons - 1, seasons: q.seasons,
    annualValue: q.annualValue, monthlyIncome: q.perRace, signingBonus: q.signingBonus,
    bonuses: q.bonuses.map((b) => ({ ...b })), bonusLedger: {}, exclusive: true, status: "active",
    brandPrestige: sponsor.prestige, negotiated: !!q.negotiated,
    // Older screens read these; season-end pay now comes from `bonuses`.
    performanceBonus: 0, contractLength: q.seasons * roundsOf(state), fee: q.perRace,
  };
  if (!isPlayer(state, team)) return { ...base, signedRound: state.season?.round || 1, relationshipLevel: 70 };
  const c = hydrateSponsorContract({ ...base, objectives: undefined, signedRound: undefined, expiresRound: undefined }, state, slotKey);
  c.expiresRound = null;
  return c;
}

/**
 * Sign a sponsor. Checks and reserves in one synchronous step.
 * @param {object} opts { sponsorId, tier, seasons?, slotKey?, terms?: { annualValue, signingBonus, seasons }, force? }
 * @returns {{ ok: boolean, error?: string, code?: string, contract?: object, paid?: number, replaced?: object|null }}
 */
export function signSponsor(state, team, { sponsorId, tier, seasons = null, slotKey = null, terms = null, force = false }) {
  const reg = registry(state);
  normalizeTeamSlots(team, state);
  const sponsor = findSponsor(sponsorId);
  if (!sponsor) return { ok: false, code: "unknown", error: "That brand is not in the sponsor registry." };
  const held = reg.index[sponsor.id];
  if (held && !(held.team === team.name && held.slotKey === slotKey)) {
    return held.team === team.name
      ? { ok: false, code: "own", error: `${sponsor.name} is already one of your partners.` }
      : { ok: false, code: "reserved", error: `${sponsor.name} is contracted to ${held.team} until the end of season ${held.endYear}.` };
  }
  const tierId = slotKey ? SLOT_BY_KEY[slotKey]?.tier : tier;
  if (!TIER_BY_ID[tierId]) return { ok: false, code: "tier", error: "Unknown sponsorship tier." };
  if (tier && tier !== tierId) return { ok: false, code: "tier", error: "That slot belongs to another tier." };
  const key = slotKey || firstFreeSlot(team, tierId);
  if (!key) return { ok: false, code: "full", error: `Every ${TIER_BY_ID[tierId].label.toLowerCase()} slot is taken. Release one first.` };

  const interest = sponsorInterest(state, team, sponsor, tierId, { ignoreSlot: key });
  if (!interest.ok && !(force && !["reserved", "own", "clash", "unknown"].includes(interest.code))) return { ok: false, code: interest.code, error: interest.reason };

  const q = quoteOffer(state, team, sponsor, tierId, terms?.seasons ?? seasons);
  if (terms) {
    const rounds = roundsOf(state);
    q.annualValue = r1(terms.annualValue ?? q.annualValue);
    q.perRace = r2(q.annualValue / rounds);
    q.signingBonus = r1(terms.signingBonus ?? q.signingBonus);
    q.negotiated = true;
    const scale = q.annualValue / Math.max(0.1, quoteOffer(state, team, sponsor, tierId, q.seasons).annualValue);
    q.bonuses = q.bonuses.map((b) => ({ ...b, amount: b.id === "win" || b.id === "podium" ? r2(b.amount * scale) : r1(b.amount * scale) }));
  }

  // Reserve: nothing below can fail.
  const previous = team.sponsorSlots[key] || null;
  let replaced = null;
  if (previous) replaced = releaseContract(state, team, key, { reason: "replaced" });
  const contract = buildContract(state, team, sponsor, key, q);
  team.sponsorSlots[key] = contract;
  reg.index[sponsor.id] = { team: team.name, slotKey: key, contractId: contract.contractId, tier: tierId, endYear: contract.endYear };
  team.sponsor = team.sponsorSlots.title ?? null;
  delete reg.declined[sponsor.id];

  let paid = 0;
  if (isPlayer(state, team)) {
    state.signedSponsors = state.signedSponsors || {};
    if (!state.signedSponsors[sponsor.id]) {
      paid = contract.signingBonus;
      state.signedSponsors[sponsor.id] = true;
      state.sponsorBonusLog = { ...(state.sponsorBonusLog || {}), [sponsor.id]: paid };
    }
  } else {
    paid = contract.signingBonus;
  }
  team.budget = r1((team.budget || 0) + paid);
  log(state, `${team.name} signed ${sponsor.name} as ${TIER_BY_ID[tierId].label} to ${contract.endYear === yearOf(state) ? "the end of this season" : `season ${contract.endYear}`}.`);
  return { ok: true, contract, paid, replaced };
}

/** Rounds still to be paid this season and seasons after it. */
export function remainingValue(state, c) {
  const round = state.season?.round || 1;
  const rounds = roundsOf(state);
  const left = Math.max(0, rounds - round + 1);
  const later = Math.max(0, (c.endYear ?? yearOf(state)) - yearOf(state));
  return r1((c.monthlyIncome || 0) * left + (c.annualValue || 0) * later);
}

/** The player's buy-out to end a deal early: a quarter of what is left. */
export const terminationFee = (state, c) => r1(remainingValue(state, c) * 0.25);

/**
 * End a contract and return the sponsor to the pool.
 * reason: 'terminated' (player pays the buy-out) | 'expired' | 'replaced' | 'released'
 */
export function releaseContract(state, team, slotKey, { reason = "terminated" } = {}) {
  const reg = registry(state);
  const c = team?.sponsorSlots?.[slotKey];
  if (!c) return null;
  let fee = 0;
  if (reason === "terminated" || reason === "replaced") {
    fee = isPlayer(state, team) ? terminationFee(state, c) : 0;
    if (fee) team.budget = r1((team.budget || 0) - fee);
    if (isPlayer(state, team)) {
      const fin = ensureFinanceState(state);
      fin.sponsorHappiness = clamp(fin.sponsorHappiness - 4, 0, 100);
    }
  }
  team.sponsorSlots[slotKey] = null;
  if (reg.index[c.sponsorId]?.contractId === c.contractId || reg.index[c.sponsorId]?.team === team.name) delete reg.index[c.sponsorId];
  team.sponsor = team.sponsorSlots.title ?? null;
  const labels = { terminated: "Terminated early", expired: "Expired", replaced: "Replaced", released: "Released at season end" };
  reg.history.push({ ...summary(c), endedYear: yearOf(state), endedRound: state.season?.round || 1, reason: labels[reason] || reason, fee });
  reg.history = reg.history.slice(-200);
  log(state, `${team.name} and ${c.name}: ${(labels[reason] || reason).toLowerCase()}${fee ? `, $${fee}M buy-out` : ""}.`);
  return { contract: c, fee };
}

/** Extend a contract with new terms (player renewal or AI renewal). */
export function renewContract(state, team, slotKey, { seasons, annualValue = null, signingBonus = 0 }) {
  const c = team?.sponsorSlots?.[slotKey];
  if (!c) return { ok: false, error: "No contract on that slot." };
  const sponsor = findSponsor(c.sponsorId) || { id: c.sponsorId, name: c.name, prestige: c.brandPrestige || 70, industry: c.industry, scale: "global", maxTier: c.tier };
  const q = quoteOffer(state, team, sponsor, c.tier, seasons);
  const value = r1(annualValue ?? q.annualValue);
  const base = Math.max(yearOf(state), c.endYear || yearOf(state));
  c.endYear = base + q.seasons;
  c.seasons = c.endYear - (c.startYear || yearOf(state)) + 1;
  c.annualValue = value;
  c.monthlyIncome = r2(value / roundsOf(state));
  c.fee = c.monthlyIncome;
  const scale = value / Math.max(0.1, q.annualValue);
  c.bonuses = q.bonuses.map((b) => ({ ...b, amount: b.id === "win" || b.id === "podium" ? r2(b.amount * scale) : r1(b.amount * scale) }));
  c.legacyPayout = false;
  c.negotiated = annualValue != null;
  if (signingBonus) team.budget = r1((team.budget || 0) + signingBonus);
  const reg = registry(state);
  if (reg.index[c.sponsorId]) reg.index[c.sponsorId].endYear = c.endYear;
  log(state, `${team.name} renewed ${c.name} to season ${c.endYear}.`);
  return { ok: true, contract: c };
}

/** Turn down a brand for the rest of this season. */
export function declineSponsor(state, sponsorId) {
  registry(state).declined[sponsorId] = yearOf(state);
}

// ─── AI market ──────────────────────────────────────────────────────────────
const FILL_CHANCE = { title: 0.6, principal: 0.85, official: 0.9, technical: 0.85, associate: 0.8 };

/**
 * AI teams fill empty slots from the same pool, tier by tier, strongest team
 * first at each tier. Uses signSponsor, so every rule above applies.
 */
export function runAiSponsorMarket(state, rng = Math.random) {
  const ai = (state.aiTeams || []).map((t) => ({ team: t, st: teamStanding(state, t) })).sort((a, b) => b.st.score - a.st.score);
  const signed = [];
  for (const tier of TIERS) {
    for (const { team, st } of ai) {
      normalizeTeamSlots(team, state);
      for (const s of SPONSOR_SLOTS.filter((x) => x.tier === tier.id)) {
        if (team.sponsorSlots[s.key]) continue;
        const chance = FILL_CHANCE[tier.id] * (0.75 + st.score / 400);
        if (rng() > chance) continue;
        const pref = AI_AFFINITY[team.name] || [];
        const pool = SPONSOR_CATALOG
          .filter((sp) => sponsorInterest(state, team, sp, tier.id, { standing: st }).ok)
          .map((sp) => ({ sp, w: sp.prestige + (pref.includes(sp.id) ? 40 : 0) + rng() * 30 }))
          .sort((a, b) => b.w - a.w);
        // Skewed toward the top but drawn from a wider field, so the marquee brands
        // aren't all gone before the player opens the market.
        const pick = pool[Math.floor(rng() ** 2 * Math.min(12, pool.length))];
        if (!pick) continue;
        const res = signSponsor(state, team, { sponsorId: pick.sp.id, slotKey: s.key, seasons: 1 + Math.floor(rng() * 3) });
        if (res.ok) signed.push({ team: team.name, sponsor: pick.sp.name, tier: tier.id });
      }
    }
  }
  return signed;
}

// ─── Season boundaries ──────────────────────────────────────────────────────
/** Remember each team's final position: next season's pricing uses it. */
export function recordSeasonPositions(state, order = null) {
  const reg = registry(state);
  (order || constructorsOrder(state)).forEach((name, i) => { reg.lastPositions[name] = i + 1; });
}

/**
 * Close the season's contracts before `newYear` starts. AI teams may renew a
 * deal that ends; the player's end and return to the pool (renew them in the
 * marketplace before the season ends to keep them).
 */
export function expireContracts(state, newYear, rng = Math.random) {
  const out = { expired: [], renewed: [] };
  for (const team of allTeams(state)) {
    normalizeTeamSlots(team, state);
    for (const s of SPONSOR_SLOTS) {
      const c = team.sponsorSlots[s.key];
      if (!c || (c.endYear ?? 0) >= newYear) continue;
      if (!isPlayer(state, team)) {
        const st = teamStanding(state, team);
        if (rng() < 0.45 + st.score / 250) {
          renewContract(state, team, s.key, { seasons: 1 + Math.floor(rng() * 3) });
          out.renewed.push({ team: team.name, sponsor: c.name });
          continue;
        }
      }
      releaseContract(state, team, s.key, { reason: "expired" });
      out.expired.push({ team: team.name, sponsor: c.name, player: isPlayer(state, team) });
    }
  }
  registry(state).declined = {};
  return out;
}

/** Release every player contract at a season boundary (the offseason "seek new partners" choice). No buy-out. */
export function releaseAllPlayerContracts(state) {
  const team = state.team;
  if (!team) return [];
  return SPONSOR_SLOTS.filter((s) => team.sponsorSlots?.[s.key]).map((s) => releaseContract(state, team, s.key, { reason: "released" }));
}

// ─── Market and reporting ───────────────────────────────────────────────────
/**
 * Every brand in the registry as the player sees it: who holds it, and for
 * the free ones a quote at each tier they will fund.
 */
export function getSponsorMarket(state) {
  const reg = registry(state);
  const team = state.team;
  if (!team) return [];
  const st = teamStanding(state, team);
  return SPONSOR_CATALOG.map((sp) => {
    const held = reg.index[sp.id];
    const tiers = TIERS.filter((t) => t.rank >= tierRank(sp.maxTier)).map((t) => {
      const interest = sponsorInterest(state, team, sp, t.id, { standing: st });
      return { tier: t.id, interest, quote: quoteOffer(state, team, sp, t.id, null, { standing: st }) };
    });
    const open = tiers.filter((t) => t.interest.ok);
    const best = open[0] || null;
    return {
      sponsor: sp,
      heldBy: held ? held.team : null,
      heldUntil: held ? held.endYear : null,
      mine: held?.team === team.name,
      status: held ? (held.team === team.name ? "signed" : "reserved") : open.length ? "available" : "locked",
      reason: held ? null : open.length ? null : tiers[0]?.interest.reason || "Not interested",
      tiers,
      best,
    };
  });
}

/** Per-season revenue already contracted, for this season and the next few. */
export function projectRevenue(state, team = state.team, years = 4) {
  const year = yearOf(state);
  const contracts = activeContracts(team);
  return Array.from({ length: years }, (_, i) => {
    const y = year + i;
    const lines = contracts.filter((c) => (c.startYear ?? year) <= y && (c.endYear ?? year) >= y).map((c) => ({ name: c.name, tier: c.tier, value: c.annualValue || 0 }));
    return { year: y, total: r1(lines.reduce((s, l) => s + l.value, 0)), lines };
  });
}

/** Checks the championship-wide rules. Empty array when everything holds. */
export function validateSponsorship(state) {
  const problems = [];
  const seen = new Map();
  for (const team of allTeams(state)) {
    const groups = new Set();
    for (const s of SPONSOR_SLOTS) {
      const c = team.sponsorSlots?.[s.key];
      if (!c) continue;
      if (seen.has(c.sponsorId)) problems.push(`${c.name} is contracted to both ${seen.get(c.sponsorId)} and ${team.name}`);
      seen.set(c.sponsorId, team.name);
      if (groups.has(c.group)) problems.push(`${team.name} has two ${c.group} sponsors`);
      groups.add(c.group);
      if (c.tier !== s.tier) problems.push(`${c.name} sits in a ${s.tier} slot but is a ${c.tier} contract`);
      const idx = state.sponsorship?.index?.[c.sponsorId];
      if (!idx || idx.team !== team.name || idx.slotKey !== s.key) problems.push(`${c.name} is missing from the registry index`);
    }
  }
  for (const [id, idx] of Object.entries(state.sponsorship?.index || {})) {
    const team = findTeam(state, idx.team);
    if (!team || team.sponsorSlots?.[idx.slotKey]?.sponsorId !== id) problems.push(`Index reserves ${id} for ${idx.team} but no contract exists`);
  }
  return problems;
}
