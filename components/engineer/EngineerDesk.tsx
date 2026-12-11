import React, { useMemo, useRef, useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Headphones, X, Play, Send, Check, AlertTriangle } from 'lucide-react';
import { analyseRival, competitionOverview } from '../../game/engineer/teamIntel.js';
import { analyseEngineering } from '../../game/engineer/carAnalysis.js';
import { buildCircuitBriefing } from '../../game/engineer/circuitBriefing.js';
import { answerQuestion, SUGGESTIONS } from '../../game/engineer/engineerChat.js';
import { teamColor } from '../../utils/championshipModel.js';
import './engineer.css';

/*
 * Race engineer workstation. Used on the race weekend screen in `pre` mode
 * (circuit briefing, beat the competition, engineering, ask the engineer).
 * The `live` mode reads a running StrategyAssistant; no screen uses it since
 * the race runs in the quick sim.
 *   pre   on the race weekend screen, before the race (circuit briefing,
 *         beat the competition, engineering, ask the engineer)
 * Every number carries its basis (SIM / MODEL / EST / HIST) so the player can
 * tell simulated values from estimates.
 */

const BASIS_SHORT: Record<string, string> = { sim: 'SIM', model: 'MODEL', estimate: 'EST', history: 'HIST' };
const BASIS_TITLE: Record<string, string> = {
  sim: 'Read directly from the simulation',
  model: "The game's pace model applied to known car, driver and circuit attributes",
  estimate: 'An inference: the simulation does not model this directly',
  history: 'From race history (this save or the historical circuit dataset)',
};
const SEV_LABEL = ['Info', 'Advice', 'Warning', 'Critical'];
const sgn = (v: number, d = 2) => `${v > 0 ? '+' : v < 0 ? '−' : '±'}${Math.abs(v).toFixed(d)}`;
const ease = [0.22, 1, 0.36, 1] as const;

export function Basis({ b }: { b?: string }) {
  if (!b) return null;
  return <span className={`ed-basis is-${b}`} title={BASIS_TITLE[b] || b}>{BASIS_SHORT[b] || b}</span>;
}

export function Conf({ c }: { c?: { value: number; label: string } | null }) {
  if (!c) return null;
  return <span className={`ed-conf is-${c.label.toLowerCase()}`} title="Confidence: how decisive the numbers are, given lap-to-lap noise and what is estimated">{c.label} · {Math.round(c.value * 100)}%</span>;
}

function Facts({ facts }: { facts?: any[] }) {
  if (!facts?.length) return null;
  return (
    <dl className="ed-facts">
      {facts.map((f, i) => <div key={i}><dt>{f.label}</dt><dd><span className="ed-num">{f.value}</span><Basis b={f.basis} /></dd></div>)}
    </dl>
  );
}

function RecCard({ rec, onApply, onDismiss, showCar }: any) {
  const [open, setOpen] = useState(rec.severity >= 2);
  const applied = !!rec.applied;
  return (
    <motion.article layout="position" className={`ed-rec is-sev${rec.severity}`} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.2, ease }}>
      <button type="button" className="ed-rec-head" onClick={() => setOpen(o => !o)} aria-expanded={open}>
        <span className="ed-sev">{SEV_LABEL[rec.severity] || ''}</span>
        {showCar && <span className="ed-car">{rec.code}</span>}
        <strong>{rec.title}</strong>
        <Conf c={rec.confidence} />
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div className="ed-rec-body" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.22, ease }}>
            <dl className="ed-swatr">
              {rec.situation && <div><dt>Situation</dt><dd>{rec.situation}</dd></div>}
              {rec.threat && <div><dt>{/opportun|chance|overcut$/i.test(rec.type) ? 'Opportunity' : 'Threat'}</dt><dd>{rec.threat}</dd></div>}
              {rec.action && <div className="is-action"><dt>Action</dt><dd>{rec.action}</dd></div>}
              {rec.why && <div><dt>Why</dt><dd>{rec.why}</dd></div>}
              {rec.risk && <div><dt>Risk</dt><dd>{rec.risk}</dd></div>}
            </dl>
            <Facts facts={rec.facts} />
            <div className="ed-rec-foot">
              <Basis b={rec.basis} />
              <span className="ed-grow" />
              {onDismiss && <button type="button" className="ed-btn is-ghost" onClick={() => onDismiss(rec)}>Dismiss</button>}
              {rec.command && onApply && (
                <button type="button" className="ed-btn is-primary" disabled={applied} onClick={() => onApply(rec)}>
                  {applied ? <><Check size={13} strokeWidth={2} />Sent</> : rec.actionLabel || 'Apply'}
                </button>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.article>
  );
}

