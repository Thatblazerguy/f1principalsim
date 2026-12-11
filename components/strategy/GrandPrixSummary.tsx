import React from 'react';
import { Trophy, ArrowUp, ArrowDown, Minus, Wrench, Flag } from 'lucide-react';
import { pointsFor } from '../../game/weekend/regulations.js';
import { TyreBadge, carCode, teamColor } from '../session/kit.tsx';
import './strategyRoom.css';

/*
 * Grand Prix summary, top of the race results: winner and podium, both of
 * our cars (grid to flag, points, how the strategy played out against the
 * plan) and what the race did to the championship. Everything is read from
 * the classification, the race replay (snapshots and events) and the
 * standings before and after the race.
 */

const DECISION_TEXT: Record<string, string> = {
  undercut: 'undercut', cover: 'covered a rival’s stop', overcut: 'extended for the overcut', worn: 'stopped early on worn tyres',
  sc: 'pitted under the safety car', vsc: 'pitted under the VSC', weather: 'switched tyres for the weather', planned: 'stopped as planned',
};

const fmtGap = (t: number, lead: number) => (t - lead < 0.0005 ? 'Winner' : `+${(t - lead).toFixed(3)}s`);
const fmtRaceClock = (sec: number) => {
  if (!Number.isFinite(sec) || sec > 50000) return '–';
  const h = Math.floor(sec / 3600); const m = Math.floor((sec % 3600) / 60); const s = sec % 60;
  return `${h}:${String(m).padStart(2, '0')}:${s.toFixed(3).padStart(6, '0')}`;
};
const seq = (c: string[]) => c.map((x) => (x === 'Intermediate' ? 'I' : x[0])).join('→');

function rankOf(table: Record<string, number> | undefined, name: string) {
  if (!table) return null;
  const sorted = Object.entries(table).sort((a, b) => b[1] - a[1]);
  const i = sorted.findIndex(([n]) => n === name);
  return i >= 0 ? { pos: i + 1, pts: sorted[i][1] } : { pos: null, pts: 0 }; // not scored yet
}

/** Places gained or lost through each pit cycle: position before the stop vs three laps after it. */
function pitCycles(name: string, replayData: any, stints: any[]) {
  const snaps = replayData?.snapshots || [];
  const posAt = (lap: number) => snaps[lap - 1]?.cars?.find((c: any) => c.id === name)?.pos ?? null;
  return (stints || []).slice(1).map((st: any) => {
    const stopLap = st.startLap - 1;
    const before = posAt(Math.max(1, stopLap - 1));
    const after = posAt(Math.min(snaps.length, stopLap + 3));
    return { lap: stopLap, before, after, net: before != null && after != null ? before - after : 0 };
  });
}

