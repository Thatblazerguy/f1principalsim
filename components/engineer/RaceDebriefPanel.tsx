import React, { useMemo } from 'react';
import { Headphones } from 'lucide-react';
import { buildRaceDebrief } from '../../game/engineer/raceDebrief.js';
import { teamColor } from '../../utils/championshipModel.js';
import { Basis } from './EngineerDesk.tsx';
import './engineer.css';

/** Race engineer's strategic debrief under the race results (quick sim and live races). */
export function RaceDebriefPanel({ results, replayData, playerTeam, grid }: any) {
  const d = useMemo(() => {
    try { return buildRaceDebrief({ results: results || [], replay: replayData || null, playerTeam, grid }); } catch { return null; }
  }, [results, replayData, playerTeam, grid]);
  if (!d || (!d.lessons.length && !d.drivers.length)) return null;
  const maxGap = Math.max(0.3, ...d.paceTable.map((x: any) => x.gap));
  return (
    <section className="ed-desk is-page ed-debrief" aria-label="Race engineer debrief">
      <header className="ed-head">
        <Headphones size={15} strokeWidth={1.75} />
        <h2>Race engineer debrief</h2>
        <span className="ed-grow" />
        {d.facts.map((f: any) => <span key={f.label} className="ed-muted">{f.label} <b className="ed-num">{f.value}</b></span>)}
      </header>
      <div className="ed-body">
        <section className="ed-sec">
          <header><h3>What decided our race</h3></header>
          <ul className="ed-recs">{d.lessons.map((l: any, i: number) => <li key={i}><span>{l.text}</span><Basis b={l.basis} /></li>)}</ul>
        </section>
        <div className="ed-two">
          <section className="ed-sec">
            <header><h3>Our strategy</h3><Basis b="sim" /></header>
            {d.drivers.map((x: any) => (
              <div key={x.name} className="ed-read">
                <div className="ed-read-head">
                  <strong>{x.name}</strong>
                  <span className="ed-num">{x.retired ? 'DNF' : `P${x.finish}`}</span>
                  {x.grid != null && <span className={`ed-num ${x.gained > 0 ? 'is-pos' : x.gained < 0 ? 'is-neg' : 'ed-muted'}`}>from P{x.grid}</span>}
                </div>
                <p className="ed-muted">{x.sequence.join(' → ') || '–'}{x.stops.length ? ` · stops ${x.stops.map((s: any) => `L${s.lap}${s.under ? ` (${s.under})` : ''}`).join(', ')}` : ' · no stops'}</p>
                {x.stintDeg.length > 0 && <p className="ed-muted">Deg per stint: {x.stintDeg.map((s: any) => `${s.compound} ${s.deg.toFixed(2)}s/lap`).join(' · ')}</p>}
              </div>
            ))}
          </section>
          <section className="ed-sec">
            <header><h3>Corrected race pace</h3><Basis b="sim" /></header>
            <ul className="ed-bars">
              {d.paceTable.map((x: any) => (
                <li key={x.team} style={{ ['--tc' as any]: teamColor(x.team, playerTeam) }} className={x.isPlayer ? 'is-on' : ''}>
                  <span><i className="ed-dot" />{x.team}</span>
                  <span className="ed-rating"><i style={{ width: `${Math.max(3, 100 - (x.gap / maxGap) * 100)}%`, background: x.isPlayer ? 'var(--hub-t1)' : undefined }} /></span>
                  <span className="ed-num">{x.gap === 0 ? 'fastest' : `+${x.gap.toFixed(2)}s`}</span>
                </li>
              ))}
            </ul>
            <p className="ed-muted">{d.note}</p>
          </section>
        </div>
      </div>
    </section>
  );
}
