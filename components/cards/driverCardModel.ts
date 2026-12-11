// Display model for driver trading cards, shared by every screen that shows a
// driver card (team creation, driver market, Drivers screen, post-race award).
//
// READ-ONLY: it reads the driver's gameplay attributes and the Driver of the
// Week boost state and never writes to either.
//
//   Card attribute   Source
//   PACE             driver.pace
//   QUALIFYING       driver.quali
//   RACECRAFT        driver.racecraft
//   CONSISTENCY      driver.consistency
//   EXPERIENCE       experienceOf(driver): career starts (game/driverDevelopment.js)
//   TYRE MANAGEMENT  driver.tyre
//   OVR              computeOVR(driver): the game's weighted rating over its eight
//                    attributes (DEV_ATTRIBUTES), plus any active Driver of the Week boost
//
// Rarity is derived from ratings and awards only. It never affects gameplay.

import { getDriverNumber } from '../../data/drivers.js';
import { getDriverNationality } from '../../utils/driverProfileModel.js';
import { TEAM_COLORS } from '../../utils/championshipModel.js';
import { experienceOf } from '../../game/driverDevelopment.js';
import { baseOVR, displayAttr, potentialRating, ratingSummary, toUnits } from '../../game/driverRatings.js';
import { getActiveBoost, awardTypeOf } from '../../game/driverOfTheWeek.js';
import { featuredAward, awardDef, awardWhen } from '../../game/awards/index.js';

export type CardDriver = {
  name: string; roleLabel?: string; signingFee?: number; salary?: number; category?: string;
  pace?: number; quali?: number; racecraft?: number; consistency?: number; tyre?: number; age?: number;
  potentialCeiling?: number; overallRating?: () => number; dev?: any; contractYearsRemaining?: number;
  parentTeam?: string; series?: string; seriesTeam?: string; affiliation?: string;
};

/** Award editions (game/awards/awardDefinitions.js): a special finish over the rating-based rarity. */
export type Edition = 'dotw' | 'ydotw' | 'dotm' | 'doty' | 'champion' | 'futurestar';
export type Rarity = 'legendary' | 'elite' | 'worldclass' | 'special' | 'standard' | Edition;
type BaseRarity = Exclude<Rarity, Edition>;

/** Card finish for each award type. */
export const EDITION_FOR_AWARD: Record<string, Edition> = { dotw: 'dotw', ydotw: 'ydotw', dotm: 'dotm', doty: 'doty', wdc: 'champion', futurestar: 'futurestar' };
export const editionOf = (award: any): Edition | null => (award ? EDITION_FOR_AWARD[awardTypeOf(award)] ?? null : null);
export const isEdition = (r: string): r is Edition => ['dotw', 'ydotw', 'dotm', 'doty', 'champion', 'futurestar'].includes(r);

/** Order matters: the first matching rule wins. Award editions are applied separately (they override). */
export const RARITY_RULES: { id: BaseRarity; minOvr?: number; test?: (ovr: number, d: CardDriver) => boolean }[] = [
  // Base OVR on the rating scale (max 95; game/driverRatings.js)
  { id: 'legendary', minOvr: 93 },
  { id: 'elite', minOvr: 90 },
  { id: 'worldclass', minOvr: 87 },
  { id: 'special', test: (ovr, d) => potentialRating(d) - ovr >= 9 },
  { id: 'standard' },
];

