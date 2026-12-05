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
import { computeOVR, experienceOf } from '../../game/driverDevelopment.js';
import { getActiveBoost } from '../../game/driverOfTheWeek.js';

export type CardDriver = {
  name: string; roleLabel?: string; signingFee?: number; salary?: number; category?: string;
  pace?: number; quali?: number; racecraft?: number; consistency?: number; tyre?: number; age?: number;
  potentialCeiling?: number; overallRating?: () => number; dev?: any; contractYearsRemaining?: number;
};

export type Rarity = 'legendary' | 'elite' | 'worldclass' | 'special' | 'standard' | 'dotw';

/** Order matters: the first matching rule wins. DOTW is applied separately (it overrides). */
export const RARITY_RULES: { id: Exclude<Rarity, 'dotw'>; minOvr?: number; test?: (ovr: number, d: CardDriver) => boolean }[] = [
  { id: 'legendary', minOvr: 96 },
  { id: 'elite', minOvr: 93 },
  { id: 'worldclass', minOvr: 89 },
  { id: 'special', test: (ovr, d) => Number.isFinite(d.potentialCeiling) && (d.potentialCeiling as number) - ovr >= 10 },
  { id: 'standard' },
];

export const RARITY_INFO: Record<Rarity, { label: string; blurb: string }> = {
  legendary: { label: 'Legendary', blurb: 'Overall 96+. Generational talent.' },
  elite: { label: 'Elite', blurb: 'Overall 93 to 95. The very top of the grid.' },
  worldclass: { label: 'World Class', blurb: 'Overall 89 to 92. Proven front-runners.' },
  special: { label: 'Special', blurb: 'Prospect with potential at least 10 above current overall.' },
  standard: { label: 'Standard', blurb: 'Solid grid talent.' },
  dotw: { label: 'Driver of the Week', blurb: 'Special edition: carries a temporary rating boost for the next race weekend.' },
};

export type CardStat = { key: string; short: string; label: string; value: number | null; range?: [number, number] | null };

const TEAM_ALIASES: Record<string, string> = {
  'Red Bull': 'Red Bull Racing', Aston: 'Aston Martin', RB: 'Racing Bulls', Sauber: 'Audi', 'Kick Sauber': 'Audi',
};
const TEAM_CODES: Record<string, string> = {
  'Red Bull Racing': 'RBR', Ferrari: 'FER', McLaren: 'MCL', Mercedes: 'MER', 'Aston Martin': 'AMR', Williams: 'WIL',
  Alpine: 'ALP', Haas: 'HAA', 'Racing Bulls': 'RCB', Audi: 'AUD', Cadillac: 'CAD',
};

export function baseOverall(d: CardDriver) {
  try { return computeOVR(d); } catch { /* fall through */ }
  if (typeof d.overallRating === 'function') { const v = d.overallRating(); if (Number.isFinite(v)) return Math.round(v); }
  return Math.round(((d.pace ?? 0) + (d.quali ?? 0) + (d.racecraft ?? 0) + (d.consistency ?? 0)) / 4);
}

export function rarityFor(ovr: number, d: CardDriver): Exclude<Rarity, 'dotw'> {
  for (const r of RARITY_RULES) {
    if (r.minOvr != null && ovr >= r.minOvr) return r.id;
    if (r.test && r.test(ovr, d)) return r.id;
    if (r.minOvr == null && !r.test) return r.id;
  }
  return 'standard';
}

export function cardStats(d: CardDriver): CardStat[] {
  const r = (v?: number) => Math.round(v ?? 0);
  return [
    { key: 'pace', short: 'PAC', label: 'Pace', value: r(d.pace) },
    { key: 'quali', short: 'QUA', label: 'Qualifying', value: r(d.quali) },
    { key: 'racecraft', short: 'RCR', label: 'Racecraft', value: r(d.racecraft) },
    { key: 'consistency', short: 'CON', label: 'Consistency', value: r(d.consistency) },
    { key: 'experience', short: 'EXP', label: 'Experience', value: experienceOf(d) },
    { key: 'tyre', short: 'TYR', label: 'Tyre management', value: r(d.tyre) },
  ];
}

export function teamInfo(d: CardDriver, teamName?: string | null) {
  const role = d.roleLabel ?? '';
  if (teamName) {
    const team = TEAM_ALIASES[teamName] ?? teamName;
    return { team, code: TEAM_CODES[team] ?? team.slice(0, 3).toUpperCase(), role: 'RACE', seat: 'Race seat', color: (TEAM_COLORS as Record<string, string>)[team] ?? '#8a8f98' };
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
  /** Force the Driver of the Week edition for a historic award card. */
  award?: any;
};

export function cardModel(d: CardDriver, opts: CardOptions = {}) {
  const parts = d.name.trim().split(/\s+/);
  const nat = getDriverNationality(d);
  const number = getDriverNumber(d);
  const base = opts.overall ?? baseOverall(d);
  const active = opts.appState ? getActiveBoost(opts.appState, d.name) : null;
  const award = opts.award ?? active?.award ?? null;
  const boost = opts.award ? (opts.award.boost ?? 0) : active?.amount ?? 0;
  const ovr = base + (active ? active.amount : 0);
  const info = teamInfo(d, opts.teamName);
  let stats = cardStats(d);
  let ovrText = String(opts.award ? (opts.award.baseOvr ?? base) + boost : ovr);
  let scouted = true;

  if (opts.scout) {
    const sv = opts.scout;
    scouted = sv.level >= 3;
    const o = sv.overall;
    ovrText = o == null ? '?' : Array.isArray(o) ? `${o[0]}+` : String(o + (active ? active.amount : 0));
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
  const rarityDriver = opts.scout ? { ...d, potentialCeiling: mid(opts.scout.potential) } : d;
  const rarity: Rarity = award && (opts.award || active) ? 'dotw' : rarityFor(knownOvr, rarityDriver);

  return {
    name: d.name,
    first: parts.length > 1 ? parts.slice(0, -1).join(' ') : '',
    last: parts[parts.length - 1],
    ovr, ovrText, baseOvr: opts.award ? (opts.award.baseOvr ?? base) : base,
    boost, weekendsLeft: active?.weekendsLeft ?? 0, award,
    rarity,
    /** The rating-based rarity underneath a DOTW edition. */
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
