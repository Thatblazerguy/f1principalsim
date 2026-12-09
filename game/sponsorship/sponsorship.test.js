import { test } from "node:test";
import assert from "node:assert/strict";
import { createAiTeams } from "../../data/teams.js";
import { Team } from "../team.js";
import { SPONSOR_CATALOG, SPONSOR_SLOTS, TIER_BY_ID } from "../../data/sponsors.js";
import {
  ensureSponsorship, signSponsor, releaseContract, validateSponsorship, expireContracts, runAiSponsorMarket,
  sponsorInterest, quoteOffer, getSponsorMarket, terminationFee, activeContracts, projectRevenue, recordSeasonPositions,
} from "./registry.js";
import { processRaceFinance } from "../../utils/financeSystem.js";
import { processEndOfSeasonFinancials } from "../seasonRollover.js";
import { ensureBranding, resolvePlacements, setPlacement, applyTeamBranding, resolveLivery, snapshotSeasonLivery } from "../../utils/teamBranding.js";
import { teamColor } from "../../utils/championshipModel.js";

function seeded(seed = 7) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}

function newCareer(seed = 7) {
  const team = new Team("Apex Racing", 120, 88);
  team.color = "#0E4D33";
  const state = {
    team, aiTeams: createAiTeams(),
    season: { round: 1, year: 1, totalRounds: 24 },
    standings: { drivers: {}, teams: {} }, finance: {}, signedSponsors: {},
  };
  ensureSponsorship(state, { rng: seeded(seed) });
  return state;
}

const holders = (state) => {
  const map = new Map();
  for (const t of [state.team, ...state.aiTeams]) for (const c of activeContracts(t)) {
    map.set(c.sponsorId, [...(map.get(c.sponsorId) || []), t.name]);
  }
  return map;
};

test("catalogue: large, diverse, unique ids", () => {
  assert.ok(SPONSOR_CATALOG.length >= 120, `only ${SPONSOR_CATALOG.length} sponsors`);
  assert.equal(new Set(SPONSOR_CATALOG.map((s) => s.id)).size, SPONSOR_CATALOG.length);
  assert.ok(new Set(SPONSOR_CATALOG.map((s) => s.industry)).size >= 15);
  assert.ok(SPONSOR_CATALOG.filter((s) => s.fictional).length >= 30);
  assert.ok(SPONSOR_CATALOG.every((s) => TIER_BY_ID[s.maxTier]));
});

test("new career: AI teams sign sponsors and no brand is on two teams", () => {
  const state = newCareer();
  const aiDeals = state.aiTeams.reduce((n, t) => n + activeContracts(t).length, 0);
  assert.ok(aiDeals >= state.aiTeams.length * 4, `AI signed only ${aiDeals}`);
  assert.deepEqual(validateSponsorship(state), []);
  for (const [, teams] of holders(state)) assert.equal(teams.length, 1);
});

test("player cannot sign a sponsor another team holds", () => {
  const state = newCareer();
  const taken = activeContracts(state.aiTeams[0])[0];
  const res = signSponsor(state, state.team, { sponsorId: taken.sponsorId, tier: "associate" });
  assert.equal(res.ok, false);
  assert.ok(["reserved", "ceiling", "industry"].includes(res.code));
  const interest = sponsorInterest(state, state.team, SPONSOR_CATALOG.find((s) => s.id === taken.sponsorId), taken.tier);
  assert.equal(interest.code, "reserved");
  assert.deepEqual(validateSponsorship(state), []);
});

test("AI cannot take a sponsor the player signed, and release returns it to the pool", () => {
  const state = newCareer(3);
  state.finance.reputation = 95;
  const free = getSponsorMarket(state).find((m) => m.status === "available" && m.best);
  const res = signSponsor(state, state.team, { sponsorId: free.sponsor.id, tier: free.best.tier });
  assert.ok(res.ok, res.error);
  const ai = state.aiTeams[0];
  const blocked = signSponsor(state, ai, { sponsorId: free.sponsor.id, tier: free.best.tier });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, "reserved");

  const budget = state.team.budget;
  const fee = terminationFee(state, res.contract);
  const rel = releaseContract(state, state.team, res.contract.slotKey, { reason: "terminated" });
  assert.equal(rel.fee, fee);
  assert.equal(state.team.budget, Math.round((budget - fee) * 10) / 10);
  assert.equal(state.sponsorship.index[free.sponsor.id], undefined);
  assert.ok(state.sponsorship.history.some((h) => h.sponsorId === free.sponsor.id));
  assert.deepEqual(validateSponsorship(state), []);
});

