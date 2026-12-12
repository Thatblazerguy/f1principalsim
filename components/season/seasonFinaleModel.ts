/*
 * Season finale data: who won, how the player's team did and the moments
 * worth replaying, all derived from the season's race records
 * (game/raceHistory.js) through the championship model.
 */
import { buildChampionship, GP_POINTS } from '../../utils/championshipModel.js';
import { SPRINT_POINTS } from '../../game/raceHistory.js';

export type MomentTone = 'high' | 'low' | 'grid';
export interface FinaleMoment {
  id: string;
  kind: string;
  tone: MomentTone;
  round: number;
  race: string;
  title: string;
  detail: string;
  stat?: string;
  score: number;
}

export interface SeasonFinaleData {
  season: number;
  completed: number;
  totalRounds: number;
  driverChampion: any | null;
  driverRunnerUp: any | null;
  driverMargin: number;
  clinch: { round: number; race: string; remaining: number } | null;
  constructorChampion: any | null;
  constructorRunnerUp: any | null;
  constructorMargin: number;
  driversTop3: any[];
  constructorsTop3: any[];
  player: {
    team: string;
    pos: number | null;
    points: number;
    wins: number;
    podiums: number;
    poles: number;
    dnfs: number;
    expectedPos: number | null;
    delta: number | null;
    grade: string;
    headline: string;
    progression: { round: number; pos: number | null }[];
    leadDriver: any | null;
    isConstructorChampion: boolean;
    hasDriverChampion: boolean;
  } | null;
  moments: FinaleMoment[];
}

const P = (n: number) => `P${n}`;
const surname = (name: string) => String(name || '').split(' ').slice(-1)[0];

/** Grade the team against where its car should have finished. */
function gradeSeason(pos: number | null, expected: number | null): { grade: string; headline: string; delta: number | null } {
  if (!pos) return { grade: '–', headline: 'No classified results this season', delta: null };
  if (pos === 1) return { grade: 'A+', headline: 'Constructors’ champions', delta: expected ? expected - pos : null };
  if (!expected) return { grade: pos <= 3 ? 'A' : pos <= 6 ? 'B' : 'C', headline: `Finished ${P(pos)} in the constructors’ championship`, delta: null };
  const delta = expected - pos;
  if (delta >= 2) return { grade: 'A+', headline: `Beat the car by ${delta} places`, delta };
  if (delta === 1) return { grade: 'A', headline: 'Finished one place above the car’s pace', delta };
  if (delta === 0) return { grade: pos <= 3 ? 'A−' : 'B', headline: 'Got everything the car had to give', delta };
  if (delta === -1) return { grade: 'C', headline: 'One place short of the car’s potential', delta };
  return { grade: 'D', headline: `${-delta} places short of the car’s potential`, delta };
}

export function buildSeasonFinale(state: any, season: number = state?.season?.year || 1): SeasonFinaleData {
  const champ: any = buildChampionship(state, { season });
  const drivers: any[] = champ.drivers || [];
  const teams: any[] = champ.teams || [];
  const gps: any[] = champ.grandsPrix || [];
  const playerTeam: string | null = state?.team?.name || null;

  const driverChampion = drivers[0] || null;
  const driverRunnerUp = drivers[1] || null;
  const constructorChampion = teams[0] || null;
  const constructorRunnerUp = teams[1] || null;

  // When the title was mathematically sealed: the leader's gap after a round is
  // more than the most anyone could still score.
  let clinch: SeasonFinaleData['clinch'] = null;
  const maxPerRound = (GP_POINTS[0] || 25) + (champ.hasSprints ? SPRINT_POINTS[0] || 8 : 0);
  const totalRounds = Math.max(champ.totalRounds || 0, gps.length);
  if (driverChampion) {
    const rounds = champ.progression?.rounds || [];
    for (let i = 0; i < rounds.length; i++) {
      const snap = champ.progression.drivers[i] || {};
      const lead = snap[driverChampion.name]?.points ?? 0;
      const chaser = Math.max(0, ...Object.entries(snap).filter(([n]) => n !== driverChampion.name).map(([, v]: any) => v.points || 0));
      const remaining = totalRounds - (i + 1);
      if (lead - chaser > remaining * maxPerRound) {
        clinch = { round: rounds[i].round, race: rounds[i].name, remaining };
        break;
      }
    }
  }

  // ── The player's team ──
  let player: SeasonFinaleData['player'] = null;
  if (playerTeam) {
    const row = teams.find((t) => t.name === playerTeam) || null;
    const pos = row && champ.completed > 0 ? row.pos : null;
    const all = [state.team, ...(state.aiTeams || [])].filter(Boolean);
    const expected = state.team ? all.filter((t: any) => (t.carPerformance || 0) > (state.team.carPerformance || 0)).length + 1 : null;
    const g = gradeSeason(pos, expected);
    const progression = (champ.progression?.rounds || []).map((r: any, i: number) => ({ round: r.round, pos: champ.progression.teams[i]?.[playerTeam]?.pos ?? null }));
    const leadDriver = drivers.filter((d) => d.team === playerTeam).sort((a, b) => a.pos - b.pos)[0] || null;
    player = {
      team: playerTeam,
      pos,
      points: row?.points || 0,
      wins: row?.wins || 0,
      podiums: row?.podiums || 0,
      poles: row?.poles || 0,
      dnfs: row?.dnfs || 0,
      expectedPos: expected,
      delta: g.delta,
      grade: g.grade,
      headline: g.headline,
      progression,
      leadDriver,
      isConstructorChampion: constructorChampion?.name === playerTeam,
      hasDriverChampion: driverChampion?.team === playerTeam,
    };
  }

  return {
    season,
    completed: champ.completed || gps.length,
    totalRounds,
    driverChampion,
    driverRunnerUp,
    driverMargin: driverChampion && driverRunnerUp ? driverChampion.points - driverRunnerUp.points : 0,
    clinch,
    constructorChampion,
    constructorRunnerUp,
    constructorMargin: constructorChampion && constructorRunnerUp ? constructorChampion.points - constructorRunnerUp.points : 0,
    driversTop3: drivers.slice(0, 3),
    constructorsTop3: teams.slice(0, 3),
    player,
    moments: findMoments(gps, playerTeam),
  };
}

