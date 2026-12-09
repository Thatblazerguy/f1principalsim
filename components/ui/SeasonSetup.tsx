import React, { useState, useEffect, useMemo, useRef, useLayoutEffect } from 'react';
import { btn, btnClass } from '../HubLayout.tsx';
import { ChevronRight, ArrowLeft, Check } from 'lucide-react';
import { calendar as CURRENT_CALENDAR } from '../../data/calendar.js';
import { allCircuits as ALL_CIRCUITS } from '../../data/circuitCatalog.js';
import { getTrackPath, hasTrackPath } from '../../data/realTrackLayouts.js';
import { getCircuitProfile } from '../../utils/devProjects.js';
import { getCompetitivenessForecast } from '../../utils/teamState.js';
import { state } from '../../state.js';
import './seasonSetup.css';

type Rules = {
  totalRounds: number; sprints: boolean; weather: boolean;
  scFrequency: string; failures: string; aiAggressiveness: string; mlStrategy: boolean;
};
type Specs = { aero: number; chassis: number; reliability: number };

const STEPS = ['Format', 'Circuits', 'Forecast'];
const LEVELS = [{ v: 'low', l: 'Low' }, { v: 'normal', l: 'Normal' }, { v: 'high', l: 'High' }];
const LENGTHS = [
  { rounds: 6, name: 'Short', note: 'A quick, focused title fight.' },
  { rounds: 12, name: 'Half', note: 'Room for one development cycle.' },
  { rounds: 24, name: 'Full', note: 'The current calendar, or swap in returning circuits.' },
];
const TRACK_TYPES = ['Power', 'Highspeed', 'Technical', 'Street', 'Mixed'];
const ERAS = [
  { v: 'all', l: 'All circuits' },
  { v: 'current', l: 'Current calendar' },
  { v: 'classic', l: 'Returning & former' },
];
const DIFFICULTY_LEVEL: Record<string, number> = { Low: 1, Medium: 2, High: 3, 'Very High': 4 };
const pad = (n: number) => String(n).padStart(2, '0');