test("one sponsor per category per team", () => {
  const state = newCareer(11);
  state.finance.reputation = 100;
  state.aiTeams.forEach((t) => SPONSOR_SLOTS.forEach((s) => t.sponsorSlots[s.key] && releaseContract(state, t, s.key, { reason: "released" })));
  const a = signSponsor(state, state.team, { sponsorId: "wise", tier: "associate" });
  assert.ok(a.ok, a.error);
  const b = signSponsor(state, state.team, { sponsorId: "klarna", tier: "associate" });
  assert.equal(b.ok, false);
  assert.equal(b.code, "clash");
});

test("sponsors respect their tier ceiling and the technical-partner industries", () => {
  const state = { team: new Team("Apex Racing", 120, 88), aiTeams: createAiTeams(), season: { round: 1, year: 1, totalRounds: 24 }, standings: { drivers: {}, teams: {} }, finance: {} };
  ensureSponsorship(state, { seedAi: false });
  const rolex = SPONSOR_CATALOG.find((s) => s.id === "rolex");
  assert.equal(sponsorInterest(state, state.team, rolex, "title").code, "ceiling");
  const coffee = SPONSOR_CATALOG.find((s) => s.id === "aurelia-coffee");
  assert.equal(sponsorInterest(state, state.team, coffee, "technical").code, "ceiling");
  const heineken = SPONSOR_CATALOG.find((s) => s.id === "heineken");
  assert.equal(sponsorInterest(state, state.team, heineken, "technical").code, "industry");
});

test("quotes: tiers, team strength and length change the money", () => {
  const state = newCareer();
  const sp = SPONSOR_CATALOG.find((s) => s.id === "vodafone");
  const title = quoteOffer(state, state.team, sp, "title", 2);
  const official = quoteOffer(state, state.team, sp, "official", 2);
  assert.ok(title.annualValue > official.annualValue * 3);
  const oneYear = quoteOffer(state, state.team, sp, "official", 1);
  const fourYear = quoteOffer(state, state.team, sp, "official", 4);
  assert.ok(oneYear.annualValue > fourYear.annualValue);
  assert.ok(fourYear.signingBonus > oneYear.signingBonus);
  const weak = quoteOffer(state, state.team, sp, "official", 2, { standing: { score: 10, position: 11, teams: 12 } });
  const strong = quoteOffer(state, state.team, sp, "official", 2, { standing: { score: 90, position: 1, teams: 12 } });
  assert.ok(strong.annualValue > weak.annualValue * 1.5);
  assert.ok(title.bonuses.some((b) => b.id === "win") && title.bonuses.some((b) => b.id === "driversTitle"));
});

test("old five-slot saves migrate and keep paying the same", () => {
  const team = new Team("Legacy GP", 80, 85);
  team.sponsorSlots = {
    title: { id: "sp_t_3", name: "Oracle", monthlyIncome: 4.5, signingBonus: 30, performanceBonus: 2.4, relationshipLevel: 70 },
    kit: { id: "sp_k_2", name: "Adidas", monthlyIncome: 1.4 },
    sidepod: { id: "sp_s_3", name: "AWS", monthlyIncome: 1.75 },
    rearWing: null, halo: { id: "sp_h_3", name: "Ray-Ban", monthlyIncome: 0.75 },
  };
  const state = { team, aiTeams: createAiTeams(), season: { round: 9, year: 2, totalRounds: 24 }, standings: { drivers: {}, teams: {} }, finance: {}, signedSponsors: { sp_t_3: true } };
  // An AI team in this old save also claims Oracle: the player keeps it.
  state.aiTeams[0].sponsorSlots = { title: { id: "oracle", name: "Oracle", monthlyIncome: 3 } };
  const { conflicts } = ensureSponsorship(state, { rng: seeded(5) });
  assert.ok(conflicts.some((c) => c.sponsorId === "oracle" && c.kept === "Legacy GP"));
  assert.equal(team.sponsorSlots.title.sponsorId, "oracle");
  assert.equal(team.sponsorSlots.official1.sponsorId, "adidas");
  assert.equal(team.sponsorSlots.principal1.sponsorId, "aws");
  assert.equal(team.sponsorSlots.associate1.sponsorId, "ray-ban");
  assert.equal(team.sponsorSlots.kit, undefined);
  assert.equal(team.sponsorSlots.title.endYear, 2);
  assert.equal(team.sponsorSlots.title.legacyPayout, true);
  const perRace = activeContracts(team).reduce((s, c) => s + c.monthlyIncome, 0);
  assert.equal(Math.round(perRace * 100), Math.round((4.5 + 1.4 + 1.75 + 0.75) * 100));
  assert.deepEqual(validateSponsorship(state), []);
});