/**
 * The season's best moments: mostly the player's team (wins, one-twos,
 * charges through the field, wet-weather drives, streaks), one honest low
 * point, and the grid's standout drives.
 */
export function findMoments(gps: any[], playerTeam: string | null, limit = 6): FinaleMoment[] {
  const out: FinaleMoment[] = [];
  const sorted = [...gps].sort((a, b) => a.round - b.round);
  const add = (m: Omit<FinaleMoment, 'id'>) => out.push({ ...m, id: `${m.kind}-${m.round}-${out.length}` });

  if (playerTeam) {
    const mine = (r: any) => (r.driverResults || []).filter((d: any) => d.team === playerTeam);
    let wins = 0;
    let bestNonWin: { pos: number; race: any; d: any } | null = null;
    let firstPole: { race: any; d: any } | null = null;
    let biggestCharge: { gain: number; race: any; d: any } | null = null;
    let wet: { race: any; d: any } | null = null;
    let streak = 0, bestStreak = 0, streakEnd: any = null;
    let worst: { race: any; ds: any[] } | null = null;

    for (const race of sorted) {
      const ds = mine(race);
      if (!ds.length) continue;
      const finishers = ds.filter((d: any) => !d.retired);
      const winner = finishers.find((d: any) => d.finishPos === 1);
      if (winner) {
        wins++;
        if (wins === 1) add({ kind: 'first-win', tone: 'high', round: race.round, race: race.name, title: `Victory at the ${shortRace(race.name)}`, detail: `${winner.name} took the team’s first win of the season${winner.gridPos ? ` from ${P(winner.gridPos)} on the grid` : ''}.`, stat: 'P1', score: 100 });
      }
      if (finishers.some((d: any) => d.finishPos === 1) && finishers.some((d: any) => d.finishPos === 2)) {
        const [a, b] = [...finishers].sort((x: any, y: any) => x.finishPos - y.finishPos);
        add({ kind: 'one-two', tone: 'high', round: race.round, race: race.name, title: `One-two at the ${shortRace(race.name)}`, detail: `${surname(a.name)} led ${surname(b.name)} home for a perfect team result.`, stat: '1–2', score: 110 });
      }
      for (const d of finishers) {
        if (d.finishPos > 1 && (!bestNonWin || d.finishPos < bestNonWin.pos)) bestNonWin = { pos: d.finishPos, race, d };
        if (d.gridPos && d.gridPos - d.finishPos >= 4 && (!biggestCharge || d.gridPos - d.finishPos > biggestCharge.gain)) biggestCharge = { gain: d.gridPos - d.finishPos, race, d };
        if (race.weather && race.weather !== 'dry' && d.finishPos <= 5 && (!wet || d.finishPos < wet.d.finishPos)) wet = { race, d };
      }
      const pole = ds.find((d: any) => d.gridPos === 1);
      if (pole && !firstPole) firstPole = { race, d: pole };
      if (ds.some((d: any) => d.points > 0)) { streak++; if (streak > bestStreak) { bestStreak = streak; streakEnd = race; } } else streak = 0;
      if (ds.length >= 2 && ds.every((d: any) => d.retired) && !worst) worst = { race, ds };
    }

    if (wins > 1) {
      const last = out.find((m) => m.kind === 'first-win');
      if (last) last.detail += ` ${wins} wins in all.`;
    }
    if (!wins && bestNonWin && bestNonWin.pos <= 10) {
      add({ kind: 'best', tone: 'high', round: bestNonWin.race.round, race: bestNonWin.race.name, title: `Season best at the ${shortRace(bestNonWin.race.name)}`, detail: `${bestNonWin.d.name} finished ${P(bestNonWin.pos)}, the team’s best result of the year.`, stat: P(bestNonWin.pos), score: 90 - bestNonWin.pos * 3 });
    }
    if (firstPole) add({ kind: 'pole', tone: 'high', round: firstPole.race.round, race: firstPole.race.name, title: `Pole at the ${shortRace(firstPole.race.name)}`, detail: `${firstPole.d.name} put the car on pole position.`, stat: 'POLE', score: 70 });
    if (biggestCharge) add({ kind: 'charge', tone: 'high', round: biggestCharge.race.round, race: biggestCharge.race.name, title: `Charge through the field`, detail: `${biggestCharge.d.name} went from ${P(biggestCharge.d.gridPos)} to ${P(biggestCharge.d.finishPos)} at the ${shortRace(biggestCharge.race.name)}.`, stat: `+${biggestCharge.gain}`, score: 50 + biggestCharge.gain * 3 });
    if (wet) add({ kind: 'wet', tone: 'high', round: wet.race.round, race: wet.race.name, title: `Master in the wet`, detail: `${wet.d.name} brought it home ${P(wet.d.finishPos)} in changeable conditions at the ${shortRace(wet.race.name)}.`, stat: P(wet.d.finishPos), score: 60 - wet.d.finishPos });
    if (bestStreak >= 4) add({ kind: 'streak', tone: 'high', round: streakEnd.round, race: streakEnd.name, title: `${bestStreak} races in the points`, detail: `The team’s longest scoring run, ending at the ${shortRace(streakEnd.name)}.`, stat: `×${bestStreak}`, score: 40 + bestStreak * 2 });
    if (worst) add({ kind: 'low', tone: 'low', round: worst.race.round, race: worst.race.name, title: `Double retirement`, detail: `Both cars out at the ${shortRace(worst.race.name)}: the low point of the year.`, stat: 'DNF', score: 30 });
  }

  // The grid's standout drives
  let dominant: { gap: number; race: any; d: any } | null = null;
  let comeback: { grid: number; race: any; d: any } | null = null;
  for (const race of sorted) {
    const w = (race.driverResults || []).find((d: any) => d.finishPos === 1 && !d.retired);
    if (!w || w.team === playerTeam) continue;
    if (Number.isFinite(w.gapBehind) && (!dominant || w.gapBehind > dominant.gap)) dominant = { gap: w.gapBehind, race, d: w };
    if (w.gridPos && w.gridPos >= 5 && (!comeback || w.gridPos > comeback.grid)) comeback = { grid: w.gridPos, race, d: w };
  }
  if (dominant && dominant.gap >= 5) add({ kind: 'dominant', tone: 'grid', round: dominant.race.round, race: dominant.race.name, title: `Drive of the season`, detail: `${dominant.d.name} (${dominant.d.team}) won the ${shortRace(dominant.race.name)} by ${dominant.gap.toFixed(1)}s.`, stat: `+${dominant.gap.toFixed(1)}s`, score: 35 });
  if (comeback) add({ kind: 'comeback', tone: 'grid', round: comeback.race.round, race: comeback.race.name, title: `From ${P(comeback.grid)} to victory`, detail: `${comeback.d.name} (${comeback.d.team}) won the ${shortRace(comeback.race.name)} from ${P(comeback.grid)} on the grid.`, stat: P(comeback.grid), score: 32 });

  // Best first, the low point kept, then back into calendar order.
  const low = out.filter((m) => m.tone === 'low').slice(0, 1);
  const rest = out.filter((m) => m.tone !== 'low').sort((a, b) => b.score - a.score).slice(0, limit - low.length);
  return [...rest, ...low].sort((a, b) => a.round - b.round);
}

/** "Monaco Grand Prix" → "Monaco GP". */
export function shortRace(name: string) {
  return String(name || '').replace(/\s*Grand Prix$/i, ' GP').trim() || name;
}