export function GrandPrixSummary({ results = [], grid = [], replayData, playerTeam, track, standingsBefore, standingsAfter }: any) {
  if (!results.length) return null;
  const lead = results[0];
  const podium = results.slice(0, 3);
  const ours = results.map((r: any, i: number) => ({ r, pos: i + 1 })).filter(({ r }: any) => r.team?.name === playerTeam);
  const gridPos = (name: string) => { const i = (grid || []).findIndex((g: any) => g.driver?.name === name); return i >= 0 ? i + 1 : null; };
  const events = replayData?.events || [];
  const scCount = events.filter((e: any) => e.type === 'SAFETY_CAR' && e.phase === 'deployed').length;
  const weatherEv = events.find((e: any) => e.type === 'WEATHER' && e.kind !== 'crossover');
  const dnfs = results.filter((r: any) => r.retired).length;

  const teamBefore = rankOf(standingsBefore?.teams, playerTeam);
  const teamAfter = rankOf(standingsAfter?.teams, playerTeam);

  return (
    <section className="ses-root srm-root srm-summary" aria-labelledby="gp-sum-t">
      <header className="srm-hero srm-sum-hero">
        <div className="srm-hero-id">
          <p className="srm-kicker"><span className="ses-tag is-race">GP</span>Race summary · {replayData?.totalLaps ?? track?.laps} laps{scCount ? ` · ${scCount} neutralisation${scCount > 1 ? 's' : ''}` : ''}{weatherEv ? ` · ${weatherEv.kind === 'rain' ? 'rain from' : 'drying from'} lap ${weatherEv.lap}` : ''}{dnfs ? ` · ${dnfs} DNF${dnfs > 1 ? 's' : ''}` : ''}</p>
          <h2 id="gp-sum-t" className="srm-title"><Trophy size={22} strokeWidth={1.5} style={{ verticalAlign: '-3px', marginRight: 10 }} />{lead.driver.name} wins</h2>
          <p className="srm-sub">{lead.team.name} · {fmtRaceClock(lead.time)} · from P{gridPos(lead.driver.name) ?? '–'} on the grid</p>
        </div>
        <ol className="srm-podium" aria-label="Podium">
          {podium.map((r: any, i: number) => (
            <li key={r.driver.name} className={`is-p${i + 1}`} style={{ ['--team' as any]: teamColor(r.team.name, playerTeam) }}>
              <span>P{i + 1}</span><strong>{carCode(r.driver.name)}</strong><em>{i === 0 ? r.team.name : fmtGap(r.time, lead.time)}</em>
            </li>
          ))}
        </ol>
      </header>

      <div className="srm-cars">
        {ours.map(({ r, pos }: any) => {
          const g = gridPos(r.driver.name);
          const gained = g != null && !r.retired ? g - pos : 0;
          const pts = r.retired && !r.classified ? 0 : pointsFor('grandPrix', pos);
          const planned = r.plannedStrategy;
          const actual = (r.stints || []).map((s: any) => s.compound);
          const cycles = pitCycles(r.driver.name, replayData, r.stints);
          const cycleNet = cycles.reduce((a: number, c: any) => a + c.net, 0);
          const decisions = (r.strategyDecisions || []).filter((d: any) => d.kind !== 'planned');
          const followed = planned ? planned.compounds.join() === actual.join() : null;
          const drvBefore = rankOf(standingsBefore?.drivers, r.driver.name);
          const drvAfter = rankOf(standingsAfter?.drivers, r.driver.name);
          const net = (n: number, what: string) => `${n > 0 ? 'gained' : 'lost'} ${Math.abs(n)} place${Math.abs(n) > 1 ? 's' : ''} ${what}`;
          const verdict = r.retired ? 'Did not finish'
            : [gained ? net(gained, 'from the grid') : 'held grid position', cycles.length && cycleNet ? net(cycleNet, 'through the stops') : null].filter(Boolean).join(', ');
          return (
            <article key={r.driver.name} className="srm-panel srm-car srm-sum-car">
              <header className="srm-car-head">
                <span className="srm-car-num">{r.retired ? 'DNF' : `P${pos}`}</span>
                <div><h3>{r.driver.name}</h3><p>{r.retired ? (r.dnfReason || 'Retired') : `From P${g ?? '–'}`}{r.penalty ? ' · time penalty' : ''}</p></div>
                <span className={`srm-sum-gain ${gained > 0 ? 'is-up' : gained < 0 ? 'is-down' : ''}`}>{gained > 0 ? <ArrowUp size={13} /> : gained < 0 ? <ArrowDown size={13} /> : <Minus size={13} />}{Math.abs(gained)}</span>
              </header>
              <dl className="srm-est">
                <div><dt>Points</dt><dd>{pts}</dd></div>
                <div><dt>Stops</dt><dd>{r.stops}{planned ? <em className="ses-muted"> / {planned.pitLaps.length} planned</em> : null}</dd></div>
                <div><dt title="Position just before each stop against three laps after it">Through the stops</dt><dd className={cycleNet > 0 ? 'is-up' : cycleNet < 0 ? 'is-down' : ''}>{cycleNet > 0 ? `+${cycleNet}` : cycleNet} places</dd></div>
                <div><dt>Overtakes</dt><dd>{r.overtakes ?? 0}</dd></div>
                <div className="srm-est-total"><dt>Championship</dt><dd>{drvAfter?.pos ? `P${drvAfter.pos} · ${drvAfter.pts} pts` : '–'}{drvBefore?.pos && drvAfter?.pos && drvBefore.pos !== drvAfter.pos ? <em className={drvAfter.pos < drvBefore.pos ? 'is-up' : 'is-down'}> ({drvAfter.pos < drvBefore.pos ? '↑' : '↓'}{Math.abs(drvBefore.pos - drvAfter.pos)})</em> : null}</dd></div>
              </dl>
              <div className="srm-block">
                <p className="srm-label"><Wrench size={13} strokeWidth={1.6} />Strategy · {verdict.charAt(0).toUpperCase() + verdict.slice(1)}</p>
                <div className="srm-sum-stints">
                  {(r.stints || []).map((s: any, i: number) => (
                    <span key={i}><TyreBadge compound={s.compound} />L{s.startLap}–{s.endLap ?? '–'}</span>
                  ))}
                </div>
                <p className="srm-note">
                  {planned ? <>Planned {seq(planned.compounds)}{planned.pitLaps.length ? ` (L${planned.pitLaps.join(', L')})` : ''}; ran {seq(actual)}{followed ? '.' : ' — changed in the race.'} </> : null}
                  {decisions.length ? <>Calls: {decisions.map((d: any) => `L${d.lap} ${DECISION_TEXT[d.kind] || d.kind}`).join('; ')}.</> : planned ? 'No calls off the plan.' : null}
                  {cycles.length ? <> Stops: {cycles.map((c: any) => `L${c.lap} ${c.before != null && c.after != null ? `P${c.before}→P${c.after}` : ''}`).join(', ')}.</> : null}
                </p>
              </div>
            </article>
          );
        })}
      </div>

      {teamAfter?.pos && (
        <p className="srm-sum-champ"><Flag size={14} strokeWidth={1.6} />Constructors: {playerTeam} P{teamAfter.pos} with {teamAfter.pts} points{teamBefore ? ` (+${teamAfter.pts - teamBefore.pts} this race${teamBefore.pos && teamBefore.pos !== teamAfter.pos ? `, ${teamAfter.pos < teamBefore.pos ? 'up' : 'down'} from P${teamBefore.pos}` : ''})` : ''}.</p>
      )}
    </section>
  );
}