test("save → JSON → load keeps contracts, index and branding", () => {
  const state = newCareer(21);
  state.finance.reputation = 90;
  const m = getSponsorMarket(state).find((x) => x.status === "available" && x.best);
  assert.ok(signSponsor(state, state.team, { sponsorId: m.sponsor.id, tier: m.best.tier }).ok);
  ensureBranding(state.team, { isPlayer: true });
  state.team.branding.primary = "#0B1F3A";
  state.team.branding.pattern = "stripe";
  const loaded = JSON.parse(JSON.stringify(state));
  for (const t of [loaded.team, ...loaded.aiTeams]) Object.setPrototypeOf(t, Team.prototype);
  ensureSponsorship(loaded);
  assert.deepEqual(validateSponsorship(loaded), []);
  assert.deepEqual(loaded.sponsorship.index, state.sponsorship.index);
  assert.equal(ensureBranding(loaded.team, { isPlayer: true }).primary, "#0B1F3A");
  assert.equal(loaded.team.branding.pattern, "stripe");
});

test("finance: per-race income and win bonus paid once; season clauses at season end", () => {
  const state = newCareer(4);
  state.finance.reputation = 100;
  const m = getSponsorMarket(state).find((x) => x.status === "available" && x.tiers.some((t) => t.tier === "principal" && t.interest.ok));
  const res = signSponsor(state, state.team, { sponsorId: m.sponsor.id, tier: "principal" });
  assert.ok(res.ok, res.error);
  const c = res.contract;
  const win = c.bonuses.find((b) => b.id === "win");
  assert.ok(win);
  const d = state.team.drivers[0]?.name || "Driver A";
  const race = { season: 1, round: 1, name: "GP", fastestLap: null, driverResults: [{ name: d, team: state.team.name, finishPos: 1, gridPos: 1, points: 25, retired: false }] };
  const report = processRaceFinance(state, race, 1);
  const near = (a, b) => assert.ok(Math.abs(a - b) < 0.11, `${a} vs ${b}`);
  near(report.sponsorIncome, c.monthlyIncome);
  near(report.sponsorBonusIncome, win.amount + (c.bonuses.find((b) => b.id === "podium")?.amount || 0));
  const again = processRaceFinance(state, race, 1);
  assert.equal(again.sponsorBonusIncome, 0, "same race must not pay the bonus twice");

  state.standings.teams = Object.fromEntries([state.team, ...state.aiTeams].map((t, i) => [t.name, t === state.team ? 500 : 100 - i]));
  const before = state.team.budget;
  const { report: end } = processEndOfSeasonFinancials(state);
  const clause = c.bonuses.find((b) => b.id === "constructors");
  assert.ok(end.sponsorDetails.some((l) => l.name === c.name && l.payout === clause.amount));
  const second = processEndOfSeasonFinancials(state);
  assert.equal(second.changed, false);
  assert.ok(state.team.budget > before);
});

