/**
 * View model for the Teams screen: one entry per constructor with its identity,
 * championship standing, car ratings, lineup, recent form and how it stacks up
 * against the player's team. Pure derivation from game state, no side effects.
 */
import { buildChampionship } from '../../utils/championshipModel.js';
import { computeTeamBreakdown } from '../../utils/teamRating.js';
import { brandingFor, markerColor } from '../../utils/teamBranding.js';
import { teamHistory } from '../../game/engineer/teamIntel.js';
import { getDriverHeadshotUrl } from '../../data/drivers.js';

export type Pillar = { key: string; label: string; hint: string };
export const PILLARS: Pillar[] = [
  { key: 'carPerf', label: 'Car performance', hint: 'Base pace of the package' },
  { key: 'aero', label: 'Aerodynamics', hint: 'Downforce and cornering' },
  { key: 'mechanicalGrip', label: 'Mechanical grip', hint: 'Chassis, slow corners, tyre care' },
  { key: 'reliability', label: 'Reliability', hint: 'Chance of finishing' },
  { key: 'driverPair', label: 'Driver pairing', hint: 'Combined driver strength' },
  { key: 'devRate', label: 'Development rate', hint: 'How fast the car improves' },
  { key: 'teamOps', label: 'Operations', hint: 'Balance of the package' },
];

export type FormChip = { round: number; name: string; pos: number | null; retired: boolean; points: number };
export type LineupDriver = { name: string; surname: string; ovr: number; headshot: string; pos: number | null; points: number; reserve: boolean; number?: number | string };
export type Threat = 'you' | 'rival' | 'ahead' | 'behind';

export type TeamView = {
  name: string;
  isPlayer: boolean;
  branding: any;
  color: string;
  powerUnit: string;
  pos: number | null;
  points: number;
  wins: number;
  podiums: number;
  poles: number;
  dnfs: number;
  posChange: number | null;
  form: FormChip[];
  breakdown: Record<string, number> & { overall: number };
  ovrRank: number;
  lineup: LineupDriver[];
  gapToPlayer: number | null; // their points minus ours
  threat: Threat;
  team: any;
};

const surname = (n: string) => String(n || '').split(' ').slice(-1)[0];
const driverOvr = (d: any) => (typeof d?.overallRating === 'function' ? d.overallRating() : Math.round(((d?.pace || 80) + (d?.quali || 80) + (d?.racecraft || 80) + (d?.consistency || 80)) / 4));

export function buildTeamsView(state: any) {
  const champ = buildChampionship(state);
  const playerName = state.team?.name;
  const live = [state.team, ...(state.aiTeams || [])].filter(Boolean);
  const rowOf = new Map(champ.teams.map((t: any) => [t.name, t]));
  const driverRow = new Map(champ.drivers.map((d: any) => [d.name, d]));
  const started = champ.completed > 0;
  const me: any = rowOf.get(playerName);

  const views: TeamView[] = live.map((team: any) => {
    const row: any = rowOf.get(team.name) || {};
    const branding = brandingFor(state, team.name);
    const raw = computeTeamBreakdown(team) as any;
    const breakdown = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Math.round(Number(v) || 0)])) as any;
    const lineup: LineupDriver[] = [
      ...(team.drivers || []).map((d: any) => ({ d, reserve: false })),
      ...(team.reserveDriver ? [{ d: team.reserveDriver, reserve: true }] : []),
    ].map(({ d, reserve }) => {
      const r: any = driverRow.get(d.name);
      return { name: d.name, surname: surname(d.name), ovr: driverOvr(d), headshot: getDriverHeadshotUrl(d), pos: started && r ? r.pos : null, points: r?.points || 0, reserve, number: d.number };
    });
    const form: FormChip[] = (row.races || []).slice(-5).map((r: any) => ({ round: r.round, name: r.name, pos: r.bestPos ?? null, retired: !!r.retired, points: r.points || 0 }));
    const gap = started && me && team.name !== playerName ? (row.points || 0) - (me.points || 0) : null;
    return {
      name: team.name,
      isPlayer: team.name === playerName,
      branding,
      color: branding ? markerColor(branding) : '#85858b',
      powerUnit: team.powerUnit || team.specs?.powerUnit || (team.name === playerName ? 'Customer' : '—'),
      pos: started ? row.pos ?? null : null,
      points: row.points || 0,
      wins: row.wins || 0,
      podiums: row.podiums || 0,
      poles: row.poles || 0,
      dnfs: row.dnfs || 0,
      posChange: row.posChange ?? null,
      form,
      breakdown,
      ovrRank: 0,
      lineup,
      gapToPlayer: gap,
      threat: 'behind',
      team,
    };
  });

  // Car rating rank and pre-season order.
  [...views].sort((a, b) => b.breakdown.overall - a.breakdown.overall).forEach((v, i) => { v.ovrRank = i + 1; });
  const ordered = started
    ? [...views].sort((a, b) => (a.pos ?? 99) - (b.pos ?? 99))
    : [...views].sort((a, b) => b.breakdown.overall - a.breakdown.overall);

  // Threat: the two teams either side of us (or within reach on points), otherwise ahead/behind.
  const myIdx = ordered.findIndex((v) => v.isPlayer);
  const reach = Math.max(15, champ.remaining * 8);
  ordered.forEach((v, i) => {
    if (v.isPlayer) { v.threat = 'you'; return; }
    const close = Math.abs(i - myIdx) <= 1 || (v.gapToPlayer != null && Math.abs(v.gapToPlayer) <= reach && Math.abs(i - myIdx) <= 2);
    v.threat = close ? 'rival' : i < myIdx ? 'ahead' : 'behind';
  });

  return { teams: ordered, champ, started, player: views.find((v) => v.isPlayer) || null };
}

