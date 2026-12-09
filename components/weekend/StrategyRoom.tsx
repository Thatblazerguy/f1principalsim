import React, { useEffect, useMemo, useState } from 'react';
import { Sparkles, Check, CloudRain, Info, AlertTriangle, Database, Cpu, Dices, GitCompare } from 'lucide-react';
import { HUB, btn, btnClass, tyreDot } from '../HubLayout.tsx';
import type { GeneratedStrategies, Conditions } from './useGeneratedStrategies.ts';

/** Where a number comes from. Every figure on this screen carries one. */
type Source = 'historical' | 'model' | 'simulation';
const SOURCE_LABEL: Record<Source, string> = { historical: 'Historical', model: 'ML model', simulation: 'Simulation' };
const SOURCE_HINT: Record<Source, string> = {
  historical: 'Measured in real races at this circuit (FastF1 / OpenF1 lap data)',
  model: 'Prediction from a trained model (degradation, undercut or results model)',
  simulation: 'Monte Carlo races run with the game’s own race engine rules',
};
const SourceIcon = ({ s }: { s: Source }) => s === 'historical' ? <Database size={11} strokeWidth={1.75} /> : s === 'model' ? <Cpu size={11} strokeWidth={1.75} /> : <Dices size={11} strokeWidth={1.75} />;
export const SourceTag = ({ s }: { s: Source }) => (
  <span className={`sr-src is-${s}`} title={SOURCE_HINT[s]}><SourceIcon s={s} />{SOURCE_LABEL[s]}</span>
);

const lastName = (n: string) => String(n || '').split(' ').pop();
const pct = (v: number) => `${Math.round((v || 0) * 100)}%`;
const fmtP = (v: number) => `P${(Math.round(v * 10) / 10).toFixed(1)}`;
const sign = (v: number, d = 1, unit = '') => (Math.abs(v) < 0.5 * 10 ** -d ? `±0${unit}` : `${v > 0 ? '+' : '−'}${Math.abs(v).toFixed(d)}${unit}`);
const tyreColor = (c: string) => HUB.tyre[String(c).toLowerCase().replace('intermediate', 'inter')] || HUB.textFaint;

/** Proportional stint strip with pit laps. */
export function StintStrip({ stints, totalLaps, windows }: { stints: any[]; totalLaps: number; windows?: number[][] }) {
  return (
    <div className="sr-strip" role="img" aria-label={stints.map((s) => `${s.compound} laps ${s.start} to ${s.end}`).join(', ')}>
      {stints.map((s, i) => (
        <span key={i} className="sr-stint" style={{ width: `${(s.laps / totalLaps) * 100}%` }}>
          <span className="sr-stint-bar" style={{ background: tyreColor(s.compound) }} />
          <span className="sr-stint-lbl">{tyreDot(s.compound, 8)}{s.laps >= totalLaps * 0.18 ? s.compound : s.compound[0]}<em>{s.laps}</em></span>
        </span>
      ))}
      {windows?.map((w, i) => {
        const at = stints[i]?.end;
        if (!at) return null;
        return (
          <span key={`w${i}`} className="sr-pitmark" style={{ left: `${(at / totalLaps) * 100}%` }} title={w[0] === w[1] ? `Stop lap ${at}` : `Stop lap ${at} (window L${w[0]}–L${w[1]}, within 1.5s)`}>
            L{at}
          </span>
        );
      })}
    </div>
  );
}

function Meter({ label, value, invert = false, hint }: { label: string; value: number; invert?: boolean; hint: string }) {
  const good = invert ? 100 - value : value;
  return (
    <div className="sr-meter" title={hint}>
      <span>{label}</span>
      <span className="wk-meter"><span className={good < 40 ? 'is-warn' : ''} style={{ transform: `scaleX(${Math.max(0.02, value / 100)})` }} /></span>
      <strong>{value}</strong>
    </div>
  );
}