export const RARITY_INFO: Record<Rarity, { label: string; blurb: string }> = {
  legendary: { label: 'Legendary', blurb: 'Base OVR 93 to 95. Generational talent.' },
  elite: { label: 'Elite', blurb: 'Base OVR 90 to 92. The very top of the grid.' },
  worldclass: { label: 'World Class', blurb: 'Base OVR 87 to 89. Proven front-runners.' },
  special: { label: 'Special', blurb: 'Prospect with potential at least 9 above current Base OVR.' },
  standard: { label: 'Standard', blurb: 'Solid grid talent.' },
  dotw: { label: 'In-Form', blurb: 'Driver of the Week edition: +2 OVR for the next race weekend.' },
  ydotw: { label: 'Young Talent In-Form', blurb: 'Young Driver of the Week edition: +1 OVR next weekend and faster development for three rounds.' },
  dotm: { label: 'Monthly Performer', blurb: 'Driver of the Month edition: +1 OVR for the whole following month.' },
  doty: { label: 'Driver of the Year', blurb: 'Season award: +1 permanent OVR and +1 potential.' },
  champion: { label: 'World Champion', blurb: 'World Drivers\' Champion: +2 permanent OVR and +4 potential.' },
  futurestar: { label: 'Future Star', blurb: 'Best young driver of the season: +1 OVR, +3 potential, faster development.' },
};

/** Spotlight colour behind an enlarged card, per rarity / edition. */
export const RARITY_SPOT: Record<string, string> = {
  legendary: '#a99bff', elite: '#e2bd62', worldclass: '#b8c7dc', special: '#b79aff', standard: '#d7dbe0',
  dotw: '#c08cff', ydotw: '#4fe3c1', dotm: '#e8875a', doty: '#6fa8ff', champion: '#f5c84c', futurestar: '#ff6fd8',
};

export type CardStat = { key: string; short: string; label: string; value: number | null; range?: [number, number] | null };

const TEAM_ALIASES: Record<string, string> = {
  'Red Bull': 'Red Bull Racing', Aston: 'Aston Martin', RB: 'Racing Bulls', Sauber: 'Audi', 'Kick Sauber': 'Audi',
};
const SERIES_CODES: Record<string, string> = { F1: 'F1', F2: 'F2', F3: 'F3', WEC: 'WEC', INDYCAR: 'IND' };
const LINK_SEATS: Record<string, string> = { academy: 'junior', reserve: 'test driver', works: 'works driver', partner: 'partner driver' };
const TEAM_CODES: Record<string, string> = {
  'Red Bull Racing': 'RBR', Ferrari: 'FER', McLaren: 'MCL', Mercedes: 'MER', 'Aston Martin': 'AMR', Williams: 'WIL',
  Alpine: 'ALP', Haas: 'HAA', 'Racing Bulls': 'RCB', Audi: 'AUD', Cadillac: 'CAD',
};

export function baseOverall(d: CardDriver) {
  try { return baseOVR(d); } catch { /* fall through */ }
  if (typeof d.overallRating === 'function') { const v = d.overallRating(); if (Number.isFinite(v)) return Math.round(v); }
  return Math.round(((d.pace ?? 0) + (d.quali ?? 0) + (d.racecraft ?? 0) + (d.consistency ?? 0)) / 4);
}

export function rarityFor(ovr: number, d: CardDriver): BaseRarity {
  for (const r of RARITY_RULES) {
    if (r.minOvr != null && ovr >= r.minOvr) return r.id;
    if (r.test && r.test(ovr, d)) return r.id;
    if (r.minOvr == null && !r.test) return r.id;
  }
  return 'standard';
}

export function cardStats(d: CardDriver): CardStat[] {
  return [
    { key: 'pace', short: 'PAC', label: 'Pace', value: displayAttr(d, 'pace') },
    { key: 'quali', short: 'QUA', label: 'Qualifying', value: displayAttr(d, 'quali') },
    { key: 'racecraft', short: 'RCR', label: 'Racecraft', value: displayAttr(d, 'racecraft') },
    { key: 'consistency', short: 'CON', label: 'Consistency', value: displayAttr(d, 'consistency') },
    { key: 'experience', short: 'EXP', label: 'Experience', value: experienceOf(d) },
    { key: 'tyre', short: 'TYR', label: 'Tyre management', value: displayAttr(d, 'tyre') },
  ];
}