export const THREAT_LABEL: Record<Threat, string> = { you: 'Your team', rival: 'Direct rival', ahead: 'Ahead of you', behind: 'Behind you' };

/** Grid average for each pillar (used when the player's own team is selected). */
export function gridAverage(teams: TeamView[]) {
  const out: Record<string, number> = {};
  for (const p of PILLARS) out[p.key] = Math.round(teams.reduce((s, t) => s + (t.breakdown[p.key] || 0), 0) / Math.max(1, teams.length));
  out.overall = Math.round(teams.reduce((s, t) => s + t.breakdown.overall, 0) / Math.max(1, teams.length));
  return out;
}

const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`;

/** Plain-language scouting notes for one team, read against the player's team. */
export function scoutingNotes(state: any, t: TeamView, player: TeamView | null, all: TeamView[], started: boolean) {
  const notes: { tone: 'good' | 'bad' | 'neutral'; text: string }[] = [];
  const ref = t.isPlayer ? gridAverage(all) : player?.breakdown;
  if (ref) {
    const deltas = PILLARS.map((p) => ({ p, d: (t.breakdown[p.key] || 0) - (ref[p.key] || 0) })).sort((a, b) => b.d - a.d);
    const best = deltas[0];
    const worst = deltas[deltas.length - 1];
    const who = t.isPlayer ? 'the grid average' : 'us';
    if (best && best.d >= 2) notes.push({ tone: t.isPlayer ? 'good' : 'bad', text: `${t.isPlayer ? 'Our' : 'Their'} biggest edge is ${best.p.label.toLowerCase()}: ${best.d} points above ${who}.` });
    if (worst && worst.d <= -2) notes.push({ tone: t.isPlayer ? 'bad' : 'good', text: `${t.isPlayer ? 'We are' : 'They are'} weakest on ${worst.p.label.toLowerCase()}, ${Math.abs(worst.d)} points below ${who}.` });
    if (!t.isPlayer && player) {
      const d = t.breakdown.overall - player.breakdown.overall;
      notes.push({ tone: d > 0 ? 'bad' : d < 0 ? 'good' : 'neutral', text: d === 0 ? 'Overall rating is level with ours.' : `Overall rating is ${Math.abs(d)} ${d > 0 ? 'above' : 'below'} ours (${ordinal(t.ovrRank)} on the grid).` });
    }
  }

  if (started) {
    if (!t.isPlayer && t.gapToPlayer != null) {
      const g = t.gapToPlayer;
      notes.push({ tone: g > 0 ? 'bad' : 'good', text: g === 0 ? 'Level with us on points.' : `${Math.abs(g)} points ${g > 0 ? 'ahead of' : 'behind'} us in the constructors' standings.` });
    }
    if (t.pos != null && t.breakdown && t.ovrRank - t.pos >= 2) notes.push({ tone: t.isPlayer ? 'good' : 'neutral', text: `Scoring above their car: ${ordinal(t.pos)} on points with the ${ordinal(t.ovrRank)}-rated package.` });
    if (t.pos != null && t.pos - t.ovrRank >= 2) notes.push({ tone: t.isPlayer ? 'bad' : 'neutral', text: `Underperforming: ${ordinal(t.ovrRank)}-rated car but ${ordinal(t.pos)} on points.` });
    if (t.dnfs >= 3) notes.push({ tone: t.isPlayer ? 'bad' : 'good', text: `${t.dnfs} retirements this season. Reliability is costing points.` });
    const last3 = t.form.slice(-3);
    if (last3.length === 3) {
      const pts = last3.reduce((s, r) => s + r.points, 0);
      if (pts >= 30) notes.push({ tone: t.isPlayer ? 'good' : 'bad', text: `In form: ${pts} points from the last three races.` });
      else if (pts === 0) notes.push({ tone: t.isPlayer ? 'bad' : 'good', text: 'No points from the last three races.' });
    }
  } else {
    notes.push({ tone: 'neutral', text: 'No races yet. Notes on results and form appear after the opening Grand Prix.' });
  }
  return notes.slice(0, 6);
}

/** Head-to-head against the player's team from recorded race results. */
export function headToHead(state: any, t: TeamView, playerName: string) {
  if (t.isPlayer) return null;
  const season = state.season?.year || 1;
  const h = teamHistory({ raceHistory: (state.raceHistory || []).filter((r: any) => (r.season ?? 1) === season) }, t.name, playerName);
  if (!h) return null;
  return h as { races: number; aheadOfUs: number; behindUs: number; retirements: number; gainedPerRace: number | null; avgStops: number | null; avgBest: number | null; recent: { round: number; name: string; circuit: string; best: number; ourBest: number | null; aheadOfUs: boolean | null; points: number }[] };
}