test("ten seasons of expiries, renewals and AI signings never double-book a sponsor", () => {
  const state = newCareer(99);
  const rng = seeded(1234);
  state.finance.reputation = 80;
  for (let year = 1; year <= 10; year++) {
    state.season.year = year;
    const market = getSponsorMarket(state).filter((m) => m.status === "available" && m.best);
    for (const m of market.slice(0, 3)) signSponsor(state, state.team, { sponsorId: m.sponsor.id, tier: m.best.tier });
    assert.deepEqual(validateSponsorship(state), [], `season ${year}`);
    recordSeasonPositions(state);
    snapshotSeasonLivery(state, year);
    expireContracts(state, year + 1, rng);
    state.season.year = year + 1;
    runAiSponsorMarket(state, rng);
    assert.deepEqual(validateSponsorship(state), [], `rollover after season ${year}`);
    for (const [, teams] of holders(state)) assert.equal(teams.length, 1);
    for (const t of [state.team, ...state.aiTeams]) for (const c of activeContracts(t)) assert.ok(c.endYear >= year + 1);
  }
  assert.ok(state.team.branding.history.length >= 10);
  assert.equal(new Set(state.team.branding.history.map((h) => h.year)).size, state.team.branding.history.length);
});

test("revenue projection counts each contract only in its seasons", () => {
  const state = newCareer(8);
  state.finance.reputation = 100;
  const m = getSponsorMarket(state).find((x) => x.status === "available" && x.tiers.some((t) => t.tier === "official" && t.interest.ok));
  const res = signSponsor(state, state.team, { sponsorId: m.sponsor.id, tier: "official", seasons: 2 });
  const proj = projectRevenue(state);
  assert.equal(proj[0].total, res.contract.annualValue);
  assert.equal(proj[1].total, res.contract.annualValue);
  assert.equal(proj[2].total, 0);
});

test("placements follow tier zones, zone capacity and tier zone counts", () => {
  const state = newCareer(2);
  state.finance.reputation = 100;
  state.aiTeams.forEach((t) => SPONSOR_SLOTS.forEach((s) => t.sponsorSlots[s.key] && releaseContract(state, t, s.key, { reason: "released" })));
  ensureBranding(state.team, { isPlayer: true });
  assert.ok(signSponsor(state, state.team, { sponsorId: "emirates", tier: "principal" }).ok);
  assert.ok(signSponsor(state, state.team, { sponsorId: "brembo", tier: "technical" }).ok);
  const p = resolvePlacements(state.team);
  const brembo = Object.entries(p).filter(([, l]) => l.some((e) => e.contract.sponsorId === "brembo")).map(([z]) => z);
  assert.ok(brembo.every((z) => TIER_BY_ID.technical.zones.includes(z)));
  assert.ok(brembo.length <= TIER_BY_ID.technical.maxZones);
  for (const [zone, list] of Object.entries(p)) assert.ok(list.length <= (zone === "garage" ? 3 : zone === "transport" || zone === "sleeves" ? 2 : 1));
  const bad = setPlacement(state.team, "engineCover", "technical1");
  assert.equal(bad.ok, false);
  assert.equal(setPlacement(state.team, "halo", "technical1").ok, false, "technical partners have two zones");
  assert.ok(setPlacement(state.team, "sleeves", "technical1", false).ok);
  const good = setPlacement(state.team, "halo", "technical1");
  assert.ok(good.ok, good.error);
  assert.ok(resolvePlacements(state.team).halo.some((e) => e.slotKey === "technical1"));
});

test("player colours reach the shared team colour function", () => {
  const state = newCareer();
  ensureBranding(state.team, { isPlayer: true });
  state.team.branding.primary = "#FF7A1A";
  applyTeamBranding(state.team);
  assert.equal(teamColor(state.team.name, state.team.name), "#FF7A1A");
  assert.notEqual(teamColor("Ferrari", state.team.name), "#FF7A1A");
  const liv = resolveLivery(state.team.branding);
  assert.equal(liv.body, "#FF7A1A");
});