export function teamInfo(d: CardDriver, teamName?: string | null) {
  const role = d.roleLabel ?? '';
  if (teamName) {
    const team = TEAM_ALIASES[teamName] ?? teamName;
    return { team, code: TEAM_CODES[team] ?? team.slice(0, 3).toUpperCase(), role: 'RACE', seat: 'Race seat', color: (TEAM_COLORS as Record<string, string>)[team] ?? '#8a8f98' };
  }
  // Team-affiliated driver not in an F1 seat: show their series, in the parent team's colour.
  if (d.parentTeam && !/\s(Race|Reserve)$/.test(role)) {
    const parent = TEAM_ALIASES[d.parentTeam] ?? d.parentTeam;
    const code = SERIES_CODES[d.series ?? ''] ?? 'AFF';
    return {
      team: d.series === 'F1' ? `${parent} · ${d.seriesTeam?.replace(/^.*\((.+)\)$/, '$1') || 'test'}` : `${code} · ${d.seriesTeam ?? ''}`,
      code,
      role: code,
      seat: `${parent} ${LINK_SEATS[d.affiliation ?? ''] ?? 'affiliate'}`,
      color: (TEAM_COLORS as Record<string, string>)[parent] ?? '#8a8f98',
    };
  }
  const f2 = role.match(/^F2\s*\((.+)\)$/);
  if (f2 || d.category === 'F2') return { team: f2 ? `F2 · ${f2[1]}` : 'F2', code: 'F2', role: 'F2', seat: 'Junior', color: '#8a8f98' };
  if (/free agent/i.test(role) || d.category === 'FREE') return { team: 'Free agent', code: 'FA', role: 'FA', seat: 'Free agent', color: '#8a8f98' };
  const m = role.match(/^(.*?)\s+(Race|Reserve)$/);
  const raw = m ? m[1] : role;
  const team = TEAM_ALIASES[raw] ?? raw;
  const reserve = m?.[2] === 'Reserve';
  return {
    team: team || 'Free agent',
    code: TEAM_CODES[team] ?? (team || 'FA').slice(0, 3).toUpperCase(),
    role: reserve ? 'RES' : 'RACE',
    seat: reserve ? 'Reserve' : 'Race seat',
    color: (TEAM_COLORS as Record<string, string>)[team] ?? '#8a8f98',
  };
}

export type CardOptions = {
  /** Game state, for the Driver of the Week boost. Omit for a plain card. */
  appState?: any;
  /** Override the constructor shown (e.g. the player's own team name). */
  teamName?: string | null;
  teamColor?: string | null;
  /** Short tag under the rating (RACE, RES, F2, F3…). */
  role?: string | null;
  /**
   * Overall to show instead of computeOVR, for screens that rate drivers on
   * their own scale (the academy uses transferMarket.overall). Display only.
   */
  overall?: number | null;
  /** Fee shown at the bottom. Default: signing fee, else salary. null hides it. */
  fee?: number | null;
  feeLabel?: string;
  /**
   * Scouting view from game/transferMarket.scoutView. When given, OVR and
   * attributes show only what the team has scouted (ranges or '?').
   */
  scout?: { overall: number | number[] | null; potential?: number | number[] | null; attrs: Record<string, number | number[] | null>; level: number } | null;
  /**
   * A historic award record (any type): the card is dressed as that edition and
   * shows the OVR the driver had when they earned it. Without it, a card with
   * appState shows the driver's most prestigious currently relevant edition.
   */
  award?: any;
};