function StrategyCard({ s, totalLaps, fastest, driver, inUse, onUse, compared, onCompare, wet }: {
  s: any; totalLaps: number; fastest: number; driver: string; inUse: boolean; onUse: () => void; compared: boolean; onCompare: () => void; wet: boolean;
}) {
  const ind = s.indicators;
  const dt = s.raceTime - fastest;
  return (
    <article className={`sr-card${s.recommended ? ' is-rec' : ''}${compared ? ' is-cmp' : ''}`} aria-labelledby={`sr-card-${s.id}`}>
      <header className="sr-card-head">
        <span className="sr-letter">{s.letter}</span>
        <div style={{ minWidth: 0 }}>
          <div className="sr-type">{s.typeLabel}{s.recommended && <span className="wk-badge is-on">Best expected finish</span>}</div>
          <h3 id={`sr-card-${s.id}`} className="sr-name">{s.name}</h3>
        </div>
      </header>

      <StintStrip stints={s.stints} totalLaps={totalLaps} windows={s.windows} />

      <div className="sr-kpis">
        <div>
          <span>Expected finish <SourceTag s="simulation" /></span>
          <strong>{fmtP(s.sim.meanFinish)}</strong>
          <em>P{Math.round(s.sim.p10)}–P{Math.round(s.sim.p90)} in 8 of 10 races</em>
        </div>
        <div>
          <span>Points</span>
          <strong>{pct(s.sim.pPoints)}</strong>
          <em>podium {pct(s.sim.pPodium)}</em>
        </div>
        <div>
          <span>Clean-air time</span>
          <strong>{Math.abs(dt) < 0.05 ? 'Fastest' : sign(dt, 1, 's')}</strong>
          <em>{s.stops} stop{s.stops === 1 ? '' : 's'} · {s.pitLoss.toFixed(0)}s in pits</em>
        </div>
      </div>

      <div className="sr-meters">
        <Meter label="Pace" value={ind.pace} hint="Clean-air race time relative to the fastest plan shown (100 = fastest)" />
        <Meter label="Tyre preservation" value={ind.tyres} hint={`${s.wearLoss.toFixed(1)}s lost to tyre wear; ${s.stints.reduce((a: number, st: any) => a + st.pastCliff, 0).toFixed(1)} laps past the cliff. 100 = gentlest plan shown`} />
        <Meter label="Pit efficiency" value={ind.pitEfficiency} hint={`${s.pitLoss.toFixed(1)}s total in the pit lane`} />
        <Meter label="Risk" value={ind.risk} invert hint="Spread of results, chance of losing 3+ places, tyres past the cliff (higher = riskier)" />
        <Meter label="Safety-car sensitivity" value={ind.scSensitivity} invert hint={`${sign(s.sim.scDelta, 1)} places when a safety car comes out (simulated)`} />
      </div>

      <ul className="sr-why">
        {s.explanations.slice(0, 4).map((e: any, i: number) => (
          <li key={i}><SourceTag s={e.source} /><span>{e.text}</span></li>
        ))}
      </ul>

      <footer className="sr-card-foot">
        <span className="sr-conf" title={`Data ${Math.round(s.confidence.parts.data * 100)} · precision ${Math.round(s.confidence.parts.precision * 100)} · pit-timing plausibility ${Math.round(s.confidence.parts.plausibility * 100)}`}>
          <span className={`wk-risk is-${s.riskLevel === 'Low' ? 'low' : s.riskLevel === 'Medium' ? 'med' : 'high'}`}>{s.riskLevel} risk</span>
          · {s.confidence.label} confidence
        </span>
        <label className="sr-cmp-toggle">
          <input type="checkbox" checked={compared} onChange={onCompare} /> Compare
        </label>
        {inUse ? (
          <span className="sr-inuse"><Check size={14} strokeWidth={1.75} /> {wet ? 'Wet plan' : 'In editor'}</span>
        ) : (
          <button type="button" className={btnClass(s.recommended ? 'primary' : 'secondary')} style={btn(s.recommended ? 'primary' : 'secondary', 'sm')} onClick={onUse}>
            {wet ? `Set as ${lastName(driver)}’s wet plan` : `Use for ${lastName(driver)}`}
          </button>
        )}
      </footer>
    </article>
  );
}