test("identity sync payload mirrors the registry without duplicates", async () => {
  const { buildIdentityPayload } = await import("./identityPayload.js");
  const { findSponsor } = await import("../../data/sponsors.js");
  const s = newCareer();
  const { ensureAllBranding } = await import("../../utils/teamBranding.js");
  ensureAllBranding(s);
  const p = buildIdentityPayload(s);
  assert.ok(p.contracts.length > 5, "AI teams carry sponsors");
  const ids = p.contracts.map((c) => c.sponsorId);
  assert.equal(new Set(ids).size, ids.length, "a sponsor appears once across teams");
  const cats = new Set(p.contracts.map((c) => `${c.team}|${findSponsor(c.sponsorId).group}`));
  assert.equal(cats.size, p.contracts.length, "one sponsor per category per team");
  assert.equal(p.branding.length, 1 + s.aiTeams.length);
  assert.ok(p.branding.find((b) => b.isPlayer).colors.primary.startsWith("#"));
});

test("real sponsors use Simple Icons marks only where the brand matches", async () => {
  const { SPONSOR_LOGOS } = await import("../../data/sponsorLogos.js");
  const { sponsorLogo } = await import("../../utils/sponsorLogo.js");
  const { SPONSOR_CATALOG: cat } = await import("../../data/sponsors.js");
  for (const [id, l] of Object.entries(SPONSOR_LOGOS)) {
    const s = cat.find((x) => x.id === id);
    assert.ok(s && !s.fictional, `${id} is a real catalogue sponsor`);
    assert.match(l.hex, /^#[0-9A-F]{6}$/i);
    assert.ok(l.path.length > 10);
  }
  for (const wrong of ["castrol", "hugo-boss", "monster-energy", "ey"]) assert.equal(SPONSOR_LOGOS[wrong], undefined, `${wrong} has no look-alike logo`);
  assert.equal(sponsorLogo("Emirates")?.slug, "emirates", "lookup by name");
  assert.equal(sponsorLogo("sp_t_1")?.slug, "emirates", "lookup by legacy id");
  assert.equal(sponsorLogo("Microsoft"), null, "brands missing from Simple Icons keep the wordmark");
  assert.ok(Object.keys(SPONSOR_LOGOS).length >= 250);
});

test("sponsor logo colours save per sponsor and survive a reload", async () => {
  const { setLogoColor, resolveLogoColor, logoColorMode } = await import("../../utils/teamBranding.js");
  const { SPONSOR_LOGOS } = await import("../../data/sponsorLogos.js");
  const team = new Team("Logo Racing", 100, 80);
  ensureBranding(team, { isPlayer: true });
  assert.equal(resolveLogoColor(team.branding, "emirates"), null, "auto by default");
  assert.ok(setLogoColor(team, "emirates", "brand").ok);
  assert.equal(resolveLogoColor(team.branding, "emirates", SPONSOR_LOGOS.emirates.hex), SPONSOR_LOGOS.emirates.hex);
  assert.ok(setLogoColor(team, "delta", "secondary").ok);
  assert.equal(resolveLogoColor(team.branding, "delta"), team.branding.secondary);
  assert.ok(setLogoColor(team, "visa", "#00ff88").ok);
  assert.equal(resolveLogoColor(team.branding, "visa"), "#00FF88");
  assert.equal(setLogoColor(team, "visa", "not-a-colour").ok, false);
  const reloaded = JSON.parse(JSON.stringify(team.branding));
  team.branding = reloaded;
  ensureBranding(team, { isPlayer: true });
  assert.equal(logoColorMode(team.branding, "visa"), "#00FF88");
  setLogoColor(team, "visa", "auto");
  assert.equal(team.branding.logoColors.visa, undefined);
});

test("every logo has a usable outline for fitting", async () => {
  const { SPONSOR_LOGOS } = await import("../../data/sponsorLogos.js");
  for (const [id, l] of Object.entries(SPONSOR_LOGOS)) {
    const [x0, y0, x1, y1] = l.box;
    assert.ok(x1 - x0 >= 1 && y1 - y0 >= 1 && x0 >= 0 && y1 <= 24, `${id} box ${l.box}`);
  }
  assert.ok(SPONSOR_LOGOS.delta.box[2] - SPONSOR_LOGOS.delta.box[0] > 4 * (SPONSOR_LOGOS.delta.box[3] - SPONSOR_LOGOS.delta.box[1]), "Delta is a wide wordmark");
});