export function cardModel(d: CardDriver, opts: CardOptions = {}) {
  const parts = d.name.trim().split(/\s+/);
  const nat = getDriverNationality(d);
  const number = getDriverNumber(d);
  const base = opts.overall ?? baseOverall(d);
  const active = opts.appState ? getActiveBoost(opts.appState, d.name) : null;
  // Edition: the given historic award, else the most prestigious relevant one (game/awards featuredAward)
  const award = opts.award ?? (opts.appState ? featuredAward(opts.appState, d.name) : null) ?? active?.award ?? null;
  const edition = editionOf(award);
  // A historic temporary award card shows its boost; season awards carry none (their reward is permanent)
  const boost = opts.award ? (opts.award.boost ?? 0) : active?.amount ?? 0;
  // Form is public (it comes from results), so it shows even on unscouted cards
  const rating = opts.overall == null ? ratingSummary(d as any, { boost: active ? active.amount : 0 }) : null;
  const form = rating?.form ?? null;
  const formMod = opts.award ? 0 : form?.modifier ?? 0;
  const ovr = base + formMod + (active ? active.amount : 0);
  const info = teamInfo(d, opts.teamName);
  let stats = cardStats(d);
  let ovrText = String(opts.award ? (opts.award.baseOvr ?? base) + boost : ovr);
  let scouted = true;

  if (opts.scout) {
    const sv = opts.scout;
    scouted = sv.level >= 3;
    const o = sv.overall;
    ovrText = o == null ? '?' : Array.isArray(o) ? `${o[0] + formMod}+` : String(o + formMod + (active ? active.amount : 0));
    stats = stats.map((s) => {
      if (s.key === 'experience') return s; // public record: career starts
      const v = sv.attrs?.[s.key];
      if (v == null) return { ...s, value: null, range: null };
      if (Array.isArray(v)) return { ...s, value: Math.round((v[0] + v[1]) / 2), range: v as [number, number] };
      return { ...s, value: v };
    });
  }

  // Partly scouted drivers: rarity from the scouted ranges (their midpoints), never from the hidden true values
  const mid = (v: number | number[] | null | undefined) => (Array.isArray(v) ? Math.round((v[0] + v[1]) / 2) : v ?? undefined);
  // Nothing scouted yet: plain Standard finish rather than a guess
  const knownOvr = opts.scout ? (mid(opts.scout.overall) ?? 0) : base;
  const scoutPot = mid(opts.scout?.potential);
  const rarityDriver = opts.scout ? { ...d, potentialCeiling: scoutPot == null ? undefined : toUnits(scoutPot) } : d;
  const rarity: Rarity = edition ?? rarityFor(knownOvr, rarityDriver);
  const def = award ? awardDef(awardTypeOf(award)) : null;

  return {
    name: d.name,
    first: parts.length > 1 ? parts.slice(0, -1).join(' ') : '',
    last: parts[parts.length - 1],
    ovr, ovrText, baseOvr: opts.award ? (opts.award.baseOvr ?? base) : base,
    boost, weekendsLeft: active?.weekendsLeft ?? 0, award,
    /** Award edition shown on the card, with its award name and when it was earned. */
    edition: edition && def ? { id: edition, name: RARITY_INFO[edition].label, award: def.banner ?? def.name, badge: def.badge, when: awardWhen(award) } : null,
    /** Which award the live boost comes from (it may differ from the edition shown). */
    boostType: active?.type ?? null,
    /** Form tier and its modifier (Effective OVR = Base OVR + form + boost). */
    form, formMod,
    potential: rating?.potential ?? null,
    originalPotential: rating?.originalPotential ?? null,
    potentialChange: rating?.potentialChange ?? 0,
    potentialTrend: rating?.potentialTrend ?? 'stable',
    rarity,
    /** The rating-based rarity underneath an award edition. */
    baseRarity: rarityFor(knownOvr, rarityDriver),
    stats, scouted,
    fee: opts.fee === null ? null : opts.fee ?? d.signingFee ?? d.salary ?? 0,
    feeLabel: opts.feeLabel ?? null,
    number: number === '--' ? null : number,
    nationality: nat ? { code: nat.code, country: nat.country as string | null, flag: nat.flag } : null,
    age: d.age,
    contractYears: d.contractYearsRemaining ?? null,
    ...info,
    ...(opts.teamColor ? { color: opts.teamColor } : {}),
    ...(opts.role ? { role: opts.role } : {}),
  };
}
export type CardModel = ReturnType<typeof cardModel>;