function Seg({ options, value, onPick, label }: any) {
  return (
    <div className="ed-seg" role="radiogroup" aria-label={label}>
      {options.map((o: any) => (
        <button key={o.id} type="button" role="radio" aria-checked={value === o.id} className={value === o.id ? 'is-on' : ''} onClick={() => onPick(o.id)} style={o.color ? { ['--tc' as any]: o.color } : undefined}>
          {o.color && <i />}{o.label}
        </button>
      ))}
    </div>
  );
}

function Section({ title, basis, aside, children }: any) {
  return (
    <section className="ed-sec">
      <header><h3>{title}</h3>{basis && <Basis b={basis} />}<span className="ed-grow" />{aside}</header>
      {children}
    </section>
  );
}

/** Diverging bar: positive = time lost (red), negative = time gained (green). */
function DeltaBar({ v, max }: { v: number; max: number }) {
  const w = Math.min(50, (Math.abs(v) / Math.max(0.01, max)) * 50);
  return (
    <span className="ed-dbar" aria-hidden="true">
      <i className={v > 0 ? 'is-loss' : 'is-gain'} style={v > 0 ? { left: '50%', width: `${w}%` } : { right: '50%', width: `${w}%` }} />
    </span>
  );
}

function Rating({ v }: { v: number }) {
  return <span className="ed-rating" aria-label={`${v} of 10`}><i style={{ width: `${Math.max(4, v * 10)}%` }} /><em className="ed-num">{v}</em></span>;
}

// ─── Live strategy ──────────────────────────────────────────────────────────