// Layouts share a 500×500 canvas but use very different parts of it; crop each
// to its own bounds so every outline fills its slot.
const trackBoxes = new Map<string, string>();
function TrackOutline({ name, className = '' }: { name: string; className?: string }) {
  if (!hasTrackPath(name)) {
    return (
      <svg className={`ss-track ss-track-none ${className}`} viewBox="0 0 100 60" preserveAspectRatio="xMidYMid meet" aria-hidden>
        <rect x="8" y="8" width="84" height="44" rx="22" strokeDasharray="4 5" />
      </svg>
    );
  }
  return <TrackOutlinePath name={name} className={className} />;
}
function TrackOutlinePath({ name, className = '' }: { name: string; className?: string }) {
  const ref = useRef<SVGPathElement>(null);
  const [box, setBox] = useState(() => trackBoxes.get(name) || '0 0 500 500');
  useLayoutEffect(() => {
    if (trackBoxes.has(name) || !ref.current) return;
    const b = ref.current.getBBox();
    if (!b.width || !b.height) return;
    const p = Math.max(b.width, b.height) * 0.06;
    const v = `${b.x - p} ${b.y - p} ${b.width + 2 * p} ${b.height + 2 * p}`;
    trackBoxes.set(name, v);
    setBox(v);
  }, [name]);
  return (
    <svg className={`ss-track ${className}`} viewBox={box} preserveAspectRatio="xMidYMid meet" aria-hidden>
      <path ref={ref} d={getTrackPath(name)} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function Segmented<T extends string | number | boolean>({ label, value, options, onChange }: {
  label: string; value: T; options: { v: T; l: string }[]; onChange: (v: T) => void;
}) {
  return (
    <div className="ss-seg" role="radiogroup" aria-label={label}>
      {options.map(o => (
        <button key={String(o.v)} type="button" role="radio" aria-checked={value === o.v}
          className="ss-seg-opt" onClick={() => onChange(o.v)}>{o.l}</button>
      ))}
    </div>
  );
}

function DifficultyPips({ level }: { level: string }) {
  const n = DIFFICULTY_LEVEL[level] ?? 2;
  return (
    <span className="ss-pips" title={`Difficulty: ${level}`} aria-label={`Difficulty ${level}`}>
      {[1, 2, 3, 4].map(i => <i key={i} data-on={i <= n || undefined} />)}
    </span>
  );
}

/**
 * New-season setup: format → circuits → forecast.
 * `teamSpecs` lets the forecast run before the team exists (new-game setup);
 * otherwise it reads the current team from state (season rollover).
 */
export function SeasonSetup({ onComplete, initialRules = null, teamSpecs = null }: {
  onComplete: (rules: Rules, calendar: any[]) => void;
  initialRules?: Rules | null;
  teamSpecs?: Specs | null;
}) {
  const [step, setStep] = useState(1);
  const [rules, setRules] = useState<Rules>(initialRules || {
    totalRounds: 24, sprints: true, weather: true,
    scFrequency: 'normal', failures: 'normal', aiAggressiveness: 'normal', mlStrategy: true,
  });
  const set = (patch: Partial<Rules>) => setRules(r => ({ ...r, ...patch }));

  const [selected, setSelected] = useState<string[]>(() => CURRENT_CALENDAR.slice(0, rules.totalRounds).map(c => c.name));
  const [typeFilter, setTypeFilter] = useState('All');
  const [era, setEra] = useState('all');

  // Default fill order: the current calendar first, then returning venues.
  const fillOrder = useMemo(() => [...CURRENT_CALENDAR.map(c => c.name), ...ALL_CIRCUITS.filter(c => c.classic).map(c => c.name)], []);
  const fillTo = (prev: string[], n: number) => {
    const next = prev.slice(0, n);
    for (const name of fillOrder) {
      if (next.length >= n) break;
      if (!next.includes(name)) next.push(name);
    }
    return next;
  };

  useEffect(() => {
    // A full season starts from the whole current calendar (keeping any returning circuits already picked).
    if (rules.totalRounds >= CURRENT_CALENDAR.length) setSelected(prev => fillTo(prev, rules.totalRounds));
    else setSelected(prev => prev.length > rules.totalRounds ? prev.slice(0, rules.totalRounds) : prev);
  }, [rules.totalRounds]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { window.scrollTo?.({ top: 0 }); }, [step]);

  // The season always runs in calendar order, whatever order circuits were picked in.
  const season = useMemo(
    () => ALL_CIRCUITS.filter(c => selected.includes(c.name)),
    [selected],
  );
  const sprintVenues = season.filter(c => c.sprint).length;
  const atCap = selected.length >= rules.totalRounds;
  const remaining = rules.totalRounds - selected.length;

  const toggle = (name: string) => {
    setSelected(prev => {
      if (prev.includes(name)) return prev.filter(n => n !== name);
      return prev.length < rules.totalRounds ? [...prev, name] : prev;
    });
  };
  const fillRemaining = () => setSelected(prev => fillTo(prev, rules.totalRounds));
  const classicCount = ALL_CIRCUITS.filter(c => c.classic).length;
  const classicPicked = season.filter(c => c.classic).length;

  const handleComplete = () => {
    onComplete(rules, season.map((c, i) => ({ ...c, round: i + 1 })));
  };

  // ─── Forecast ───────────────────────────────────────────────────────────────
  const specs: Specs | null = teamSpecs || state.team?.specs || null;
  const fieldSize = (state.aiTeams?.length ?? 9) + 1;
  const forecast = useMemo(() => {
    if (!specs) return null;
    const ctx = { ...state, team: { ...(state.team || {}), specs } };
    return season.map(c => {
      const profile = getCircuitProfile(c.circuit);
      const f = getCompetitivenessForecast(ctx, c.circuit);
      return { c, type: profile.type as string, rank: f.rank as number, finish: f.finish as string };
    });
  }, [season, specs]);

  const summary = useMemo(() => {
    if (!forecast) return null;
    const podium = forecast.filter(r => r.rank <= 3).length;
    const points = forecast.filter(r => r.rank > 3 && r.rank <= 6).length;
    const tough = forecast.length - podium - points;
    const avg = forecast.reduce((s, r) => s + r.rank, 0) / Math.max(1, forecast.length);
    const byType = TRACK_TYPES.map(t => {
      const rows = forecast.filter(r => r.type === t);
      return { type: t, count: rows.length, avg: rows.length ? rows.reduce((s, r) => s + r.rank, 0) / rows.length : null };
    }).filter(t => t.count > 0);
    return { podium, points, tough, avg, byType };
  }, [forecast]);

  const tier = (rank: number) => rank <= 3 ? 'podium' : rank <= 6 ? 'points' : 'back';

  // ─── Pieces ─────────────────────────────────────────────────────────────────
  const header = (title: string, subtitle: string, aside?: React.ReactNode) => (
    <header className="ss-head">
      <ol className="ss-stepper" aria-label="Season setup progress">
        {STEPS.map((s, i) => {
          const n = i + 1;
          const status = n === step ? 'current' : n < step ? 'done' : 'todo';
          return (
            <li key={s} data-status={status}>
              <button type="button" disabled={n >= step} onClick={() => setStep(n)}
                aria-current={n === step ? 'step' : undefined}>
                <span className="ss-step-n">{n < step ? <Check size={12} strokeWidth={2.5} /> : n}</span>
                {s}
              </button>
            </li>
          );
        })}
      </ol>
      <div className="ss-head-row">
        <div>
          <h1 className="ss-title">{title}</h1>
          <p className="ss-sub">{subtitle}</p>
        </div>
        {aside}
      </div>
    </header>
  );

  const footer = (summaryText: React.ReactNode, actions: React.ReactNode) => (
    <div className="ss-bar">
      <div className="ss-bar-inner">
        <div className="ss-bar-summary">{summaryText}</div>
        <div className="ss-bar-actions">{actions}</div>
      </div>
    </div>
  );

  const seasonSummary = (
    <>
      <span><b>{rules.totalRounds}</b> rounds</span>
      <span><b>{rules.sprints ? (step === 1 ? 'Sprints on' : `${sprintVenues} sprints`) : 'No sprints'}</b></span>
      <span>{rules.weather ? 'Dynamic weather' : 'Dry only'}</span>
    </>
  );

  // ─── Step 1: format ─────────────────────────────────────────────────────────
  const paramRow = (label: string, desc: string, control: React.ReactNode) => (
    <div className="ss-param">
      <div>
        <div className="ss-param-label">{label}</div>
        <div className="ss-param-desc">{desc}</div>
      </div>
      {control}
    </div>
  );

  const renderStep1 = () => (
    <>
      {header('Championship format', 'Set the length and rules of the coming season. Development costs and build times scale with the number of rounds.')}

      <section className="ss-section">
        <h2 className="ss-h2">Season length</h2>
        <div className="ss-lengths" role="radiogroup" aria-label="Season length">
          {LENGTHS.map(o => (
            <button key={o.rounds} type="button" role="radio" aria-checked={rules.totalRounds === o.rounds}
              className="ss-length" onClick={() => set({ totalRounds: o.rounds })}>
              <span className="ss-length-top">
                <span className="ss-length-name">{o.name} season</span>
                <span className="ss-length-radio" aria-hidden />
              </span>
              <span className="ss-length-num">{o.rounds}<small>rounds</small></span>
              <span className="ss-length-note">{o.note}</span>
              <span className="ss-length-scale">Dev cost &amp; time {Math.round((o.rounds / 24) * 100)}% of a full season</span>
            </button>
          ))}
        </div>
      </section>

      <section className="ss-section">
        <h2 className="ss-h2">Race weekends</h2>
        <div className="ss-panel">
          {paramRow('Sprint weekends', 'Adds a Saturday sprint race, with its own points, at sprint venues.',
            <Segmented label="Sprint weekends" value={rules.sprints} onChange={v => set({ sprints: v })}
              options={[{ v: true, l: 'On' }, { v: false, l: 'Off' }]} />)}
          {paramRow('Weather', 'Dynamic brings rain, changing grip and crossover calls.',
            <Segmented label="Weather" value={rules.weather} onChange={v => set({ weather: v })}
              options={[{ v: true, l: 'Dynamic' }, { v: false, l: 'Dry only' }]} />)}
          {paramRow('Safety cars', 'How often incidents neutralise the race.',
            <Segmented label="Safety cars" value={rules.scFrequency} onChange={v => set({ scFrequency: v })} options={LEVELS} />)}
          {paramRow('Mechanical failures', 'Chance of retirements from parts and power unit wear.',
            <Segmented label="Mechanical failures" value={rules.failures} onChange={v => set({ failures: v })} options={LEVELS} />)}
        </div>
      </section>

      <section className="ss-section">
        <h2 className="ss-h2">Rival teams</h2>
        <div className="ss-panel">
          {paramRow('Driving aggression', 'How hard rival drivers attack and defend wheel to wheel.',
            <Segmented label="AI aggression" value={rules.aiAggressiveness} onChange={v => set({ aiAggressiveness: v })} options={LEVELS} />)}
          {paramRow('Pit wall strategy', 'Race intelligence is trained on real F1 stint data. Classic follows fixed rules.',
            <Segmented label="AI strategy" value={rules.mlStrategy !== false} onChange={v => set({ mlStrategy: v })}
              options={[{ v: true, l: 'Race intelligence' }, { v: false, l: 'Classic' }]} />)}
        </div>
      </section>

      {footer(seasonSummary,
        <button onClick={() => setStep(2)} className={btnClass('primary')} style={btn('primary', 'md')}>
          Choose circuits <ChevronRight size={16} strokeWidth={1.5} />
        </button>)}
    </>
  );

  // ─── Step 2: circuits ───────────────────────────────────────────────────────
  const visible = ALL_CIRCUITS
    .filter(c => era === 'all' || (era === 'classic') === Boolean(c.classic))
    .filter(c => typeFilter === 'All' || getCircuitProfile(c.circuit).type === typeFilter);

  const renderStep2 = () => (
    <>
      {header('Circuits',
        `Pick ${rules.totalRounds} of ${ALL_CIRCUITS.length} circuits: the current calendar plus ${classicCount} returning and former venues. They run in calendar order, whatever order you pick them in.`,
        <div className="ss-count" data-complete={remaining === 0 || undefined}>
          <div className="ss-count-num"><b>{selected.length}</b>/{rules.totalRounds}</div>
          <div className="ss-count-bar"><i style={{ width: `${(selected.length / rules.totalRounds) * 100}%` }} /></div>
        </div>,
      )}

      <div className="ss-toolbar">
        <div className="ss-toolbar-filters">
          <Segmented label="Filter by era" value={era} onChange={v => setEra(String(v))} options={ERAS} />
          <Segmented label="Filter by track type" value={typeFilter} onChange={v => setTypeFilter(String(v))}
            options={['All', ...TRACK_TYPES].map(t => ({ v: t, l: t }))} />
        </div>
        <div className="ss-toolbar-actions">
          <button type="button" className={btnClass('ghost')} style={btn('ghost', 'sm')} onClick={() => setSelected(CURRENT_CALENDAR.slice(0, rules.totalRounds).map(c => c.name))}>Reset to current calendar</button>
          <button type="button" className={btnClass('ghost')} style={btn('ghost', 'sm')} onClick={fillRemaining} disabled={atCap}>Fill in calendar order</button>
          <button type="button" className={btnClass('ghost')} style={btn('ghost', 'sm')} onClick={() => setSelected([])} disabled={selected.length === 0}>Clear</button>
        </div>
      </div>

      <div className="ss-circuits">
        {visible.map(c => {
          const on = selected.includes(c.name);
          const blocked = !on && atCap;
          const profile = getCircuitProfile(c.circuit);
          const roundNo = on ? season.findIndex(s => s.name === c.name) + 1 : null;
          return (
            <button key={c.name} type="button" className="ss-circuit" aria-pressed={on}
              data-blocked={blocked || undefined}
              onClick={() => toggle(c.name)}
              title={blocked ? `Calendar is full: remove a circuit to add ${c.name}` : undefined}>
              <span className="ss-circuit-top">
                <span className="ss-circuit-round">{roundNo ? `R${pad(roundNo)}` : '—'}</span>
                {c.sprint && rules.sprints && <span className="ss-tag">Sprint</span>}
                {c.classic && <span className="ss-tag" data-kind="classic">{c.statusLabel}</span>}
                <span className="ss-check" aria-hidden>{on && <Check size={12} strokeWidth={3} />}</span>
              </span>
              <TrackOutline name={c.name} />
              <span className="ss-circuit-name">{c.name.replace(' Grand Prix', '')}</span>
              <span className="ss-circuit-sub">{c.venue || c.circuit}</span>
              <span className="ss-circuit-meta">
                <span>{profile.type}</span>
                <span className="ss-dot" aria-hidden />
                <span>{c.laps} laps</span>
                <DifficultyPips level={c.difficulty} />
              </span>
            </button>
          );
        })}
      </div>

      {footer(
        remaining > 0
          ? <span className="ss-warn">{remaining} more circuit{remaining === 1 ? '' : 's'} to pick</span>
          : <>{seasonSummary}{classicPicked > 0 && <span><b>{classicPicked}</b> returning</span>}</>,
        <>
          <button onClick={() => setStep(1)} className={btnClass('ghost')} style={btn('ghost', 'md')}><ArrowLeft size={16} strokeWidth={1.5} /> Format</button>
          <button onClick={() => setStep(3)} disabled={remaining !== 0} className={btnClass('primary')} style={btn('primary', 'md')}>
            See forecast <ChevronRight size={16} strokeWidth={1.5} />
          </button>
        </>,
      )}
    </>
  );

  // ─── Step 3: forecast ───────────────────────────────────────────────────────
  const renderStep3 = () => (
    <>
      {header('Season forecast', 'Where your car should run at each round, from its aero, chassis and reliability against the rest of the grid. Upgrades will move these.')}

      {!forecast || !summary ? (
        <div className="ss-panel ss-empty">No car data yet, so there is nothing to forecast. The calendar below is what you will race.</div>
      ) : (
        <>
          <div className="ss-stats">
            <div className="ss-stat"><span>Podium contender</span><b className={summary.podium ? "t-podium" : "t-back"}>{summary.podium}</b><small>rounds</small></div>
            <div className="ss-stat"><span>Points finisher</span><b className={summary.points ? "t-points" : "t-back"}>{summary.points}</b><small>rounds</small></div>
            <div className="ss-stat"><span>Out of the points</span><b className="t-back">{summary.tough}</b><small>rounds</small></div>
            <div className="ss-stat"><span>Average projection</span><b>P{summary.avg.toFixed(1)}</b><small>of {fieldSize}</small></div>
          </div>

          <section className="ss-section">
            <h2 className="ss-h2">By track type</h2>
            <div className="ss-types">
              {summary.byType.map(t => (
                <div key={t.type} className="ss-type">
                  <div className="ss-type-head"><span>{t.type}</span><small>{t.count} round{t.count === 1 ? '' : 's'}</small></div>
                  <div className="ss-type-val" data-tier={tier(Math.round(t.avg!))}>P{t.avg!.toFixed(1)}</div>
                  <div className="ss-type-bar"><i data-tier={tier(Math.round(t.avg!))} style={{ width: `${((fieldSize - t.avg! + 1) / fieldSize) * 100}%` }} /></div>
                </div>
              ))}
            </div>
          </section>
        </>
      )}

      <section className="ss-section">
        <h2 className="ss-h2">Round by round</h2>
        <div className="ss-rounds" role="table" aria-label="Projected finish by round">
          <div className="ss-round ss-round-head" role="row">
            <span role="columnheader">Rd</span>
            <span role="columnheader" />
            <span role="columnheader">Grand Prix</span>
            <span role="columnheader">Type</span>
            <span role="columnheader" className="ss-col-scale">Projected position <small>P1–P{fieldSize}</small></span>
            <span role="columnheader" className="ss-col-end">Outlook</span>
          </div>
          {season.map((c, i) => {
            const row = forecast?.[i];
            const t = row ? tier(row.rank) : null;
            return (
              <div key={c.name} className="ss-round" role="row">
                <span role="cell" className="ss-round-n">{pad(i + 1)}</span>
                <span role="cell"><TrackOutline name={c.name} className="ss-track-sm" /></span>
                <span role="cell" className="ss-round-name">
                  {c.name.replace(' Grand Prix', '')}
                  {c.sprint && rules.sprints && <span className="ss-tag">Sprint</span>}
                  <small>{c.country}</small>
                </span>
                <span role="cell" className="ss-round-type">{getCircuitProfile(c.circuit).type}</span>
                <span role="cell" className="ss-col-scale">
                  {row && (
                    <span className="ss-scale" aria-label={`Projected P${row.rank}`}>
                      {Array.from({ length: fieldSize }, (_, k) => (
                        <i key={k} data-hit={k + 1 === row.rank ? t : undefined} data-zone={k < 3 ? 'podium' : k < 6 ? 'points' : undefined} />
                      ))}
                    </span>
                  )}
                </span>
                <span role="cell" className="ss-col-end">
                  {row ? <><b data-tier={t}>P{row.rank}</b><small data-tier={t}>{t === 'podium' ? 'Podium' : t === 'points' ? 'Points' : 'Midfield'}</small></> : <small>—</small>}
                </span>
              </div>
            );
          })}
        </div>
      </section>

      {footer(seasonSummary,
        <>
          <button onClick={() => setStep(2)} className={btnClass('ghost')} style={btn('ghost', 'md')}><ArrowLeft size={16} strokeWidth={1.5} /> Circuits</button>
          <button onClick={handleComplete} className={btnClass('primary')} style={btn('primary', 'md')}>
            Start the season <ChevronRight size={16} strokeWidth={1.5} />
          </button>
        </>,
      )}
    </>
  );

  return (
    <div className="ss-root">
      {step === 1 && renderStep1()}
      {step === 2 && renderStep2()}
      {step === 3 && renderStep3()}
    </div>
  );
}
