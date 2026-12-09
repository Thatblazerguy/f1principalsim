/**
 * Team identity: colours, logo, livery and where sponsors appear.
 *
 * Stored on the team as `team.branding` (saved with the career). The player's
 * branding drives the car, kit, garage, timing tower and standings markers;
 * AI teams keep their own branding from AI_BRANDING.
 *
 * Placement rules come from the tiers in data/sponsors.js: a sponsor may only
 * appear in its tier's zones, up to the tier's zone count, and each zone holds
 * one sponsor, so logos never overlap.
 */

import { TIERS, TIER_BY_ID, SPONSOR_SLOTS, SLOT_BY_KEY, PLACEMENT_ZONES, ZONE_BY_ID } from "../data/sponsors.js";
import { TEAM_COLORS } from "./championshipModel.js";
import { setPlayerBrand } from "./brandRegistry.js";

// ─── Colour helpers ─────────────────────────────────────────────────────────
export const HEX_RE = /^#[0-9a-f]{6}$/i;
export const normalizeHex = (v, fallback = "#E10600") => {
  let s = String(v || "").trim();
  if (!s.startsWith("#")) s = `#${s}`;
  if (/^#[0-9a-f]{3}$/i.test(s)) s = `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  return HEX_RE.test(s) ? s.toUpperCase() : fallback;
};
const rgb = (hex) => { const h = normalizeHex(hex).slice(1); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)); };
export function luminance(hex) {
  const [r, g, b] = rgb(hex).map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
/** Readable ink (near-white or near-black) for text on a colour. */
export const inkOn = (hex) => (contrast(hex, "#FFFFFF") >= contrast(hex, "#0B0B0D") ? "#FFFFFF" : "#0B0B0D");
export function mix(a, b, t) {
  const [r1, g1, b1] = rgb(a); const [r2, g2, b2] = rgb(b);
  const c = (x, y) => Math.round(x + (y - x) * t).toString(16).padStart(2, "0");
  return `#${c(r1, r2)}${c(g1, g2)}${c(b1, b2)}`.toUpperCase();
}
/** The team colour that reads best as a thin marker on the dark UI. */
export function markerColor(b) {
  const bg = "#0E0E11";
  const pick = [b.primary, b.secondary, b.accent].find((c) => c && contrast(c, bg) >= 3);
  return pick || mix(b.primary, "#FFFFFF", 0.45);
}

// ─── Presets ────────────────────────────────────────────────────────────────
export const COLOR_PRESETS = [
  { id: "brg-gold", name: "British Racing Green and Gold", primary: "#0E4D33", secondary: "#C9A54A", accent: "#F3E7C4", tertiary: "#08261A" },
  { id: "navy-cyan", name: "Midnight Navy and Cyan", primary: "#0B1F3A", secondary: "#18D4E8", accent: "#FFFFFF", tertiary: "#13315C" },
  { id: "crimson-white", name: "Crimson and White", primary: "#B0102A", secondary: "#F5F5F2", accent: "#1A1A1A", tertiary: "#6E0A1A" },
  { id: "black-purple", name: "Black and Electric Purple", primary: "#111116", secondary: "#8B3DFF", accent: "#D9C2FF", tertiary: "#2A2A33" },
  { id: "silver-teal", name: "Silver and Teal", primary: "#B9BEC4", secondary: "#00A19B", accent: "#101214", tertiary: "#6D737A" },
  { id: "orange-charcoal", name: "Orange and Charcoal", primary: "#FF7A1A", secondary: "#2B2D31", accent: "#FFFFFF", tertiary: "#5B5E63" },
  { id: "white-red", name: "White and Racing Red", primary: "#F4F4F1", secondary: "#E10600", accent: "#111111", tertiary: "#BDBDBD" },
  { id: "blue-silver", name: "Deep Blue and Silver", primary: "#0A2A6B", secondary: "#C3C9D1", accent: "#3FA9F5", tertiary: "#061A44" },
  { id: "red-carbon", name: "Racing Red and Carbon", primary: "#E10600", secondary: "#141417", accent: "#FFFFFF", tertiary: "#5A0A08" },
  { id: "yellow-black", name: "Signal Yellow and Black", primary: "#F5C400", secondary: "#121212", accent: "#FFFFFF", tertiary: "#7A6200" },
];

export const COLOR_ROLES = ["primary", "secondary", "accent", "tertiary"];
export const ROLE_LABELS = { primary: "Primary", secondary: "Secondary", accent: "Accent", tertiary: "Tertiary", carbon: "Bare carbon" };

// ─── Livery ─────────────────────────────────────────────────────────────────
export const LIVERY_ZONES = [
  { id: "body", label: "Main body" },
  { id: "nose", label: "Nose" },
  { id: "frontWing", label: "Front wing" },
  { id: "sidepods", label: "Sidepods" },
  { id: "engineCover", label: "Engine cover" },
  { id: "rearWing", label: "Rear wing" },
  { id: "halo", label: "Halo accents" },
];

/** Each pattern assigns a colour role to every livery zone, plus optional details. */
export const LIVERY_PATTERNS = [
  { id: "classic", name: "Classic", zones: { body: "primary", nose: "primary", frontWing: "secondary", sidepods: "primary", engineCover: "primary", rearWing: "secondary", halo: "secondary" }, details: { pinstripe: "accent" } },
  { id: "split", name: "Split colour", zones: { body: "primary", nose: "primary", frontWing: "primary", sidepods: "secondary", engineCover: "secondary", rearWing: "secondary", halo: "primary" }, details: { pinstripe: "accent" } },
  { id: "gradient", name: "Gradient-inspired", zones: { body: "primary", nose: "secondary", frontWing: "secondary", sidepods: "tertiary", engineCover: "tertiary", rearWing: "tertiary", halo: "secondary" }, details: { fade: true, pinstripe: "accent" } },
  { id: "stripe", name: "Racing stripe", zones: { body: "primary", nose: "primary", frontWing: "primary", sidepods: "primary", engineCover: "primary", rearWing: "primary", halo: "secondary" }, details: { stripe: "secondary", pinstripe: "accent" } },
  { id: "minimal", name: "Minimalist", zones: { body: "primary", nose: "primary", frontWing: "carbon", sidepods: "primary", engineCover: "primary", rearWing: "carbon", halo: "primary" }, details: {} },
  { id: "geometric", name: "Aggressive geometric", zones: { body: "primary", nose: "secondary", frontWing: "accent", sidepods: "tertiary", engineCover: "primary", rearWing: "secondary", halo: "accent" }, details: { shards: "secondary", pinstripe: "accent" } },
];
const PATTERN_BY_ID = Object.fromEntries(LIVERY_PATTERNS.map((p) => [p.id, p]));

// ─── AI teams keep their own identity ───────────────────────────────────────
export const AI_BRANDING = {
  Mercedes: { primary: "#C6CACE", secondary: "#00D2BE", accent: "#111111", tertiary: "#565F64", pattern: "gradient", logo: "roundel" },
  Ferrari: { primary: "#DC0000", secondary: "#FFF200", accent: "#FFFFFF", tertiary: "#111111", pattern: "classic", logo: "shield" },
  McLaren: { primary: "#FF8000", secondary: "#1B1B1F", accent: "#47C7FC", tertiary: "#FFFFFF", pattern: "split", logo: "chevron" },
  "Red Bull Racing": { primary: "#1E2A5A", secondary: "#E21A2C", accent: "#FFD200", tertiary: "#3671C6", pattern: "classic", logo: "shield" },
  Haas: { primary: "#E9ECEE", secondary: "#B6040F", accent: "#1A1A1A", tertiary: "#8E9599", pattern: "geometric", logo: "wing" },
  Alpine: { primary: "#0A2A6B", secondary: "#FF87BC", accent: "#0093CC", tertiary: "#FFFFFF", pattern: "split", logo: "chevron" },
  "Racing Bulls": { primary: "#F2F4F7", secondary: "#1634CC", accent: "#E10600", tertiary: "#6692FF", pattern: "geometric", logo: "shield" },
  Williams: { primary: "#04174D", secondary: "#64C4FF", accent: "#FFFFFF", tertiary: "#0A2F7F", pattern: "stripe", logo: "wing" },
  Audi: { primary: "#B9BDC2", secondary: "#E01A1A", accent: "#111111", tertiary: "#2A2D30", pattern: "minimal", logo: "roundel" },
  Cadillac: { primary: "#111111", secondary: "#C9A54A", accent: "#FFFFFF", tertiary: "#3B3B3B", pattern: "classic", logo: "shield" },
  "Aston Martin": { primary: "#0C4A3A", secondary: "#CEDC00", accent: "#FFFFFF", tertiary: "#062E24", pattern: "classic", logo: "wing" },
};

export const LOGO_SHAPES = [
  { id: "shield", name: "Shield" }, { id: "roundel", name: "Roundel" }, { id: "chevron", name: "Chevron" }, { id: "wing", name: "Wing" },
];

export const NATIONALITIES = [
  ["GB", "United Kingdom"], ["IT", "Italy"], ["DE", "Germany"], ["FR", "France"], ["US", "United States"], ["JP", "Japan"],
  ["AT", "Austria"], ["CH", "Switzerland"], ["NL", "Netherlands"], ["ES", "Spain"], ["AE", "United Arab Emirates"],
  ["IN", "India"], ["AU", "Australia"], ["BR", "Brazil"], ["MX", "Mexico"], ["CA", "Canada"], ["CN", "China"], ["SA", "Saudi Arabia"],
];

export const monogramOf = (name) => String(name || "Team").replace(/[^A-Za-z0-9 ]/g, "").split(/\s+/).filter(Boolean).map((w) => w[0]).slice(0, 3).join("").toUpperCase() || "T";

// ─── Ensure ─────────────────────────────────────────────────────────────────
function defaultBranding(team, isPlayer) {
  const ai = !isPlayer && AI_BRANDING[team.name];
  if (ai) return { ...ai, presetId: null, zones: { ...PATTERN_BY_ID[ai.pattern].zones }, logo: { shape: ai.logo, monogram: monogramOf(team.name) } };
  const primary = normalizeHex(team.color || (!isPlayer && TEAM_COLORS[team.name]) || "#E10600");
  const preset = COLOR_PRESETS.find((p) => p.primary.toUpperCase() === primary) || null;
  return {
    primary,
    secondary: preset?.secondary || (luminance(primary) > 0.5 ? "#141417" : "#F2F2F0"),
    accent: preset?.accent || (luminance(primary) > 0.5 ? "#E10600" : "#FFFFFF"),
    tertiary: preset?.tertiary || mix(primary, "#000000", 0.45),
    presetId: preset?.id || null,
    pattern: "classic",
    zones: { ...PATTERN_BY_ID.classic.zones },
    logo: { shape: "shield", monogram: monogramOf(team.name) },
  };
}

/** Make sure a team has a complete branding object. Safe on old saves. */
export function ensureBranding(team, { isPlayer = false } = {}) {
  if (!team) return null;
  const def = defaultBranding(team, isPlayer);
  const b = team.branding && typeof team.branding === "object" ? team.branding : {};
  b.v = 1;
  for (const r of COLOR_ROLES) b[r] = normalizeHex(b[r], def[r]);
  if (!("presetId" in b)) b.presetId = def.presetId;
  if (!PATTERN_BY_ID[b.pattern]) b.pattern = def.pattern;
  b.zones = { ...PATTERN_BY_ID[b.pattern].zones, ...(b.zones || {}) };
  for (const z of LIVERY_ZONES) if (![...COLOR_ROLES, "carbon"].includes(b.zones[z.id])) b.zones[z.id] = PATTERN_BY_ID[b.pattern].zones[z.id];
  b.logo = { ...def.logo, ...(b.logo || {}) };
  if (!LOGO_SHAPES.some((s) => s.id === b.logo.shape)) b.logo.shape = def.logo.shape;
  b.logo.monogram = String(b.logo.monogram || def.logo.monogram).toUpperCase().slice(0, 3);
  if (!b.placements || typeof b.placements !== "object") b.placements = {};
  if (!b.logoColors || typeof b.logoColors !== "object") b.logoColors = {};
  for (const [id, mode] of Object.entries(b.logoColors)) if (!isLogoColorMode(mode)) delete b.logoColors[id];
  if (!Array.isArray(b.history)) b.history = [];
  if (b.includeTitleInName == null) b.includeTitleInName = true;
  if (isPlayer) {
    b.nationality = b.nationality || "GB";
    b.principal = b.principal ?? "";
    team.color = b.primary;
  }
  team.branding = b;
  return b;
}

export function ensureAllBranding(state) {
  if (state.team) ensureBranding(state.team, { isPlayer: true });
  (state.aiTeams || []).forEach((t) => ensureBranding(t));
}

/** Branding for any team name (AI teams by name; the player's from state). */
export function brandingFor(state, teamName) {
  const team = [state.team, ...(state.aiTeams || [])].find((t) => t?.name === teamName);
  if (!team) return null;
  return team.branding || ensureBranding(team, { isPlayer: team === state.team });
}

// ─── Resolve ────────────────────────────────────────────────────────────────
export const CARBON = "#16161A";
export const roleColor = (b, role) => (role === "carbon" ? CARBON : b[role] || b.primary);

/** Concrete colours for the car: one per livery zone, plus pattern details. */
export function resolveLivery(b) {
  const pattern = PATTERN_BY_ID[b.pattern] || PATTERN_BY_ID.classic;
  const zones = Object.fromEntries(LIVERY_ZONES.map((z) => [z.id, roleColor(b, b.zones?.[z.id] || pattern.zones[z.id])]));
  const carbon = Object.fromEntries(LIVERY_ZONES.map((z) => [z.id, (b.zones?.[z.id] || pattern.zones[z.id]) === "carbon"]));
  const d = pattern.details || {};
  return {
    ...zones, carbon,
    accent: b.accent,
    pinstripe: d.pinstripe ? roleColor(b, d.pinstripe) : null,
    stripe: d.stripe ? roleColor(b, d.stripe) : null,
    shards: d.shards ? roleColor(b, d.shards) : null,
    fade: d.fade ? b.secondary : null,
    pattern: pattern.id,
  };
}

export function applyPattern(b, patternId) {
  const p = PATTERN_BY_ID[patternId];
  if (!p) return b;
  b.pattern = p.id;
  b.zones = { ...p.zones };
  return b;
}

export function applyPreset(b, presetId) {
  const p = COLOR_PRESETS.find((x) => x.id === presetId);
  if (!p) return b;
  for (const r of COLOR_ROLES) b[r] = p[r];
  b.presetId = p.id;
  return b;
}

// ─── Sponsor placements ─────────────────────────────────────────────────────
const DEFAULT_ZONES = {
  title: ["engineCover", "rearWing", "chest", "garage", "hq", "nose", "transport"],
  principal: ["sidepods", "back", "garage", "transport", "rearWing", "nose"],
  official: ["nose", "frontWing", "sleeves", "back", "garage"],
  technical: ["frontWing", "sleeves", "halo", "trousers"],
  associate: ["halo", "trousers", "sleeves", "transport"],
};
const DEFAULT_QUOTA = { title: 5, principal: 3, official: 2, technical: 2, associate: 1 };
// Zones that take more than one logo side by side.
const ZONE_CAPACITY = { garage: 3, transport: 2, sleeves: 2 };
export const zoneCapacity = (zone) => ZONE_CAPACITY[zone] || 1;

/**
 * Where each contracted sponsor appears. Manual choices (branding.placements:
 * zone → [slotKey, ...]) are kept when still valid; free space is filled by
 * tier priority. Returns { zone: [{ slotKey, tier, contract }] }.
 */
export function resolvePlacements(team) {
  const b = team?.branding || {};
  const slots = team?.sponsorSlots || {};
  const manual = b.placements || {};
  const out = Object.fromEntries(PLACEMENT_ZONES.map((z) => [z.id, []]));
  const used = {};
  const canPut = (zone, slotKey) => {
    const c = slots[slotKey];
    if (!c || !ZONE_BY_ID[zone]) return false;
    const tier = TIER_BY_ID[c.tier];
    if (!tier?.zones.includes(zone)) return false;
    if ((used[slotKey] || 0) >= tier.maxZones) return false;
    if (out[zone].length >= zoneCapacity(zone)) return false;
    if (out[zone].some((e) => e.slotKey === slotKey)) return false;
    return true;
  };
  const put = (zone, slotKey) => { out[zone].push({ slotKey, tier: slots[slotKey].tier, contract: slots[slotKey] }); used[slotKey] = (used[slotKey] || 0) + 1; };
  // Manual first, in tier order so a title sponsor keeps priority.
  const manualPairs = Object.entries(manual).flatMap(([zone, keys]) => (Array.isArray(keys) ? keys : keys ? [keys] : []).map((k) => [zone, k]))
    .sort((a, b2) => (TIER_BY_ID[slots[a[1]]?.tier]?.rank ?? 9) - (TIER_BY_ID[slots[b2[1]]?.tier]?.rank ?? 9));
  for (const [zone, key] of manualPairs) if (canPut(zone, key)) put(zone, key);
  // Auto: zones the player has not set by hand.
  const locked = new Set(Object.keys(manual));
  for (const s of SPONSOR_SLOTS) {
    const c = slots[s.key];
    if (!c || used[s.key]) continue;
    let n = 0;
    for (const zone of DEFAULT_ZONES[s.tier] || []) {
      if (n >= DEFAULT_QUOTA[s.tier]) break;
      if (locked.has(zone)) continue;
      if (canPut(zone, s.key)) { put(zone, s.key); n += 1; }
    }
  }
  return out;
}

/** Sponsor names per zone, ready to draw. */
export function placementNames(team) {
  const p = resolvePlacements(team);
  return Object.fromEntries(Object.entries(p).map(([z, list]) => [z, list.map((e) => ({ name: e.contract.name, tier: e.tier, slotKey: e.slotKey, sponsorId: e.contract.sponsorId, fictional: e.contract.fictional }))]));
}

/**
 * Put (or remove) a sponsor on a zone by hand.
 * @returns {{ ok: boolean, error?: string }}
 */
export function setPlacement(team, zone, slotKey, on = true) {
  const b = team.branding || ensureBranding(team);
  const c = team.sponsorSlots?.[slotKey];
  if (!ZONE_BY_ID[zone]) return { ok: false, error: "Unknown branding zone." };
  const current = resolvePlacements(team);
  const keys = current[zone].map((e) => e.slotKey);
  if (!on) {
    b.placements[zone] = keys.filter((k) => k !== slotKey);
    return { ok: true };
  }
  if (!c) return { ok: false, error: "That slot has no sponsor." };
  const tier = TIER_BY_ID[c.tier];
  if (!tier.zones.includes(zone)) return { ok: false, error: `${tier.label}s cannot run on the ${ZONE_BY_ID[zone].label.toLowerCase()}.` };
  if (keys.includes(slotKey)) return { ok: true };
  const usedBy = Object.values(current).filter((list) => list.some((e) => e.slotKey === slotKey)).length;
  if (usedBy >= tier.maxZones) return { ok: false, error: `${c.name} already uses all ${tier.maxZones} of its ${tier.label.toLowerCase()} placements. Remove one first.` };
  if (keys.length >= zoneCapacity(zone)) {
    const lowest = [...current[zone]].sort((x, y) => TIER_BY_ID[y.tier].rank - TIER_BY_ID[x.tier].rank)[0];
    if (TIER_BY_ID[lowest.tier].rank <= tier.rank) return { ok: false, error: `The ${ZONE_BY_ID[zone].label.toLowerCase()} is full with sponsors of equal or higher tier.` };
    b.placements[zone] = [...keys.filter((k) => k !== lowest.slotKey), slotKey];
    return { ok: true, displaced: lowest.contract.name };
  }
  b.placements[zone] = [...keys, slotKey];
  return { ok: true };
}

export function resetPlacements(team) {
  if (team?.branding) team.branding.placements = {};
}

/** Team name with the title sponsor, if the player chooses to show it. */
export function displayName(team) {
  const title = team?.sponsorSlots?.title;
  return title && team?.branding?.includeTitleInName !== false ? `${title.name} ${team.name}` : team?.name || "";
}

// ─── Sponsor logo colours ─────────────────────────────────────────────────
/**
 * How each sponsor's mark is coloured on the car, kit, garage and transporter.
 * Stored per sponsor in branding.logoColors; missing means "auto".
 */
export const LOGO_COLOR_MODES = [
  { id: "auto", label: "Auto contrast" },
  { id: "brand", label: "Brand colour" },
  { id: "white", label: "White" },
  { id: "black", label: "Black" },
  { id: "primary", label: "Team primary" },
  { id: "secondary", label: "Team secondary" },
  { id: "accent", label: "Team accent" },
  { id: "tertiary", label: "Team tertiary" },
];
const MODE_IDS = new Set(LOGO_COLOR_MODES.map((m) => m.id));
export const isLogoColorMode = (m) => typeof m === "string" && (MODE_IDS.has(m) || HEX_RE.test(m));
export const logoColorMode = (b, sponsorId) => b?.logoColors?.[sponsorId] || "auto";

/** Colour for a sponsor's mark, or null for "auto" (contrast with whatever it sits on). */
export function resolveLogoColor(b, sponsorId, brandHex = null) {
  const mode = logoColorMode(b, sponsorId);
  if (mode === "auto") return null;
  if (mode === "brand") return brandHex || null;
  if (mode === "white") return "#FFFFFF";
  if (mode === "black") return "#111111";
  if (COLOR_ROLES.includes(mode)) return b?.[mode] || null;
  return normalizeHex(mode, null);
}

/** Set (or reset with "auto") a sponsor's logo colour. */
export function setLogoColor(team, sponsorId, mode) {
  const b = team.branding || ensureBranding(team);
  if (!sponsorId || !isLogoColorMode(mode)) return { ok: false, error: "Not a valid colour" };
  if (!b.logoColors) b.logoColors = {};
  if (mode === "auto") delete b.logoColors[sponsorId];
  else b.logoColors[sponsorId] = HEX_RE.test(mode) ? normalizeHex(mode) : mode;
  return { ok: true };
}

// ─── Season history ─────────────────────────────────────────────────────────
/** Keep the livery raced in `year` (one entry per season; never rewritten). */
export function snapshotSeasonLivery(state, year = state.season?.year || 1) {
  for (const team of [state.team, ...(state.aiTeams || [])].filter(Boolean)) {
    const b = ensureBranding(team, { isPlayer: team === state.team });
    if (b.history.some((h) => h.year === year)) continue;
    const names = placementNames(team);
    b.history.push({
      year, primary: b.primary, secondary: b.secondary, accent: b.accent, tertiary: b.tertiary,
      pattern: b.pattern, zones: { ...b.zones }, logo: { ...b.logo },
      sponsors: Object.entries(names).flatMap(([zone, list]) => list.map((e) => ({ zone, name: e.name, tier: e.tier }))),
      title: team.sponsorSlots?.title?.name || null,
    });
    b.history = b.history.slice(-30);
  }
}

// ─── Apply to the app ───────────────────────────────────────────────────────
/** Push the player's colours to CSS variables and the brand registry. */
export function applyTeamBranding(team) {
  if (!team) { setPlayerBrand(null); return; }
  const b = ensureBranding(team, { isPlayer: true });
  const marker = markerColor(b);
  const markerAlt = mix(marker, "#FFFFFF", 0.45);
  setPlayerBrand({ name: team.name, primary: b.primary, secondary: b.secondary, accent: b.accent, tertiary: b.tertiary, marker, markerAlt });
  if (typeof document === "undefined") return;
  const root = document.documentElement.style;
  root.setProperty("--team-primary", b.primary);
  root.setProperty("--team-secondary", b.secondary);
  root.setProperty("--team-accent", b.accent);
  root.setProperty("--team-tertiary", b.tertiary);
  root.setProperty("--team-marker", marker);
  root.setProperty("--team-on-primary", inkOn(b.primary));
}

export { TIERS, SLOT_BY_KEY };