function LiveStrategy({ assistant, st, carId, setCarId, onApply }: any) {
  const car = st.cars.find((c: any) => c.carId === carId) || st.cars[0];
  const [sim, setSim] = useState<any>(null);
  const sims = car ? assistant.getSimulation(car.carId) : null;
  const shownSim = sims || (sim && sim.carId === car?.carId && sim.lap === st.lap ? sim.result : null);
  const ev = car?.evaluation;
  const opts = ev?.options?.slice().sort((a: any, b: any) => a.finish - b.finish) || [];
  const others = (car?.recs || []).filter((r: any) => !st.alerts.some((a: any) => a.key === r.key));
  return (
    <>
      {st.cars.length > 1 && (
        <Seg label="Car" value={car?.carId} onPick={setCarId}
          options={st.cars.map((c: any) => ({ id: c.carId, label: `${c.code} · ${c.retired ? 'DNF' : c.finished ? 'Fin' : `P${c.position}`}` }))} />
      )}
      <Section title="Calls" aside={st.alertCount > st.alerts.length ? <em className="ed-muted">{st.alertCount - st.alerts.length} more tracked</em> : null}>
        <AnimatePresence initial={false}>
          {st.alerts.length ? st.alerts.map((a: any) => <RecCard key={a.id} rec={a} showCar={st.cars.length > 1} onApply={onApply} onDismiss={(r: any) => assistant.dismiss(r.id)} />)
            : <p className="ed-empty">No threat or opportunity needs a call right now. The wall keeps watching every car's tyres, gaps and pace.</p>}
        </AnimatePresence>
      </Section>

      {car && !car.retired && !car.finished && (
        <Section title={`${car.code}: pit options`} basis="model" aside={ev ? <em className="ed-muted">{ev.lapsLeft} laps left{ev.neutralisation ? ` · ${ev.neutralisation}` : ''}</em> : null}>
          {opts.length ? (
            <table className="ed-table">
              <thead><tr><th>Option</th><th className="num">Proj.</th><th className="num">Δ race</th><th className="num">Rejoin</th><th className="num">End tyres</th></tr></thead>
              <tbody>
                {opts.map((o: any, i: number) => (
                  <tr key={o.id} className={i === 0 ? 'is-best' : ''}>
                    <td>{o.label}{o.compound && o.k != null ? <em> · {o.compound}</em> : null}{o.cliff ? <em className="ed-warn"> · cliff</em> : null}</td>
                    <td className="num ed-num">P{o.position}</td>
                    <td className="num ed-num">{i === 0 ? 'best' : `+${o.timeVsBest.toFixed(1)}s`}</td>
                    <td className="num ed-num">{o.rejoin?.position ? `P${o.rejoin.position}` : '–'}</td>
                    <td className="num ed-num">{o.endAge != null ? `${Math.round(o.endAge)} laps` : '–'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <p className="ed-empty">{car.pitStatus !== 'None' ? 'In the pit cycle.' : 'No pit decision to model now (final laps or wet crossover).'}</p>}
          {ev?.notes?.length ? <ul className="ed-notes">{ev.notes.map((n: string, i: number) => <li key={i}>{n}</li>)}</ul> : null}
          {opts.length > 0 && (
            <div className="ed-simrow">
              <button type="button" className="ed-btn" onClick={() => setSim({ carId: car.carId, lap: st.lap, result: assistant.simulate(car.carId) })}>
                <Play size={12} strokeWidth={2} />Run race rollouts
              </button>
              <em className="ed-muted">Monte Carlo of the rest of the race with the race's own lap model; rivals follow the AI pit rule.</em>
            </div>
          )}
          {shownSim && (shownSim.available ? (
            <table className="ed-table is-sim">
              <thead><tr><th>{shownSim.rollouts} rollouts</th><th className="num">Avg</th><th className="num">Range</th><th className="num">Gain</th><th className="num">Lose</th></tr></thead>
              <tbody>
                {shownSim.results.slice().sort((a: any, b: any) => a.meanPos - b.meanPos).map((r: any, i: number) => (
                  <tr key={r.id} className={i === 0 ? 'is-best' : ''}>
                    <td>{r.label}</td><td className="num ed-num">P{r.meanPos.toFixed(1)}</td><td className="num ed-num">P{r.p10}–P{r.p90}</td>
                    <td className="num ed-num">{Math.round(r.pGain * 100)}%</td><td className="num ed-num">{Math.round(r.pLoss * 100)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <p className="ed-empty">Rollouts unavailable: {shownSim.reason}</p>)}
        </Section>
      )}

      {car && (car.observedDeg != null || car.modelDeg != null) && (
        <Section title="Tyres">
          <dl className="ed-facts">
            <div><dt>Set</dt><dd><span className="ed-num">{Math.round(car.tyreAge)}-lap {car.compound}</span><Basis b="sim" /></dd></div>
            <div><dt>Life</dt><dd><span className="ed-num">~{Math.round(car.life)} laps</span><Basis b="model" /></dd></div>
            <div><dt>Deg observed</dt><dd><span className="ed-num">{car.observedDeg != null ? `${car.observedDeg.toFixed(3)}s/lap` : 'needs 5 clean laps'}</span><Basis b="sim" /></dd></div>
            <div><dt>Deg model</dt><dd><span className="ed-num">{car.modelDeg != null ? `${car.modelDeg.toFixed(3)}s/lap` : '–'}</span><Basis b="model" /></dd></div>
          </dl>
        </Section>
      )}

      {others.length > 0 && (
        <Section title="Also on the radar">
          {others.slice(0, 4).map((r: any) => <RecCard key={r.key} rec={r} onApply={onApply} />)}
        </Section>
      )}

      <Section title="Automation">
        <label className="ed-toggle"><input type="checkbox" checked={!!st.automation.cover} onChange={e => assistant.setAutomation({ cover: e.target.checked })} /><span>Auto-cover undercut threats</span></label>
        <label className="ed-toggle"><input type="checkbox" checked={!!st.automation.safetyCar} onChange={e => assistant.setAutomation({ safetyCar: e.target.checked })} /><span>Auto-box under safety car when the numbers say so</span></label>
        <p className="ed-muted">Off by default: the wall only advises. When on, it applies critical calls of that kind once per lap and tells the driver on the radio.</p>
      </Section>
    </>
  );
}

// ─── Rivals / Beat the competition ──────────────────────────────────────────

function BeatTheCompetition({ ctx, team }: any) {
  const r = useMemo(() => (team ? analyseRival({ ...ctx, rivalTeam: team }) : null), [team, ctx.key]);
  if (!r) return <p className="ed-empty">Pick a team.</p>;
  const maxPillar = Math.max(0.02, ...r.pillars.map((p: any) => Math.abs(p.seconds)));
  return (
    <>
      <dl className="ed-facts is-wide">
        <div><dt>Race pace</dt><dd><span className={`ed-num ${r.raceGap > 0.02 ? 'is-neg' : r.raceGap < -0.02 ? 'is-pos' : ''}`}>{r.raceGap > 0 ? `${r.raceGap.toFixed(2)}s quicker` : r.raceGap < 0 ? `${(-r.raceGap).toFixed(2)}s slower` : 'level'}</span><Basis b="model" /></dd></div>
        <div><dt>Qualifying</dt><dd><span className={`ed-num ${r.qualiGap > 0.02 ? 'is-neg' : r.qualiGap < -0.02 ? 'is-pos' : ''}`}>{r.qualiGap > 0 ? `${r.qualiGap.toFixed(2)}s quicker` : r.qualiGap < 0 ? `${(-r.qualiGap).toFixed(2)}s slower` : 'level'}</span><Basis b="model" /></dd></div>
        <div><dt>Pass needs</dt><dd><span className="ed-num">{r.passNeed.toFixed(2)}s/lap</span><Basis b="model" /></dd></div>
        <div><dt>Ratings (us / them)</dt><dd><span className="ed-num">A {r.ourSpecs.aero}/{r.specs.aero} · C {r.ourSpecs.chassis}/{r.specs.chassis} · P {r.ourSpecs.power}/{r.specs.power}</span><Basis b="sim" /></dd></div>
      </dl>
      <p className="ed-muted">{r.signNote}. Gaps compare each team's faster driver.</p>
      <div className="ed-two">
        <div>
          <h4>Their biggest edges</h4>
          {r.theirEdges.length ? <ul className="ed-edges">{r.theirEdges.map((x: any) => <li key={x.label}><span>{x.label}</span><span className="ed-num is-neg">{x.seconds.toFixed(2)}s</span><Basis b={x.basis} /></li>)}</ul> : <p className="ed-empty">None measurable.</p>}
        </div>
        <div>
          <h4>Where we gain</h4>
          {r.ourEdges.length ? <ul className="ed-edges">{r.ourEdges.map((x: any) => <li key={x.label}><span>{x.label}</span><span className="ed-num is-pos">{(-x.seconds).toFixed(2)}s</span><Basis b={x.basis} /></li>)}</ul> : <p className="ed-empty">None measurable.</p>}
        </div>
      </div>
      <h4>Circuit fit by area <Basis b="model" /></h4>
      <ul className="ed-bars">
        {r.pillars.map((p: any) => (
          <li key={p.key} title={`${p.source}; circuit demand ${p.demand ?? '–'}/10`}>
            <span>{p.label}</span><DeltaBar v={p.seconds} max={maxPillar} /><span className="ed-num">{sgn(p.seconds)}</span>
          </li>
        ))}
      </ul>
      <h4>Tyre life (laps) <Basis b="model" /></h4>
      <div className="ed-tyres">
        {r.tyres.map((t: any) => <span key={t.compound} className={`ed-tyre is-${t.compound.toLowerCase()}`}><i />{t.compound} <b className="ed-num">{t.ours}</b> vs <b className="ed-num">{t.theirs}</b></span>)}
      </div>
      <h4>How to beat them</h4>
      <ul className="ed-recs">{r.recs.map((x: any, i: number) => <li key={i}><strong>{x.area}</strong><span>{x.text}</span><Basis b={x.basis} /></li>)}</ul>
      {r.history && <p className="ed-muted">This save: {r.history.races} race{r.history.races === 1 ? '' : 's'} on record, {r.history.retirements} retirement{r.history.retirements === 1 ? '' : 's'}{r.history.avgStops != null ? `, ${r.history.avgStops} stops per car on average` : ''}.</p>}
    </>
  );
}

function Rivals({ mode, st, ctx, playerTeam }: any) {
  const teamNames: string[] = useMemo(() => (ctx.teams || []).map((t: any) => t.name).filter((n: string) => n !== playerTeam), [ctx.key]);
  const defaultTeam = useMemo(() => {
    if (mode === 'live') {
      const threat = st?.alerts?.find((a: any) => a.rivalId);
      const rr = threat ? st.rivals.find((r: any) => r.id === threat.rivalId) : null;
      if (rr) return rr.team;
      const ours = st?.rivals?.filter((r: any) => r.isPlayer).sort((a: any, b: any) => a.position - b.position)[0];
      const near = ours ? st.rivals.filter((r: any) => !r.isPlayer && !r.retired).sort((a: any, b: any) => Math.abs(a.position - ours.position) - Math.abs(b.position - ours.position))[0] : null;
      if (near) return near.team;
    }
    return teamNames[0];
  }, [ctx.key]);
  const [teamName, setTeamName] = useState<string>(defaultTeam);
  const team = (ctx.teams || []).find((t: any) => t.name === teamName) || null;
  const overview = useMemo(() => (mode === 'pre' ? competitionOverview({ ...ctx }) : null), [ctx.key, mode]);
  const reads = mode === 'live' ? (st.rivals || []).filter((r: any) => r.team === teamName) : [];
  const teamLine = mode === 'live' ? st.teams.find((t: any) => t.team === teamName) : null;
  return (
    <>
      <div className="ed-select">
        <label htmlFor="ed-team">Team</label>
        <select id="ed-team" value={teamName} onChange={e => setTeamName(e.target.value)}>
          {teamNames.map(n => <option key={n} value={n}>{n}</option>)}
        </select>
      </div>
      {overview && (
        <Section title="Race pace at this circuit" basis="model">
          <ul className="ed-bars is-clickable">
            {overview.map((o: any) => (
              <li key={o.team} className={o.team === teamName ? 'is-on' : ''} onClick={() => setTeamName(o.team)} style={{ ['--tc' as any]: o.color }}>
                <span><i className="ed-dot" />{o.team}</span><DeltaBar v={o.raceGap} max={Math.max(0.3, ...overview.map((x: any) => Math.abs(x.raceGap)))} />
                <span className="ed-num">{o.raceGap > 0 ? `${o.raceGap.toFixed(2)}s quicker` : `${(-o.raceGap).toFixed(2)}s slower`}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {mode === 'live' && (
        <Section title={`${teamName} on track`} aside={teamLine?.split ? <em className="ed-muted">Split strategy</em> : null}>
          {reads.length ? reads.map((r: any) => (
            <div key={r.id} className="ed-read" style={{ ['--tc' as any]: r.color }}>
              <div className="ed-read-head">
                <i className="ed-dot" /><strong>{r.name}</strong><span className="ed-num">P{r.position}</span>
                {r.gapToUs != null && <span className="ed-num ed-muted">{r.gapToUs >= 0 ? `${r.gapToUs.toFixed(1)}s ahead of us` : `${(-r.gapToUs).toFixed(1)}s behind us`}</span>}
              </div>
              {r.retired ? <p className="ed-empty">Retired</p> : (
                <dl className="ed-facts">
                  <div><dt>Tyres</dt><dd><span className="ed-num">{Math.round(r.tyreAge)}-lap {r.compound} · {Math.round(r.wearPct)}%</span><Basis b="sim" /></dd></div>
                  <div><dt>Stops</dt><dd><span className="ed-num">{r.stops}{r.owesCompound ? ' · owes compound' : ''}</span><Basis b="sim" /></dd></div>
                  <div><dt>Next stop</dt><dd><span className="ed-num">{r.pitStatus !== 'None' && r.pitStatus !== 'OutLap' ? 'in the pits' : r.plan.stopsLeft === 0 ? 'to the flag' : `~L${r.plan.onLap} · ${r.plan.compound}`}</span><Basis b="estimate" /></dd></div>
                  <div><dt>Pace vs us</dt><dd><span className={`ed-num ${r.relPace != null && r.relPace < -0.05 ? 'is-neg' : r.relPace > 0.05 ? 'is-pos' : ''}`}>{r.relPace == null ? 'needs clean laps' : r.relPace < 0 ? `${(-r.relPace).toFixed(2)}s quicker` : `${r.relPace.toFixed(2)}s slower`}</span><Basis b="sim" /></dd></div>
                  <div><dt>Driving</dt><dd><span className="ed-num">{r.pushing ? 'pushing' : r.managing ? 'managing' : r.residual == null ? '–' : 'to model'}</span><Basis b="estimate" /></dd></div>
                  <div><dt>Deg</dt><dd><span className="ed-num">{r.observedDeg != null ? `${r.observedDeg.toFixed(3)}s/lap` : '–'} vs {r.modelDeg.toFixed(3)}</span><Basis b="sim" /></dd></div>
                </dl>
              )}
            </div>
          )) : <p className="ed-empty">No cars from this team in the race.</p>}
        </Section>
      )}
      <Section title={`Beat ${teamName}`}>
        <BeatTheCompetition ctx={ctx} team={team} />
      </Section>
    </>
  );
}

// ─── Engineering ────────────────────────────────────────────────────────────

const REC_GROUPS = [
  { id: 'setup', label: 'Immediate setup' },
  { id: 'driver', label: 'Driver management' },
  { id: 'rnd', label: 'Future R&D' },
  { id: 'strategy', label: 'Strategic compensation' },
];

function Engineering({ ctx, playerTeam, observed }: any) {
  const teamNames: string[] = (ctx.teams || []).map((t: any) => t.name).filter((n: string) => n !== playerTeam);
  const [rivalName, setRivalName] = useState<string>('');
  const rival = (ctx.teams || []).find((t: any) => t.name === rivalName) || null;
  const obsKey = observed ? Object.values(observed).map((v: any) => Math.round(v * 20)).join(',') : '';
  const r = useMemo(() => analyseEngineering({ ...ctx, rivalTeam: rival, live: observed ? { observed } : null }), [ctx.key, rivalName, obsKey]);
  if (!r) return <p className="ed-empty">No data.</p>;
  const max = Math.max(0.05, ...r.phases.map((p: any) => Math.abs(p.seconds)));
  return (
    <>
      <div className="ed-select">
        <label htmlFor="ed-rival">Compare with</label>
        <select id="ed-rival" value={rivalName} onChange={e => setRivalName(e.target.value)}>
          <option value="">Closest quicker team{!rivalName && r.rival ? ` (${r.rival})` : ''}</option>
          {teamNames.map(n => <option key={n} value={n}>{n}</option>)}
        </select>
      </div>
      <p className="ed-headline">{r.headline}</p>
      {r.observed && <p className="ed-observed"><Basis b="sim" />{r.observed.text}</p>}
      <Section title={`Time by lap phase vs ${r.rival || 'rival'}`} basis="estimate">
        <ul className="ed-bars">
          {r.phases.map((p: any) => (
            <li key={p.key} title={p.mainCause ? `Mainly ${p.mainCause.toLowerCase()}` : ''}>
              <span>{p.label}</span><DeltaBar v={p.seconds} max={max} /><span className="ed-num">{p.seconds > 0 ? `−${p.seconds.toFixed(2)}` : p.seconds < 0 ? `+${(-p.seconds).toFixed(2)}` : '0.00'}s</span>
            </li>
          ))}
        </ul>
        <p className="ed-muted">{r.note} Red: where we lose time; green: where we gain.</p>
      </Section>
      {REC_GROUPS.map(g => (
        <Section key={g.id} title={g.label}>
          <ul className="ed-recs">{(r.recommendations[g.id] || []).map((x: any, i: number) => <li key={i}><span>{x.text}</span><Basis b={x.basis} /></li>)}</ul>
        </Section>
      ))}
      {r.playerSpecs && (
        <Section title="Our car attributes" basis="sim">
          <dl className="ed-facts">
            {Object.entries(r.playerSpecs).filter(([, v]) => Number.isFinite(v as number)).map(([k, v]: any) => (
              <div key={k}><dt>{k.replace(/([A-Z])/g, ' $1').replace(/^./, (c: string) => c.toUpperCase())}</dt><dd><span className="ed-num">{Math.round(v * 10) / 10}</span></dd></div>
            ))}
          </dl>
        </Section>
      )}
    </>
  );
}

// ─── Circuit briefing ───────────────────────────────────────────────────────

function Circuit({ ctx }: any) {
  const b = useMemo(() => buildCircuitBriefing(ctx), [ctx.key]);
  if (!b) return <p className="ed-empty">No circuit data.</p>;
  return (
    <>
      <p className="ed-headline">{b.summary}</p>
      <Facts facts={b.facts} />
      <Section title="Priorities for this Grand Prix">
        <ol className="ed-prio">{b.priorities.slice(0, 5).map((p: any) => <li key={p.key}><span>{p.text}</span><Basis b={p.basis} /></li>)}</ol>
      </Section>
      <Section title="What the circuit demands" aside={<em className="ed-muted">1–10</em>}>
        <ul className="ed-demands">
          {b.demands.map((d: any) => <li key={d.key}><span>{d.label}</span><Rating v={d.value} /><Basis b={d.basis} /></li>)}
        </ul>
        <p className="ed-muted">High/medium/low-speed corner and traction ratings are estimated from the circuit's downforce and mechanical-grip demands.</p>
      </Section>
      <Section title="Strategy picture" basis="model">
        <dl className="ed-facts">
          {b.strategy.life && Object.entries(b.strategy.life).map(([c, l]: any) => <div key={c}><dt>{c} life</dt><dd><span className="ed-num">~{l} laps</span><Basis b="model" /></dd></div>)}
          <div><dt>VSC chance</dt><dd><span className="ed-num">{b.strategy.vscChance ?? '–'}%</span><Basis b="model" /></dd></div>
          <div><dt>Undercut success</dt><dd><span className="ed-num">{b.strategy.undercutSuccess ?? '–'}%</span><Basis b="history" /></dd></div>
        </dl>
        {b.strategy.plans.length > 0 && (
          <table className="ed-table">
            <thead><tr><th>Plan (pace model, no traffic)</th><th className="num">Δ race</th></tr></thead>
            <tbody>{b.strategy.plans.map((p: any, i: number) => <tr key={p.label} className={i === 0 ? 'is-best' : ''}><td>{p.label}</td><td className="num ed-num">{i === 0 ? 'best' : `+${p.delta.toFixed(1)}s`}</td></tr>)}</tbody>
          </table>
        )}
        <ul className="ed-recs">{b.strategy.notes.map((n: any, i: number) => <li key={i}><span>{n.text}</span><Basis b={n.basis} /></li>)}</ul>
        <p className="ed-muted">Data: {b.strategy.evidence}</p>
      </Section>
      {b.setup && (
        <Section title="Baseline setup direction" basis="model">
          <ul className="ed-demands">{b.setup.map((s: any) => <li key={s.key}><span>{s.label}</span><Rating v={Math.round(s.value) / 10} /></li>)}</ul>
          <p className="ed-muted">Generic physics for this circuit and car. Each circuit hides its own optimum on top; practice running finds it.</p>
        </Section>
      )}
    </>
  );
}

// ─── Ask the engineer ───────────────────────────────────────────────────────

function Ask({ mode, chatCtx, store }: any) {
  const [log, setLog] = useState<any[]>(() => store.current || []);
  const [q, setQ] = useState('');
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => { store.current = log; endRef.current?.scrollIntoView({ block: 'nearest' }); }, [log]);
  const ask = (text: string) => {
    const t = text.trim(); if (!t) return;
    const a = answerQuestion(t, chatCtx());
    setLog(l => [...l.slice(-20), { q: t, a }]);
    setQ('');
  };
  const suggestions = SUGGESTIONS[mode === 'live' ? 'live' : 'pre'];
  return (
    <div className="ed-ask">
      <div className="ed-ask-log" aria-live="polite">
        {log.length === 0 && <p className="ed-empty">Ask about pit timing, undercuts, defending, rival strategy, where we lose time or this circuit. Answers come from the race's own numbers; questions it can't work out get a list of ones it can.</p>}
        {log.map((m, i) => (
          <div key={i} className="ed-msg">
            <p className="ed-q">{m.q}</p>
            <div className="ed-a">
              <p>{m.a.answer} <Conf c={m.a.confidence} /></p>
              {m.a.bullets?.length > 0 && <ul>{m.a.bullets.map((b: string, j: number) => <li key={j}>{b}</li>)}</ul>}
              <Facts facts={m.a.facts} />
              {m.a.followUps?.length > 0 && <div className="ed-chips">{m.a.followUps.map((f: string) => <button key={f} type="button" className="ed-chip" onClick={() => ask(f)}>{f}</button>)}</div>}
            </div>
          </div>
        ))}
        <div ref={endRef} />
      </div>
      <div className="ed-chips">{suggestions.map(s => <button key={s} type="button" className="ed-chip" onClick={() => ask(s)}>{s}</button>)}</div>
      <form className="ed-ask-form" onSubmit={e => { e.preventDefault(); ask(q); }}>
        <input value={q} onChange={e => setQ(e.target.value)} placeholder={mode === 'live' ? 'Should I pit now?' : 'How do we beat Ferrari?'} aria-label="Question for the race engineer" />
        <button type="submit" className="ed-btn is-primary" disabled={!q.trim()} aria-label="Ask"><Send size={13} strokeWidth={2} /></button>
      </form>
    </div>
  );
}

// ─── Desk ───────────────────────────────────────────────────────────────────

const LIVE_TABS = [
  { id: 'strategy', label: 'Live strategy' },
  { id: 'rivals', label: 'Rival intel' },
  { id: 'engineering', label: 'Engineering' },
  { id: 'circuit', label: 'Circuit' },
  { id: 'ask', label: 'Ask engineer' },
];
const PRE_TABS = [
  { id: 'circuit', label: 'Circuit briefing' },
  { id: 'rivals', label: 'Beat the competition' },
  { id: 'engineering', label: 'Engineering' },
  { id: 'ask', label: 'Ask engineer' },
];

/**
 * @param mode     'live' | 'pre'
 * @param assistant  StrategyAssistant (live)
 * @param pre      { ourTeam, teams, track, appState, weekendContext, isWet, roundStrategies, remainingTracks } (pre, and live for team-level tabs)
 */
export function EngineerDesk({ mode, assistant, pre, focusId, setFocusId, onApply, onClose, variant = 'overlay' }: any) {
  const tabs = mode === 'live' ? LIVE_TABS : PRE_TABS;
  const [tab, setTab] = useState<string>(tabs[0].id);
  const chatStore = useRef<any[]>(assistant?.chatLog || []);
  useEffect(() => () => { if (assistant) assistant.chatLog = chatStore.current; }, [assistant]);
  const st = mode === 'live' ? assistant?.getState?.() : null;
  const playerTeam = pre?.ourTeam?.name;
  // Team-level analyses only need recomputing when the inputs change (per lap at most in a live race)
  const lapBucket = st ? st.lap : 0;
  const ctx = useMemo(() => ({ ...pre, key: `${pre?.track?.round}|${pre?.ourTeam?.name}|${pre?.isWet ? 'w' : 'd'}|${lapBucket}` }), [pre, lapBucket]);
  const observed = useMemo(() => {
    if (mode !== 'live' || !assistant) return null;
    const rows = assistant.observedTeamPace?.() || [];
    return rows.length ? Object.fromEntries(rows.map((x: any) => [x.team, x.pace])) : null;
  }, [lapBucket, mode]);
  const carId = focusId || st?.cars?.[0]?.carId;
  const urgent = st?.alerts?.filter((a: any) => a.severity >= 2).length || 0;
  const chatCtx = () => (mode === 'live' ? { mode: 'live', assistant, carId, appState: pre?.appState, weekendContext: pre?.weekendContext, remainingTracks: pre?.remainingTracks, roundStrategies: pre?.roundStrategies } : { mode: 'pre', ...pre });

  return (
    <motion.section className={`ed-desk is-${variant}`} aria-label="Race engineer" initial={{ opacity: 0, x: variant === 'overlay' ? 16 : 0, y: variant === 'overlay' ? 0 : 8 }} animate={{ opacity: 1, x: 0, y: 0 }} exit={{ opacity: 0, x: 16 }} transition={{ duration: 0.25, ease }}>
      <header className="ed-head">
        <Headphones size={15} strokeWidth={1.75} />
        <h2>Race engineer</h2>
        {st && <span className="ed-num ed-muted">L{Math.min(st.lap, st.totalLaps)}/{st.totalLaps}{st.neutralisation ? ` · ${st.neutralisation}` : ''}</span>}
        {urgent > 0 && <span className="ed-badge" title="Warnings and critical calls"><AlertTriangle size={11} strokeWidth={2} />{urgent}</span>}
        <span className="ed-grow" />
        {onClose && <button type="button" className="ed-icon" onClick={onClose} aria-label="Close race engineer" title="Close (E)"><X size={15} strokeWidth={1.75} /></button>}
      </header>
      <nav className="ed-tabs" role="tablist" aria-label="Race engineer sections">
        {tabs.map(t => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'is-on' : ''} onClick={() => setTab(t.id)}>
            {tab === t.id && <motion.span layoutId={`ed-tab-${variant}`} className="ed-tab-on" transition={{ duration: 0.22, ease }} />}
            <span>{t.label}{t.id === 'strategy' && urgent > 0 ? <b className="ed-dotbadge" /> : null}</span>
          </button>
        ))}
      </nav>
      <div className="ed-body">
        {tab === 'strategy' && st && <LiveStrategy assistant={assistant} st={st} carId={carId} setCarId={setFocusId} onApply={onApply} />}
        {tab === 'rivals' && <Rivals mode={mode} st={st} ctx={ctx} playerTeam={playerTeam} />}
        {tab === 'engineering' && <Engineering ctx={ctx} playerTeam={playerTeam} observed={observed} />}
        {tab === 'circuit' && <Circuit ctx={ctx} />}
        {tab === 'ask' && <Ask mode={mode} chatCtx={chatCtx} store={chatStore} />}
      </div>
    </motion.section>
  );
}

/** Compact strip for the pit wall: the most important live call. */
export function EngineerStrip({ assistant, carId, onOpen, onApply }: any) {
  const st = assistant?.getState?.();
  const top = st?.alerts?.find((a: any) => a.severity >= 2 && (!carId || a.carId === carId)) || null;
  if (!top) return null;
  return (
    <motion.div className={`ed-strip is-sev${top.severity}`} initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} transition={{ duration: 0.22, ease }}>
      <div><strong>{top.title}</strong><em>{top.action}</em></div>
      <div className="ed-strip-act">
        <button type="button" className="ed-btn is-ghost" onClick={onOpen}>Details</button>
        {top.command && !top.applied && <button type="button" className="ed-btn is-primary" onClick={() => onApply(top)}>{top.actionLabel || 'Apply'}</button>}
      </div>
    </motion.div>
  );
}

export { teamColor };