function CompareTable({ a, b, totalLaps }: { a: any; b: any; totalLaps: number }) {
  type Row = { label: string; src: Source; va: string; vb: string; d?: number; fmt?: (d: number) => string; lowerBetter?: boolean };
  const rows: Row[] = [
    { label: 'Average finish', src: 'simulation', va: fmtP(a.sim.meanFinish), vb: fmtP(b.sim.meanFinish), d: b.sim.meanFinish - a.sim.meanFinish, fmt: (d) => sign(d, 2, ' pl.'), lowerBetter: true },
    { label: '8-in-10 range', src: 'simulation', va: `P${Math.round(a.sim.p10)}–P${Math.round(a.sim.p90)}`, vb: `P${Math.round(b.sim.p10)}–P${Math.round(b.sim.p90)}` },
    { label: 'Points chance', src: 'simulation', va: pct(a.sim.pPoints), vb: pct(b.sim.pPoints), d: (b.sim.pPoints - a.sim.pPoints) * 100, fmt: (d) => sign(d, 0, ' pts %') },
    { label: 'Podium chance', src: 'simulation', va: pct(a.sim.pPodium), vb: pct(b.sim.pPodium), d: (b.sim.pPodium - a.sim.pPodium) * 100, fmt: (d) => sign(d, 0, ' pts %') },
    { label: 'Places lost under a safety car', src: 'simulation', va: sign(a.sim.scDelta, 2), vb: sign(b.sim.scDelta, 2), d: b.sim.scDelta - a.sim.scDelta, fmt: (d) => sign(d, 2), lowerBetter: true },
    { label: 'Clean-air race time', src: 'simulation', va: '–', vb: '', d: b.raceTime - a.raceTime, fmt: (d) => sign(d, 1, 's'), lowerBetter: true },
    { label: 'Time in pit lane', src: 'historical', va: `${a.pitLoss.toFixed(1)}s`, vb: `${b.pitLoss.toFixed(1)}s`, d: b.pitLoss - a.pitLoss, fmt: (d) => sign(d, 1, 's'), lowerBetter: true },
    { label: 'Time lost to tyre wear', src: 'simulation', va: `${a.wearLoss.toFixed(1)}s`, vb: `${b.wearLoss.toFixed(1)}s`, d: b.wearLoss - a.wearLoss, fmt: (d) => sign(d, 1, 's'), lowerBetter: true },
    { label: 'Peak tyre wear', src: 'simulation', va: `${Math.round(a.peakWear)}%`, vb: `${Math.round(b.peakWear)}%`, d: b.peakWear - a.peakWear, fmt: (d) => sign(d, 0, '%'), lowerBetter: true },
    { label: 'Risk score', src: 'simulation', va: `${a.risk} · ${a.riskLevel}`, vb: `${b.risk} · ${b.riskLevel}`, d: b.risk - a.risk, fmt: (d) => sign(d, 0), lowerBetter: true },
    { label: 'Confidence', src: 'simulation', va: a.confidence.label, vb: b.confidence.label },
  ];
  // clean-air time is shown relative to A
  rows[5].va = '0.0s';
  rows[5].vb = sign(b.raceTime - a.raceTime, 1, 's');
  const better = (r: Row) => (r.d == null || Math.abs(r.d) < 1e-6 ? '' : (r.lowerBetter ? r.d < 0 : r.d > 0) ? 'is-up' : 'is-down');
  return (
    <div className="sr-compare">
      <div className="sr-compare-strips">
        {[a, b].map((s) => (
          <div key={s.id}>
            <div className="sr-compare-name"><span className="sr-letter is-sm">{s.letter}</span>{s.name}</div>
            <StintStrip stints={s.stints} totalLaps={totalLaps} windows={s.windows} />
          </div>
        ))}
      </div>
      <table className="wk-table">
        <thead><tr><th>Metric</th><th>Source</th><th className="num">{a.letter}</th><th className="num">{b.letter}</th><th className="num">{b.letter} vs {a.letter}</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label}>
              <td>{r.label}</td>
              <td><SourceTag s={r.src} /></td>
              <td className="num">{r.va}</td>
              <td className="num">{r.vb}</td>
              <td className="num"><em className={better(r)}>{r.d == null ? '' : r.fmt!(r.d)}</em></td>
            </tr>
          ))}
          <tr>
            <td>Stints</td><td><SourceTag s="simulation" /></td>
            {[a, b].map((s) => (
              <td key={s.id} className="num">{s.stints.map((st: any) => `${st.compound[0]}${st.laps} (${st.endWear}%)`).join(' · ')}</td>
            ))}
            <td />
          </tr>
        </tbody>
      </table>
      <p className="wk-note"><Info size={12} />Both plans run on the same {a.sim.rollouts} simulated races (same grids, incidents, safety cars and rival strategies), so the difference is the strategy, not luck.</p>
    </div>
  );
}

