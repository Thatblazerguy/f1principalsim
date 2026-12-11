import React, { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import {
  Flag, CloudRain, Sun, Thermometer, Droplets, Plus, Minus, X, Check, Sparkles, AlertTriangle,
  ShieldAlert, Gauge, Fuel, Zap, Timer, Split, ChevronRight, Wrench, Target, RefreshCw,
} from 'lucide-react';
import {
  strategyContext, recommendPlans, estimatePlan, pitWindows, fitWindows, makePlan, validatePlan, initialPlan,
  tyreAllocation, compoundGuide, buildRaceForecast, forecastOutlook, snapshotStrategy,
  SC_POLICIES, FUEL_MODES, RISK_MODES, WET_CALLS, QUICK_RACE_MODES, WET_COMPOUNDS, setsCheck,
  planFromShared, planLabel, sharedLabel, sharedPlanKey,
} from '../../game/strategy/raceStrategy.js';
import { DRY_COMPOUNDS, SC_PIT_FACTOR, VSC_PIT_FACTOR, tyreLife } from '../../game/paceModel.js';
import { raceLapsFor } from '../../game/weekend/sessionRunner.js';
import { MIN_STINT, MAX_STOPS } from '../../utils/strategyModel.js';
import { TyreBadge, carCode, teamColor } from '../session/kit.tsx';
import './strategyRoom.css';

/*
 * Race Strategy Room. Opens after qualifying (and Sprint Qualifying) and
 * before the race: the team principal sets both cars' tyre plans, pit
 * windows, safety-car response, race management and wet-weather call, then
 * starts the race. Every figure on this screen comes from
 * game/strategy/raceStrategy.js, which prices plans with the same pace model
 * the quick race runs; the confirmed plans are frozen into the race record
 * and the race follows them (adapting to what happens on track).
 */

const fmtRaceTime = (sec: number) => {
  if (!Number.isFinite(sec)) return '–';
  const s = Math.round(sec);
  const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const r = s % 60;
  return `${h ? `${h}h ` : ''}${String(m).padStart(h ? 2 : 1, '0')}m ${String(r).padStart(2, '0')}s`;
};
const fmtDelta = (d: number) => (Math.abs(d) < 0.05 ? '±0.0s' : `${d > 0 ? '+' : '−'}${Math.abs(d).toFixed(1)}s`);
const seq = (compounds: string[]) => compounds.map((c) => c === 'Intermediate' ? 'I' : c[0]).join(' → ');
const lastName = (n: string) => String(n || '').split(' ').slice(-1)[0];

export function RaceStrategyRoom({ s, ctx, sessionId = 'RACE', weather, objectives = [], defaultObjective = null, busy = false, onStart, onPlansSynced, onOpenSetup }: any) {
  const { wp, round, teams } = ctx;
  const sprint = sessionId === 'SPRINT';
  const team = teams[0];
  const drivers: any[] = team.drivers || [];
  const laps = raceLapsFor(ctx, sessionId);
  const grid = (sprint ? wp.sprintGrid : wp.grid) || [];
  const gridPos = (name: string) => { const i = grid.findIndex((g: any) => g.driver?.name === name); return i >= 0 ? i + 1 : null; };
  const playerTeam = s.team?.name;

  const forecast = useMemo(
    () => buildRaceForecast({ appState: s, round, wp, laps, sessionId, weather }),
    [round?.round, laps, sessionId, wp?.isWet, wp?.weekendContext?.raceSeed],
  );
  const startWet = forecast.startWet;
  const sets = useMemo(() => Object.fromEntries(drivers.map((d) => [d.name, tyreAllocation(wp, d.name, sessionId)])), [drivers.map((d) => d.name).join(), sessionId]);

  // Base contexts (default approach) for recommendations on open
  const baseCtx = (d: any, plan: any = null) => strategyContext({
    team, driver: d, round, laps, weekendContext: wp.weekendContext, appState: s, forecast,
    approach: plan?.approach, scPolicy: plan?.scPolicy,
    startAge: plan ? setsCheck(plan, sets[d.name]).startAge : 0,
  });

  // Plans: the Grand Prix plan shared with Setup and strategy (wp.selectedStrategies),
  // with this room's own settings from its draft; else the draft, else the recommendation
  const store = (wp.strategyRoom = wp.strategyRoom || {});
  const [plans, setPlans] = useState<Record<string, any>>(() => {
    const saved = store[sessionId]?.plans;
    const out: Record<string, any> = {};
    drivers.forEach((d) => {
      const draft = saved?.[d.name]?.compounds?.length ? makePlan(saved[d.name]) : null;
      if (!sprint) {
        const label = sharedLabel(wp, d.name, startWet);
        if (label && (!draft || planLabel(draft) !== label)) {
          const p = planFromShared({ wp, driverName: d.name, ctx: baseCtx(d, draft), laps, draft });
          if (p) { out[d.name] = p; return; }
        }
      }
      if (draft) { out[d.name] = draft; return; }
      const c = baseCtx(d);
      const recs = sprint ? [] : recommendPlans(c);
      out[d.name] = initialPlan({ wp, driverName: d.name, ctx: c, recs, laps, sprint });
    });
    return out;
  });
  const [objective, setObjective] = useState<string>(() => store[sessionId]?.objective || wp.selectedObjective || defaultObjective || objectives[0]?.id || 'points');
  useEffect(() => { store[sessionId] = { ...(store[sessionId] || {}), plans, objective }; }, [plans, objective]);

  // Every change goes back to the shared plan, so Setup and strategy shows the same thing
  useEffect(() => {
    if (sprint) return;
    wp.selectedStrategies = wp.selectedStrategies || {};
    const changed: Record<string, string> = {};
    drivers.forEach((d) => {
      const key = sharedPlanKey(d.name, startWet);
      const label = planLabel(plans[d.name]);
      if (wp.selectedStrategies[key] !== label) { wp.selectedStrategies[key] = label; changed[key] = label; }
    });
    if (Object.keys(changed).length) onPlansSynced?.(changed, startWet);
  }, [plans]);

  // Per-driver analysis with the driver's own approach and policy
  const analysis = useMemo(() => {
    const out: Record<string, any> = {};
    drivers.forEach((d) => {
      const plan = plans[d.name];
      const c = baseCtx(d, plan);
      const recs = sprint ? [] : recommendPlans(c);
      const est = sprint ? null : estimatePlan(c, plan);
      const suggested = sprint || !plan.pitLaps.length ? [] : pitWindows(c, plan);
      out[d.name] = {
        ctx: c, recs, est, suggested,
        issues: validatePlan(plan, { laps, startWet, sets: sets[d.name], sprint }),
        guide: compoundGuide(c.profiles, laps, startWet && !sprint ? true : startWet),
      };
    });
    return out;
  }, [plans, forecast]);

  const update = (name: string, fn: (p: any) => any) => setPlans((prev) => ({ ...prev, [name]: fn(prev[name]) }));
  const blocking = drivers.some((d) => analysis[d.name].issues.some((i: any) => i.blocking));
  const raceLabel = sprint ? 'Sprint' : 'Grand Prix';

  const start = () => {
    if (blocking || busy) return;
    const snap = snapshotStrategy({ plans, forecast, sets });
    store[sessionId] = { plans, objective, confirmedAt: Date.now() };
    onStart?.({ objective, strategy: snap, plans });
  };

  const [a, b] = drivers;
  const guideDriver = a?.name;

  return (
    <div className="ses-root srm-root">
      {/* ── Briefing header ─────────────────────────────────────────── */}
      <header className="srm-hero">
        <div className="srm-hero-id">
          <p className="srm-kicker"><span className={`ses-tag ${sprint ? 'is-sprint' : 'is-race'}`}>{sprint ? 'Sprint' : 'GP'}</span>Race strategy room · {laps} laps · {round.circuit}</p>
          <h2 className="srm-title">{round.name}{sprint ? ' Sprint' : ''}</h2>
          <p className="srm-sub">
            {sprint
              ? 'No mandatory stop. Choose the tyre that survives the distance and how hard each car is driven.'
              : 'Set each car’s tyre plan, pit windows and safety-car response. Plans are targets: the cars undercut, cover, extend and react to the weather as the race unfolds.'}
          </p>
          {!sprint && (
            <p className="srm-sync">
              <RefreshCw size={12} strokeWidth={1.75} aria-hidden="true" />
              <span>Synced with Setup and strategy: tyre plans and pit laps changed in either place show in both{startWet ? ' (wet-start plans)' : ''}.</span>
              {onOpenSetup && <button type="button" className="srm-linkbtn" onClick={onOpenSetup}>Open Setup and strategy<ChevronRight size={13} strokeWidth={1.75} /></button>}
            </p>
          )}
        </div>
        <div className="srm-hero-cars">
          {drivers.map((d) => (
            <div key={d.name} className="srm-carchip" style={{ ['--team' as any]: teamColor(playerTeam, playerTeam) }}>
              <span>{carCode(d.name)}</span><strong>P{gridPos(d.name) ?? '–'}</strong><em>Grid</em>
            </div>
          ))}
        </div>
      </header>

      {/* ── Conditions and tyres ───────────────────────────────────────── */}
      <div className="srm-top">
        <ConditionsPanel forecast={forecast} laps={laps} sprint={sprint} sets={sets[guideDriver]} pitLoss={analysis[guideDriver]?.ctx.pitLoss} odds={analysis[guideDriver]?.ctx.odds} />
        <TyrePanel guide={analysis[guideDriver]?.guide || []} sets={sets[guideDriver]} startWet={startWet} />
      </div>

      {/* ── Both cars ──────────────────────────────────────────────────── */}
      <div className="srm-cars">
        {drivers.map((d, i) => (
          <DriverStrategy key={d.name} index={i} driver={d} grid={gridPos(d.name)} plan={plans[d.name]} info={analysis[d.name]}
            laps={laps} forecast={forecast} sprint={sprint} sets={sets[d.name]} startWet={startWet}
            other={drivers[1 - i] ? { name: drivers[1 - i].name, plan: plans[drivers[1 - i].name] } : null}
            onChange={(fn: any) => update(d.name, fn)} />
        ))}
      </div>

      {/* ── Comparison ─────────────────────────────────────────────────── */}
      {a && b && !sprint && <Comparison a={a} b={b} plans={plans} analysis={analysis} laps={laps} />}

      {/* ── Start ──────────────────────────────────────────────────────── */}
      <div className="srm-start">
        {!sprint && objectives.length > 0 && (
          <label className="srm-objective">
            <span><Target size={14} strokeWidth={1.6} />Race objective</span>
            <select className="ses-select" value={objective} onChange={(e) => setObjective(e.target.value)}>
              {objectives.map((o: any) => <option key={o.id} value={o.id}>{o.label}{o.successProbability != null ? ` · ${Math.round(o.successProbability)}% likely` : ''}</option>)}
            </select>
          </label>
        )}
        <p className="srm-start-sum">
          {drivers.map((d) => {
            const p = plans[d.name];
            return <span key={d.name}><strong>{carCode(d.name)}</strong> {seq(p.compounds)}{p.pitLaps.length ? ` · L${p.pitLaps.join(', L')}` : ''} · {SC_POLICIES[p.scPolicy]?.short}</span>;
          })}
          {blocking && <em className="srm-warn"><AlertTriangle size={13} strokeWidth={1.75} />Fix the marked plan first.</em>}
        </p>
        <motion.button type="button" className="ses-btn is-primary srm-go" disabled={blocking || busy} onClick={start} whileTap={{ scale: 0.98 }}>
          <Flag size={16} strokeWidth={1.75} />Start {raceLabel}<ChevronRight size={16} strokeWidth={1.75} />
        </motion.button>
      </div>
    </div>
  );
}

/* ─── Conditions ────────────────────────────────────────────────────────── */

function ConditionsPanel({ forecast, laps, sprint, sets, pitLoss, odds }: any) {
  const outlook = forecastOutlook(forecast);
  const wetShown = forecast.startWet || forecast.chance > 0;
  return (
    <section className="srm-panel srm-cond" aria-labelledby="srm-cond-t">
      <header className="srm-panel-head"><h3 id="srm-cond-t"><span className="ses-code">01</span>Race conditions</h3><span className={`srm-conf is-${forecast.confidence}`}>Forecast confidence: {forecast.confidence}</span></header>
      <div className="srm-cond-grid">
        <div className="srm-stat"><span>{forecast.startWet ? <CloudRain size={14} strokeWidth={1.6} /> : <Sun size={14} strokeWidth={1.6} />}Start</span><strong>{forecast.startCondition}</strong></div>
        <div className="srm-stat"><span><Thermometer size={14} strokeWidth={1.6} />Track / air</span><strong>{forecast.trackTemperature}° / {forecast.airTemperature}°C</strong></div>
        <div className="srm-stat"><span><Droplets size={14} strokeWidth={1.6} />{forecast.startWet ? 'Drying chance' : 'Rain chance'}</span><strong>{forecast.chance}%</strong></div>
        <div className="srm-stat"><span><CloudRain size={14} strokeWidth={1.6} />{forecast.startWet ? 'Trend' : 'Intensity'}</span><strong>{forecast.chance ? forecast.intensityLabel : '–'}</strong></div>
        {!sprint && <div className="srm-stat"><span><Wrench size={14} strokeWidth={1.6} />Pit loss</span><strong>{pitLoss ? `${pitLoss.toFixed(1)}s` : '–'}</strong><em>SC {(pitLoss * SC_PIT_FACTOR).toFixed(1)}s · VSC {(pitLoss * VSC_PIT_FACTOR).toFixed(1)}s</em></div>}
        {!sprint && <div className="srm-stat"><span><ShieldAlert size={14} strokeWidth={1.6} />Safety car / VSC</span><strong>{odds ? `${Math.round(odds.sc * 100)}% / ${Math.round(odds.vsc * 100)}%` : '–'}</strong><em>Chance in this race</em></div>}
      </div>
      <div className="srm-forecast" aria-label="Race forecast by lap">
        <div className="srm-forecast-bar">
          {outlook.map((seg: any, i: number) => (
            <div key={i} className={`srm-fc is-${seg.tone}`} style={{ left: `${((seg.from - 1) / laps) * 100}%`, width: `${((seg.to - seg.from + 1) / laps) * 100}%` }} title={`Laps ${seg.from}–${seg.to}: ${seg.label}`}>
              <span>{seg.label}</span>
            </div>
          ))}
          {forecast.crossoverWindow && forecast.chance > 0 && (
            <div className="srm-fc-xo" style={{ left: `${((forecast.crossoverWindow[0] - 1) / laps) * 100}%`, width: `${((forecast.crossoverWindow[1] - forecast.crossoverWindow[0] + 1) / laps) * 100}%` }} title="Estimated crossover window" />
          )}
        </div>
        <LapRuler laps={laps} />
      </div>
      {wetShown && !sprint ? (
        <p className="srm-note">
          {forecast.startWet
            ? <>Starts wet. If it dries, the slick crossover is expected around laps {forecast.crossoverWindow?.[0] ?? '–'}–{forecast.crossoverWindow?.[1] ?? '–'}. </>
            : <>{forecast.chance}% chance of {forecast.intensityLabel.toLowerCase()} rain between laps {forecast.window[0]} and {forecast.window[1]}{forecast.crossoverWindow ? <>; slick/intermediate crossover around laps {forecast.crossoverWindow[0]}–{forecast.crossoverWindow[1]}</> : null}. </>}
          Wet sets: {sets?.Intermediate?.new ?? 0} intermediate, {sets?.Wet?.new ?? 0} full wet. Forecasts can be wrong: the window and the timing are estimates.
        </p>
      ) : (
        <p className="srm-note">{sprint ? 'Sprint weather holds from Sprint Qualifying.' : 'No rain expected. Neutralisations are the main source of strategic opportunity.'}</p>
      )}
    </section>
  );
}

function LapRuler({ laps }: { laps: number }) {
  const ticks = [];
  const step = laps > 60 ? 10 : laps > 30 ? 10 : 5;
  for (let l = step; l < laps; l += step) ticks.push(l);
  return (
    <div className="srm-ruler" aria-hidden="true">
      <span style={{ left: 0 }}>L1</span>
      {ticks.map((l) => <span key={l} style={{ left: `${((l - 0.5) / laps) * 100}%` }}>{l}</span>)}
      <span style={{ right: 0, left: 'auto' }}>L{laps}</span>
    </div>
  );
}

/* ─── Tyres ────────────────────────────────────────────────────────────── */

function TyrePanel({ guide, sets, startWet }: any) {
  return (
    <section className="srm-panel srm-tyres" aria-labelledby="srm-tyre-t">
      <header className="srm-panel-head"><h3 id="srm-tyre-t"><span className="ses-code">02</span>Tyre allocation</h3><span className="ses-muted">{startWet ? 'Wet tyres' : 'Dry compounds'} · long-run figures</span></header>
      <div className="srm-tyre-table" role="table">
        <div role="row" className="srm-tt-head"><span role="columnheader">Compound</span><span role="columnheader">Sets</span><span role="columnheader">Pace</span><span role="columnheader">Deg / lap</span><span role="columnheader">Stint</span><span role="columnheader">Strengths / weaknesses</span></div>
        {guide.map((g: any) => {
          const st = sets?.[g.compound];
          return (
            <div role="row" key={g.compound} className="srm-tt-row">
              <span role="cell" className="srm-tt-c"><TyreBadge compound={g.compound} />{g.compound}</span>
              <span role="cell">{st ? <>{st.new} new{st.used ? <em> · {st.used} used</em> : null}</> : '–'}</span>
              <span role="cell" className={g.pace < 0 ? 'is-up' : g.pace > 0 ? 'is-down' : ''}>{g.pace === 0 ? 'Ref' : `${g.pace > 0 ? '+' : ''}${g.pace.toFixed(2)}s`}</span>
              <span role="cell">{g.deg.toFixed(3)}s</span>
              <span role="cell">~{g.stint} laps<em> · cliff {g.life}</em></span>
              <span role="cell" className="srm-tt-notes"><b>+</b> {g.pros}<br /><b>−</b> {g.cons}</span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/* ─── One car ──────────────────────────────────────────────────────────── */

function DriverStrategy({ index, driver, grid, plan, info, laps, forecast, sprint, sets, startWet, other, onChange }: any) {
  const name = driver.name;
  const rec = info.recs[0] || null;
  const isRec = rec && rec.compounds.join() === plan.compounds.join() && rec.pitLaps.join() === plan.pitLaps.join();
  const recDelta = rec && info.est ? info.est.total - rec.total : 0;
  const tyreChoices = (stint: number) => (startWet && stint === 0 ? WET_COMPOUNDS : DRY_COMPOUNDS);
  const pitLoss = info.ctx.pitLoss;

  const applyRec = (r: any) => onChange((p: any) => ({ ...makePlan({ compounds: r.compounds, pitLaps: r.pitLaps, windows: r.windows }, { scPolicy: p.scPolicy, approach: p.approach, wetCall: p.wetCall }), source: 'recommended' }));
  const setCompound = (i: number, c: string) => onChange((p: any) => ({ ...p, compounds: p.compounds.map((x: string, k: number) => (k === i ? c : x)), source: 'custom' }));
  const movePit = (i: number, lap: number) => onChange((p: any) => {
    const prev = i > 0 ? p.pitLaps[i - 1] : 0;
    const next = i < p.pitLaps.length - 1 ? p.pitLaps[i + 1] : laps;
    const l = Math.max(prev + MIN_STINT, Math.min(next - MIN_STINT, Math.min(laps - 2, Math.round(lap))));
    const pitLaps = p.pitLaps.map((x: number, k: number) => (k === i ? l : x));
    const shift = l - p.pitLaps[i];
    const windows = (p.windows || []).map((w: any, k: number) => (k === i ? { earliest: w.earliest + shift, optimal: l, latest: w.latest + shift } : w));
    return fitWindows({ ...p, pitLaps, windows, source: 'custom' }, laps);
  });
  const setWindow = (i: number, key: 'earliest' | 'latest', delta: number) => onChange((p: any) => {
    const windows = (p.windows || []).map((w: any, k: number) => {
      if (k !== i) return w;
      const lap = p.pitLaps[i];
      const prev = i > 0 ? p.pitLaps[i - 1] : 0;
      const next = i < p.pitLaps.length - 1 ? p.pitLaps[i + 1] : laps;
      if (key === 'earliest') return { ...w, earliest: Math.max(prev + MIN_STINT, Math.min(lap, w.earliest + delta)) };
      return { ...w, latest: Math.min(Math.min(laps - 2, next - MIN_STINT), Math.max(lap, w.latest + delta)) };
    });
    return { ...p, windows };
  });
  const addStop = () => onChange((p: any) => {
    if (p.pitLaps.length >= MAX_STOPS) return p;
    const bounds = [0, ...p.pitLaps, laps];
    let best = 0; let len = 0;
    for (let k = 0; k < bounds.length - 1; k++) if (bounds[k + 1] - bounds[k] > len) { len = bounds[k + 1] - bounds[k]; best = k; }
    if (len < MIN_STINT * 2 + 2) return p;
    const at = bounds[best] + Math.round(len / 2);
    const pitLaps = [...p.pitLaps, at].sort((x, y) => x - y);
    const compounds = p.compounds.slice();
    const fill = startWet && best === 0 ? 'Medium' : (compounds[best] === 'Medium' ? 'Hard' : 'Medium');
    compounds.splice(best + 1, 0, fill);
    const windows = [...(p.windows || [])];
    windows.splice(best, 0, { earliest: at - 2, optimal: at, latest: at + 2 });
    return fitWindows({ ...p, compounds, pitLaps, windows, source: 'custom' }, laps);
  });
  const removeStop = (i: number) => onChange((p: any) => {
    if (!p.pitLaps.length) return p;
    return fitWindows({
      ...p,
      pitLaps: p.pitLaps.filter((_: any, k: number) => k !== i),
      compounds: p.compounds.filter((_: any, k: number) => k !== i + 1),
      windows: (p.windows || []).filter((_: any, k: number) => k !== i),
      source: 'custom',
    }, laps);
  });
  const resetWindows = () => onChange((p: any) => ({ ...p, windows: info.suggested.map((w: any) => ({ ...w })) }));
  const setApproach = (key: string, v: string) => onChange((p: any) => ({ ...p, approach: { ...p.approach, [key]: v } }));

  const bounds = [0, ...plan.pitLaps, laps];
  const blocking = info.issues.filter((x: any) => x.blocking);
  const warnings = info.issues.filter((x: any) => !x.blocking);
  const split = other && (other.plan.compounds.join() !== plan.compounds.join() || other.plan.pitLaps.join() !== plan.pitLaps.join());

  return (
    <section className={`srm-panel srm-car ${blocking.length ? 'is-blocked' : ''}`} aria-labelledby={`srm-car-${index}`}>
      <header className="srm-car-head">
        <span className="srm-car-num">{index + 1}</span>
        <div>
          <h3 id={`srm-car-${index}`}>{name}</h3>
          <p>Starts P{grid ?? '–'}{!sprint && info.est ? <> · est. {fmtRaceTime(info.est.total)}</> : null}{split ? <span className="srm-split"><Split size={12} strokeWidth={1.75} />Split</span> : null}</p>
        </div>
        <span className={`srm-src is-${plan.source}`}>{plan.source === 'recommended' ? 'Recommended' : plan.source === 'locked' ? 'From your plan' : 'Custom'}</span>
      </header>

      {/* Recommendation */}
      {!sprint && rec && (
        <div className="srm-rec">
          <div className="srm-rec-main">
            <p className="srm-label"><Sparkles size={13} strokeWidth={1.6} />Engineer recommends</p>
            <div className="srm-rec-line">
              <span className="srm-seq">{rec.compounds.map((c: string, k: number) => <React.Fragment key={k}>{k > 0 && <i>→</i>}<TyreBadge compound={c} /></React.Fragment>)}</span>
              <strong>{rec.stops} stop{rec.stops === 1 ? '' : 's'}</strong>
              <span>{rec.windows.map((w: any) => `L${w.earliest}–${w.latest}`).join(' / ')}</span>
              <span>{fmtRaceTime(rec.total)}</span>
            </div>
            {!isRec && <p className="srm-rec-delta">Your plan: {fmtDelta(recDelta)} on the estimate</p>}
          </div>
          {isRec ? <span className="srm-rec-on"><Check size={14} strokeWidth={2} />Applied</span>
            : <button type="button" className="ses-btn is-small" onClick={() => applyRec(rec)}>Use this</button>}
          {info.recs.length > 1 && (
            <div className="srm-alts" role="list" aria-label="Alternative strategies">
              {info.recs.slice(1, 4).map((r: any, k: number) => (
                <button key={k} type="button" role="listitem" className="srm-alt" onClick={() => applyRec(r)} title={`Stops on laps ${r.pitLaps.join(', ')}`}>
                  <span>{seq(r.compounds)}</span><em>{r.stops}-stop · {fmtDelta(r.delta)}</em>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Timeline */}
      <Timeline plan={plan} laps={laps} forecast={forecast} sprint={sprint} onMove={movePit} driver={name} />

      {/* Stints */}
      <div className="srm-block">
        <p className="srm-label"><Timer size={13} strokeWidth={1.6} />{sprint ? 'Starting tyre' : 'Stints and stops'}</p>
        <ol className="srm-stints">
          {plan.compounds.map((c: string, i: number) => {
            const len = bounds[i + 1] - bounds[i];
            const life = tyreLife(startWet && i === 0 ? info.ctx.profiles.wet : info.ctx.profiles.dry, c);
            const over = !isWetTyreName(c) && len > life;
            return (
              <li key={i} className="srm-stint">
                <div className="srm-stint-row">
                  <span className="srm-stint-n">{sprint ? 'Start' : `Stint ${i + 1}`}</span>
                  <div className="ses-seg" role="radiogroup" aria-label={`Stint ${i + 1} tyre`}>
                    {tyreChoices(i).map((t) => (
                      <button key={t} type="button" role="radio" aria-checked={c === t} className={`ses-seg-btn ${c === t ? 'is-on' : ''}`} onClick={() => setCompound(i, t)} title={t}>
                        <TyreBadge compound={t} /><span className="srm-hide-sm">{t === 'Intermediate' ? 'Inter' : t}</span>
                      </button>
                    ))}
                  </div>
                  <span className={`srm-stint-len ${over ? 'is-down' : ''}`}>{sprint ? `${laps} laps` : `L${bounds[i] + 1}–${bounds[i + 1]} · ${len} laps`}{!sprint && <em> / life {Math.round(life)}</em>}</span>
                </div>
                {i < plan.pitLaps.length && (
                  <div className="srm-stop-row">
                    <span className="srm-stop-tag"><Wrench size={12} strokeWidth={1.75} />Stop {i + 1}</span>
                    <div className="ses-stepper">
                      <button type="button" className="ses-iconbtn" aria-label={`Stop ${i + 1} a lap earlier`} onClick={() => movePit(i, plan.pitLaps[i] - 1)}><Minus size={13} /></button>
                      <strong>Lap {plan.pitLaps[i]}</strong>
                      <button type="button" className="ses-iconbtn" aria-label={`Stop ${i + 1} a lap later`} onClick={() => movePit(i, plan.pitLaps[i] + 1)}><Plus size={13} /></button>
                    </div>
                    <button type="button" className="ses-textbtn" onClick={() => removeStop(i)} disabled={!startWet && plan.pitLaps.length <= 1} aria-label={`Remove stop ${i + 1}`}><X size={12} />Remove</button>
                  </div>
                )}
              </li>
            );
          })}
        </ol>
        {!sprint && plan.pitLaps.length < MAX_STOPS && <button type="button" className="ses-textbtn srm-add" onClick={addStop}><Plus size={13} />Add a stop</button>}
      </div>

      {/* Pit windows */}
      {!sprint && plan.pitLaps.length > 0 && (
        <div className="srm-block">
          <p className="srm-label"><Gauge size={13} strokeWidth={1.6} />Pit windows<button type="button" className="ses-textbtn srm-reset" onClick={resetWindows}>Reset to engineer’s</button></p>
          <div className="srm-windows">
            {plan.pitLaps.map((lap: number, i: number) => {
              const w = plan.windows?.[i] || { earliest: lap, latest: lap };
              const sug = info.suggested[i];
              const comp = plan.compounds[i];
              const life = Math.round(tyreLife(startWet && i === 0 ? info.ctx.profiles.wet : info.ctx.profiles.dry, comp));
              return (
                <div key={i} className="srm-win">
                  <p className="srm-win-title">Stop {i + 1}<span>{seq([plan.compounds[i], plan.compounds[i + 1]])}</span></p>
                  <dl className="srm-kv">
                    <div><dt>Earliest</dt><dd><Stepper value={w.earliest} onMinus={() => setWindow(i, 'earliest', -1)} onPlus={() => setWindow(i, 'earliest', 1)} label="earliest lap" /></dd></div>
                    <div><dt>Target</dt><dd className="srm-strong">L{lap}</dd></div>
                    <div><dt>Latest</dt><dd><Stepper value={w.latest} onMinus={() => setWindow(i, 'latest', -1)} onPlus={() => setWindow(i, 'latest', 1)} label="latest lap" /></dd></div>
                    <div><dt>Optimal</dt><dd>L{sug?.optimal ?? lap}{sug && sug.optimal !== lap ? <em> ({fmtLapShift(lap - sug.optimal)})</em> : null}</dd></div>
                    <div><dt>Tyre life</dt><dd>{life} laps<em> on {comp.toLowerCase()}</em></dd></div>
                    <div><dt>Time in pit lane</dt><dd>{pitLoss.toFixed(1)}s<em> · SC {(pitLoss * SC_PIT_FACTOR).toFixed(1)}s</em></dd></div>
                  </dl>
                </div>
              );
            })}
          </div>
          <p className="srm-note">The car stops at the target unless the race says otherwise: it undercuts a car close ahead or covers one behind once the window opens, and extends to the latest lap for an overcut.</p>
        </div>
      )}

      {/* Safety car response */}
      {!sprint && (
        <div className="srm-block">
          <p className="srm-label"><ShieldAlert size={13} strokeWidth={1.6} />Safety car / VSC response</p>
          <div className="srm-policies" role="radiogroup" aria-label={`${name} safety car response`}>
            {Object.entries(SC_POLICIES).map(([id, p]: any) => (
              <button key={id} type="button" role="radio" aria-checked={plan.scPolicy === id} className={`srm-policy ${plan.scPolicy === id ? 'is-on' : ''}`} onClick={() => onChange((x: any) => ({ ...x, scPolicy: id }))}>
                <strong>{p.label}</strong><span>{p.note}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Race management */}
      <div className="srm-block">
        <p className="srm-label"><Zap size={13} strokeWidth={1.6} />Race management</p>
        <div className="srm-mgmt">
          <Seg label="Pace" icon={Gauge} value={plan.approach.pace} options={Object.keys(QUICK_RACE_MODES.pace)} onChange={(v) => setApproach('pace', v)} />
          <Seg label="Tyres" icon={Timer} value={plan.approach.tyres} options={Object.keys(QUICK_RACE_MODES.tyres)} onChange={(v) => setApproach('tyres', v)} />
          <Seg label="Fuel load" icon={Fuel} value={plan.approach.fuel} options={Object.keys(FUEL_MODES)} onChange={(v) => setApproach('fuel', v)} note={(FUEL_MODES as any)[plan.approach.fuel]?.note} />
          <Seg label="Risk" icon={AlertTriangle} value={plan.approach.risk} options={Object.keys(RISK_MODES)} onChange={(v) => setApproach('risk', v)} note={(RISK_MODES as any)[plan.approach.risk]?.note} />
        </div>
      </div>

      {/* Weather call */}
      {!sprint && (forecast.chance > 0 || startWet) && (
        <div className="srm-block">
          <p className="srm-label"><CloudRain size={13} strokeWidth={1.6} />{startWet ? 'Switch to slicks' : 'Switch to wet tyres'}</p>
          <Seg value={plan.wetCall} options={Object.keys(WET_CALLS)} labels={WET_CALLS} onChange={(v) => onChange((x: any) => ({ ...x, wetCall: v }))} note={(WET_CALLS as any)[plan.wetCall]?.note} />
        </div>
      )}

      {/* Estimate breakdown */}
      {!sprint && info.est && (
        <dl className="srm-est" aria-label="Race time estimate">
          <div><dt>Race pace</dt><dd>{fmtRaceTime(info.est.clean)}</dd></div>
          <div><dt>Pit lane</dt><dd>+{info.est.pits.toFixed(1)}s</dd></div>
          <div><dt>Traffic</dt><dd>+{info.est.traffic.toFixed(1)}s</dd></div>
          <div><dt>Safety car value</dt><dd className="is-up">−{info.est.sc.toFixed(1)}s</dd></div>
          {info.est.weather !== 0 && <div><dt>Weather</dt><dd className="is-up">{info.est.weather.toFixed(1)}s</dd></div>}
          <div className="srm-est-total"><dt>Estimated race time</dt><dd>{fmtRaceTime(info.est.total)}</dd></div>
        </dl>
      )}

      {(blocking.length > 0 || warnings.length > 0) && (
        <ul className="srm-issues">
          {[...blocking, ...warnings].map((x: any, k: number) => <li key={k} className={x.blocking ? 'is-block' : ''}><AlertTriangle size={12} strokeWidth={1.75} />{x.text}</li>)}
        </ul>
      )}
    </section>
  );
}

const isWetTyreName = (c: string) => c === 'Intermediate' || c === 'Wet';
const fmtLapShift = (d: number) => (d > 0 ? `${d} later` : `${-d} earlier`);

function Stepper({ value, onMinus, onPlus, label }: any) {
  return (
    <span className="srm-mini-step">
      <button type="button" onClick={onMinus} aria-label={`Move ${label} earlier`}><Minus size={11} /></button>
      <b>L{value}</b>
      <button type="button" onClick={onPlus} aria-label={`Move ${label} later`}><Plus size={11} /></button>
    </span>
  );
}

function Seg({ label, icon: Icon, value, options, onChange, note, labels }: any) {
  return (
    <div className="srm-seg">
      {label && <span className="srm-seg-label">{Icon && <Icon size={12} strokeWidth={1.6} />}{label}</span>}
      <div className="ses-seg" role="radiogroup" aria-label={label || 'Option'}>
        {options.map((o: string) => (
          <button key={o} type="button" role="radio" aria-checked={value === o} className={`ses-seg-btn ${value === o ? 'is-on' : ''}`} onClick={() => onChange(o)}>{labels?.[o]?.label || o}</button>
        ))}
      </div>
      {note && <span className="srm-seg-note">{note}</span>}
    </div>
  );
}

/* ─── Timeline: stints, pit markers (draggable) and windows ───────────── */

function Timeline({ plan, laps, forecast, sprint, onMove, driver }: any) {
  const ref = useRef<HTMLDivElement | null>(null);
  const drag = useRef<number | null>(null);
  const bounds = [0, ...plan.pitLaps, laps];
  const pct = (lap: number) => `${(lap / laps) * 100}%`;
  const lapAt = (clientX: number) => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return null;
    return Math.round(((clientX - r.left) / r.width) * laps);
  };
  const onDown = (i: number) => (e: React.PointerEvent) => {
    drag.current = i;
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
  };
  const onMoveP = (e: React.PointerEvent) => {
    if (drag.current == null) return;
    const l = lapAt(e.clientX);
    if (l != null && l !== plan.pitLaps[drag.current]) onMove(drag.current, l);
  };
  const onUp = () => { drag.current = null; };
  return (
    <div className="srm-tl-wrap">
      <div className="srm-tl" ref={ref} onPointerMove={onMoveP} onPointerUp={onUp} onPointerCancel={onUp} aria-label={`${driver} strategy timeline`}>
        {!sprint && forecast.chance > 0 && (
          <div className="srm-tl-rain" style={{ left: pct(forecast.window[0] - 1), width: pct(forecast.window[1] - forecast.window[0] + 1) }} title={`${forecast.chance}% chance of a weather change`} />
        )}
        {plan.compounds.map((c: string, i: number) => (
          <div key={i} className={`srm-tl-stint is-${c === 'Intermediate' ? 'inter' : c.toLowerCase()}`} style={{ left: pct(bounds[i]), width: pct(bounds[i + 1] - bounds[i]) }}>
            <span>{c === 'Intermediate' ? 'I' : c[0]}<em>{bounds[i + 1] - bounds[i]}</em></span>
          </div>
        ))}
        {(plan.windows || []).map((w: any, i: number) => (
          <div key={`w${i}`} className="srm-tl-win" style={{ left: pct(w.earliest - 1), width: pct(w.latest - w.earliest + 1) }} />
        ))}
        {plan.pitLaps.map((l: number, i: number) => (
          <button key={`p${i}`} type="button" className="srm-tl-pit" style={{ left: pct(l) }} onPointerDown={onDown(i)}
            onKeyDown={(e) => { if (e.key === 'ArrowLeft') { e.preventDefault(); onMove(i, l - 1); } if (e.key === 'ArrowRight') { e.preventDefault(); onMove(i, l + 1); } }}
            aria-label={`Stop ${i + 1} on lap ${l}. Drag or use the arrow keys to move it.`}>
            <span>L{l}</span>
          </button>
        ))}
      </div>
      <LapRuler laps={laps} />
    </div>
  );
}

/* ─── Comparison ───────────────────────────────────────────────────────── */

function Comparison({ a, b, plans, analysis, laps }: any) {
  const pa = plans[a.name]; const pb = plans[b.name];
  const ea = analysis[a.name].est; const eb = analysis[b.name].est;
  const longest = (p: any, info: any) => {
    const bounds = [0, ...p.pitLaps, laps];
    return p.compounds.map((c: string, i: number) => {
      const len = bounds[i + 1] - bounds[i];
      const life = tyreLife(isWetTyreName(c) ? info.ctx.profiles.wet : info.ctx.profiles.dry, c);
      return { c, len, life, ratio: len / life };
    }).reduce((m: any, x: any) => (x.ratio > m.ratio ? x : m));
  };
  const la = longest(pa, analysis[a.name]); const lb = longest(pb, analysis[b.name]);
  const diffs: string[] = [];
  if (pa.compounds[0] !== pb.compounds[0]) diffs.push(`Different starting tyres (${pa.compounds[0].toLowerCase()} vs ${pb.compounds[0].toLowerCase()}): one car has launch grip, the other a longer first stint.`);
  if (pa.pitLaps.length !== pb.pitLaps.length) diffs.push(`${pa.pitLaps.length}-stop against ${pb.pitLaps.length}-stop: track position against fresher tyres.`);
  if (pa.pitLaps[0] != null && pb.pitLaps[0] != null) {
    const gap = Math.abs(pa.pitLaps[0] - pb.pitLaps[0]);
    if (gap >= 4) diffs.push(`First stops ${gap} laps apart: the team covers both the undercut and the overcut, and the cars don't queue in the pit lane.`);
    else if (gap <= 1) diffs.push(`First stops within a lap of each other: the second car may wait behind the first in the pit lane (stacking).`);
  }
  if (pa.scPolicy !== pb.scPolicy) diffs.push(`Different safety-car calls (${SC_POLICIES[pa.scPolicy].short} vs ${SC_POLICIES[pb.scPolicy].short}): whatever happens, one car is on the right side of it.`);
  if (pa.approach.risk !== pb.approach.risk || pa.approach.fuel !== pb.approach.fuel) diffs.push('Different race management: risk or fuel loads split between the cars.');
  const split = diffs.length > 0;
  const rows = [
    { k: 'Starting tyre', a: <TyreBadge compound={pa.compounds[0]} />, b: <TyreBadge compound={pb.compounds[0]} /> },
    { k: 'Sequence', a: seq(pa.compounds), b: seq(pb.compounds) },
    { k: 'Planned stops', a: pa.pitLaps.length, b: pb.pitLaps.length },
    { k: 'Pit windows', a: (pa.windows || []).map((w: any) => `L${w.earliest}–${w.latest}`).join(' / ') || '–', b: (pb.windows || []).map((w: any) => `L${w.earliest}–${w.latest}`).join(' / ') || '–' },
    { k: 'Longest stint vs tyre life', a: `${la.len} / ${Math.round(la.life)} laps (${la.c.toLowerCase()})`, b: `${lb.len} / ${Math.round(lb.life)} laps (${lb.c.toLowerCase()})` },
    { k: 'Safety car', a: SC_POLICIES[pa.scPolicy].short, b: SC_POLICIES[pb.scPolicy].short },
    { k: 'Management', a: `${pa.approach.pace} · ${pa.approach.tyres} · ${pa.approach.fuel} fuel · ${pa.approach.risk}`, b: `${pb.approach.pace} · ${pb.approach.tyres} · ${pb.approach.fuel} fuel · ${pb.approach.risk}` },
    { k: 'Estimated race time', a: ea ? fmtRaceTime(ea.total) : '–', b: eb ? fmtRaceTime(eb.total) : '–', strong: true },
  ];
  return (
    <section className="srm-panel srm-compare" aria-labelledby="srm-cmp-t">
      <header className="srm-panel-head">
        <h3 id="srm-cmp-t"><span className="ses-code">03</span>Strategy comparison</h3>
        <span className={`srm-split-tag ${split ? 'is-on' : ''}`}><Split size={13} strokeWidth={1.75} />{split ? 'Split strategy' : 'Same strategy on both cars'}</span>
      </header>
      <div className="srm-cmp-grid">
        <table className="srm-cmp">
          <thead><tr><th scope="col"><span className="sr-only">Item</span></th><th scope="col">{lastName(a.name)}</th><th scope="col">{lastName(b.name)}</th></tr></thead>
          <tbody>
            {rows.map((r) => <tr key={r.k} className={r.strong ? 'is-strong' : ''}><th scope="row">{r.k}</th><td>{r.a}</td><td>{r.b}</td></tr>)}
            {ea && eb && <tr className="is-delta"><th scope="row">Gap on the estimate</th><td colSpan={2}>{Math.abs(ea.total - eb.total) < 0.5 ? 'Level' : `${lastName(ea.total < eb.total ? a.name : b.name)} ahead by ${Math.abs(ea.total - eb.total).toFixed(1)}s (driver pace included)`}</td></tr>}
          </tbody>
        </table>
        <div className="srm-cmp-notes">
          <p className="srm-label">What the split does</p>
          {diffs.length ? <ul>{diffs.map((d, i) => <li key={i}>{d}</li>)}</ul> : <p className="srm-note">Both cars run the same plan. Splitting the strategies spreads the risk: a safety car or a weather change can't catch both cars out.</p>}
        </div>
      </div>
    </section>
  );
}