function CircuitPanel({ res, rain, knownWet }: { res: any; rain: number; knownWet: boolean | null }) {
  const c = res.circuit;
  const ev = c.evidence;
  const top = ev?.stopCounts?.[0];
  const seq = ev?.sequences?.[0];
  const items: { label: string; value: React.ReactNode; sub: React.ReactNode; src: Source }[] = [
    {
      label: 'Pit-lane loss', value: `${c.pitLoss.toFixed(1)}s`, src: 'historical',
      sub: ev?.pitLoss?.n ? `Median ${ev.pitLoss.median.toFixed(1)}s over ${ev.pitLoss.n} real stops, weighted ${Math.round(c.calibration.pitLossWeight * 100)}% against the game’s default` : 'No stops recorded here: game default',
    },
    {
      label: 'Tyre life (this car)', src: c.historical ? 'historical' : 'simulation',
      value: <span className="sr-lives">{Object.entries(c.tyreLife).map(([k, v]: any) => <span key={k}>{tyreDot(k, 8)}{Math.round(v)}</span>)}</span>,
      sub: c.historical ? `Laps to the cliff. Circuit wear ${Math.round((c.calibration.wearLevel - 1) * 100) >= 0 ? '+' : ''}${Math.round((c.calibration.wearLevel - 1) * 100)}% vs average (real stint lengths and fall-off)` : 'Laps to the cliff (calendar tyre wear; no lap data here)',
    },
    {
      label: 'Safety car / VSC', src: 'historical', value: `${pct(c.scOdds.sc)} / ${pct(c.scOdds.vsc)}`,
      sub: ev?.neutralisation ? `Chance per race in the sim. Real: ${ev.neutralisation.scRaces} SC and ${ev.neutralisation.vscRaces} VSC race${ev.neutralisation.vscRaces === 1 ? '' : 's'} in ${ev.neutralisation.races}` : 'All-circuit average rates',
    },
    {
      label: 'Undercut', src: 'historical', value: c.calibration.undercutSuccess != null ? pct(c.calibration.undercutSuccess) : '–',
      sub: ev?.undercut?.attempts ? `${Math.round(ev.undercut.successRate * ev.undercut.attempts)} of ${ev.undercut.attempts} real attempts worked; ML model says ${res.ml?.undercut ? pct(res.ml.undercut.p) : '–'} for a 1.5s gap` : 'All-circuit average',
    },
    {
      label: 'What teams did', src: 'historical', value: top ? `${top.stops}-stop` : '–',
      sub: top ? `${pct(top.share)} of finishers${seq ? `; most common ${seq.sequence} (${pct(seq.share)})` : ''}${ev?.winners?.length ? `; winners ${ev.winners.map((w: any) => w.sequence).join(', ')}` : ''}${ev?.redFlagRaces ? `. Red flags in ${ev.redFlagRaces} of ${c.races} races gave free tyre changes, which don't count as stops` : ''}` : 'No race history here',
    },
    {
      label: 'Weather', src: knownWet != null ? 'simulation' : 'historical',
      value: knownWet === true ? 'Wet race' : knownWet === false ? 'Dry race' : `${Math.round(rain * 100)}% rain`,
      sub: knownWet != null ? 'Set at qualifying; the race runs in these conditions' : ev?.weather ? `Forecast chance for race day. Track ${Math.round(ev.weather.trackTemp)}°C on average here` : 'Forecast chance for race day',
    },
  ];
  return (
    <div className="sr-intel" aria-label="Circuit intelligence">
      {items.map((it) => (
        <div key={it.label} className="sr-intel-item">
          <span className="sr-intel-label">{it.label}<SourceTag s={it.src} /></span>
          <strong>{it.value}</strong>
          <em>{it.sub}</em>
        </div>
      ))}
    </div>
  );
}

export interface StrategyRoomProps {
  generated: GeneratedStrategies;
  drivers: any[];
  track: any;
  activeDriver: string;
  onActiveDriver: (name: string) => void;
  /** Plan currently in the editor per driver (dry), to mark the card in use. */
  editorPlans: Record<string, any>;
  /** Wet contingency labels already stored. */
  wetLabels: Record<string, string | undefined>;
  onUseDry: (driver: string, strategy: any) => void;
  onUseWet: (driver: string, strategy: any) => void;
  count: number;
  onCount: (n: number) => void;
  /** Track record of past predictions (strategyReview.summariseCalibration). */
  calibration?: any;
}

export function StrategyRoom({ generated, drivers, track, activeDriver, onActiveDriver, editorPlans, wetLabels, onUseDry, onUseWet, count, onCount, calibration = null }: StrategyRoomProps) {
  const hasDry = !!generated.dry;
  const hasWet = !!generated.wet;
  const [cond, setCond] = useState<Conditions>(hasDry ? 'dry' : 'wet');
  useEffect(() => { if (cond === 'dry' && !hasDry && hasWet) setCond('wet'); if (cond === 'wet' && !hasWet && hasDry) setCond('dry'); }, [hasDry, hasWet, cond]);
  const set = cond === 'wet' ? generated.wet : generated.dry;
  const res = set?.results[activeDriver] || null;
  const err = set?.errors[activeDriver];
  const names = drivers.map((d) => d.name);

  const [cmp, setCmp] = useState<string[]>([]);
  const ids = useMemo(() => (res?.strategies || []).map((s: any) => s.id), [res]);
  useEffect(() => {
    // Default comparison: the recommended plan against the next best
    if (!res) return;
    setCmp((prev) => {
      const kept = prev.filter((id) => ids.includes(id));
      if (kept.length === 2) return kept;
      const sorted = [...res.strategies].sort((a: any, b: any) => (b.recommended ? 1 : 0) - (a.recommended ? 1 : 0) || a.sim.meanFinish - b.sim.meanFinish);
      return sorted.slice(0, 2).map((s: any) => s.id);
    });
  }, [res, ids]);
  const toggleCmp = (id: string) => setCmp((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev.slice(-1), id]));
  const cmpPair = cmp.map((id) => res?.strategies.find((s: any) => s.id === id)).filter(Boolean);
  const [a, b] = [...cmpPair].sort((x: any, y: any) => x.letter.localeCompare(y.letter));

  const fastest = res ? Math.min(...res.strategies.map((s: any) => s.raceTime)) : 0;
  const samePlan = (p: any, q: any) => !!p && !!q && p.compounds.join() === q.compounds.join() && p.pitLaps.join() === q.pitLaps.join();

  return (
    <section className="wk-col sr-root" aria-labelledby="sr-title">
      <div className="sr-head">
        <h2 id="sr-title" className="wk-panel-title"><span className="wk-code">04</span><Sparkles size={15} strokeWidth={1.5} color={HUB.textMuted} /> Strategy generator</h2>
        <div className="sr-controls">
          {hasDry && hasWet && (
            <div className="wk-seg" role="tablist" aria-label="Conditions">
              <button role="tab" aria-selected={cond === 'dry'} className={`wk-seg-btn ${cond === 'dry' ? 'is-on' : ''}`} onClick={() => setCond('dry')}>Dry plans</button>
              <button role="tab" aria-selected={cond === 'wet'} className={`wk-seg-btn ${cond === 'wet' ? 'is-on' : ''}`} onClick={() => setCond('wet')}><CloudRain size={12} strokeWidth={1.75} /> If it rains</button>
            </div>
          )}
          <div className="wk-seg" role="tablist" aria-label="Driver">
            {names.map((n) => (
              <button key={n} role="tab" aria-selected={n === activeDriver} className={`wk-seg-btn ${n === activeDriver ? 'is-on' : ''}`} onClick={() => onActiveDriver(n)}>{lastName(n)}</button>
            ))}
          </div>
          <label className="sr-count">
            Strategies
            <select value={count} onChange={(e) => onCount(Number(e.target.value))}>
              {[3, 4, 5, 6].map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
        </div>
      </div>

      {cond === 'wet' && (
        <p className="wk-note is-warn"><CloudRain size={12} />
          {generated.knownWet ? 'The race is wet: only intermediate and full-wet plans can run.' : `Contingency: used only if the race starts wet (${Math.round(generated.rainProbability * 100)}% chance). Dry plans are never used in the wet.`}
        </p>
      )}

      {err ? (
        <p className="wk-note is-warn"><AlertTriangle size={12} />The generator could not run for {lastName(activeDriver)}: {err}. The race will use the plan in the editor.</p>
      ) : !res ? (
        <div className="sr-loading" aria-live="polite">
          <span className="sr-spinner" aria-hidden />
          Simulating candidate strategies for {lastName(activeDriver)} at {track?.circuit || track?.name}…
        </div>
      ) : (
        <>
          <CircuitPanel res={res} rain={generated.rainProbability} knownWet={generated.knownWet} />
          <div className="sr-baseline">
            <span><SourceTag s="model" /> Results model: a car ranked {res.baseline.carRank} of {res.baseline.teams} {res.baseline.fromGrid ? `starting P${res.gridPos}` : 'before qualifying'} typically finishes around {fmtP(res.baseline.finish)}.</span>
            <span><SourceTag s="simulation" /> Strategies below start from {res.gridKnown ? `P${res.gridPos} (qualifying)` : `simulated qualifying (average P${res.gridPos})`}.</span>
          </div>

          <div className="sr-cards" style={{ ['--sr-cols' as any]: Math.min(res.strategies.length, 4) }}>
            {res.strategies.map((s: any) => (
              <StrategyCard
                key={s.id}
                s={s}
                totalLaps={res.totalLaps}
                fastest={fastest}
                driver={activeDriver}
                wet={cond === 'wet'}
                inUse={cond === 'wet' ? wetLabels[activeDriver] === s.label : samePlan(editorPlans[activeDriver], s.plan)}
                onUse={() => (cond === 'wet' ? onUseWet(activeDriver, s) : onUseDry(activeDriver, s))}
                compared={cmp.includes(s.id)}
                onCompare={() => toggleCmp(s.id)}
              />
            ))}
          </div>

          <div className="sr-compare-wrap">
            <h3 className="sr-sub"><GitCompare size={14} strokeWidth={1.5} /> Side by side</h3>
            {a && b ? <CompareTable a={a} b={b} totalLaps={res.totalLaps} /> : <p className="wk-empty">Tick “Compare” on two strategies.</p>}
          </div>

          <p className="wk-note"><Info size={12} />
            {res.candidatesConsidered} candidate plans built from {res.circuit.historical ? res.circuit.label : 'all-circuit averages (no race history here)'}; the {res.candidatesSimulated} most promising each ran in {res.rollouts} simulated races
            with this weekend’s field, car pace, driver ratings, setup and reliability. Same inputs, same result (seed {res.seed}). Expected finishes assume the car reaches the flag. {res.computeMs} ms.
          </p>
          {calibration?.races ? (
            <p className="wk-note"><Info size={12} />
              Track record: over {calibration.races} past driver-race{calibration.races === 1 ? '' : 's'} the actual finish was {calibration.meanAbsError?.toFixed(1)} places from the prediction on average
              {' '}({Math.round((calibration.insideShare || 0) * 100)}% inside the range, bias {calibration.bias > 0 ? '+' : ''}{calibration.bias?.toFixed(2)}). Shown for judgement; the models are not retrained from it.
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}

export default StrategyRoom;
