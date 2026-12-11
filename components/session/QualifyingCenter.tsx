import React, { useEffect, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { Timer, Play, ChevronRight, Flag, AlertTriangle, CircleCheck, CircleX, Users, Clock, RotateCcw, Warehouse, ListChecks, Plus } from 'lucide-react';
import {
  stageStandings, stageAdvice, qualiConfig, stageCompound, pendingDecision, nextDecisionMinute, runOutlook, RUN_FAILURES, normTyreSets,
} from '../../game/weekend/qualifyingSession.js';
import { planQualiStage, stageEntrants } from '../../game/weekend/sessionRunner.js';
import { knockoutPlan } from '../../game/weekend/regulations.js';
import { sessionConditions, gripAt } from '../../game/weekend/conditions.js';
import {
  usePlayback, PlaybackBar, Conditions, SessionTrack, LineChart, Panel, TeamStripe, TyreBadge,
  carCode, teamColor, fmtLap, fmtGap, fmtSec, fmtClockMin, type TrackMarker,
} from './kit.tsx';

/*
 * Knockout qualifying for both formats (Q1–Q3, SQ1–SQ3). Each stage:
 *   1. plan   — runs, release window and tyre per driver, with advice from the planned stage
 *   2. live   — the stage replays on its clock: sectors, status, provisional cut-off
 *   3. result — full classification, eliminated and advancing cars; confirm to move on
 */

const QUALI_RATE = 0.8; // simulated minutes per second at 1×

export function QualifyingCenter({ s, ctx, session, weather, onBegin, onRunStage, onDecide, onConfirm, busy }: any) {
  const { wp } = ctx;
  const rec = wp.sessions?.[session.id];
  const cfg = qualiConfig(session.id);
  const fieldSize = ctx.teams.reduce((n: number, t: any) => n + t.drivers.length, 0);
  const ko = knockoutPlan(fieldSize);
  const cond = sessionConditions(weather, session.id, Boolean(wp.isWet));

  if (!rec || rec.status !== 'in_progress') {
    return (
      <div className="ses-root ses-quali">
        <div className="ses-hero">
          <div>
            <p className="ses-kicker"><span className="ses-tag is-quali">{session.short}</span>{session.day} · sets the {session.id === 'SQ' ? 'Sprint' : 'Grand Prix'} grid</p>
            <h2 className="ses-title">{session.label}</h2>
            <p className="ses-sub">Three knockout stages. The slowest {ko.eliminated[0]} drop out after {cfg.stages[0].id}, the next {ko.eliminated[1]} after {cfg.stages[1].id}; the top {ko.running[2]} fight for {session.id === 'SQ' ? 'sprint pole' : 'pole'} in {cfg.stages[2].id}. Starting the session puts the cars in parc fermé{session.id === 'Q' && wp.format === 'sprint' ? ' (already in force since Sprint Qualifying)' : ''}.</p>
          </div>
          <Conditions cond={cond} grip={cond.gripStart} />
        </div>
        <div className="ses-stagestrip">
          {cfg.stages.map((st: any, i: number) => (
            <div key={st.id} className="ses-stagecard">
              <span className="ses-tag is-quali">{st.id}</span>
              <strong>{st.minutes} min</strong>
              <em>{ko.running[i]} cars · {ko.eliminated[i] ? `${ko.eliminated[i]} out` : 'pole shoot-out'}</em>
              <em>{wp.isWet ? 'Intermediates' : st.compounds.join(' or ')}{session.id === 'SQ' && !wp.isWet ? ' (mandatory)' : ''}</em>
            </div>
          ))}
        </div>
        <div className="ses-actions ses-center">
          <button type="button" className="ses-btn is-primary" disabled={busy} onClick={onBegin}><Play size={15} strokeWidth={1.75} />Start {session.label}</button>
        </div>
      </div>
    );
  }

  const stageIdx = rec.stageIndex;
  const stage = cfg.stages[stageIdx];
  if (rec.pendingStage && rec.stages?.[stageIdx]) {
    return <StageLive key={`${session.id}-${stageIdx}`} s={s} ctx={ctx} session={session} cfg={cfg} stage={stage} result={rec.stages[stageIdx]} fieldSize={fieldSize} cond={cond} onConfirm={onConfirm} onDecide={onDecide} busy={busy} isLast={stageIdx === cfg.stages.length - 1} />;
  }
  return <StagePlan key={`${session.id}-${stageIdx}`} s={s} ctx={ctx} session={session} rec={rec} cfg={cfg} stage={stage} cond={cond} ko={ko} onRunStage={onRunStage} busy={busy} />;
}

/* ─── Stage planning ───────────────────────────────────────────────────── */

function StagePlan({ s, ctx, session, rec, cfg, stage, cond, ko, onRunStage, busy }: any) {
  const planned = useMemo(() => planQualiStage(s, ctx, session.id), [session.id, rec.stageIndex]);
  const entrants: string[] = stageEntrants(ctx, rec);
  const drivers = ctx.teams[0].drivers;
  const running = drivers.filter((d: any) => entrants.includes(d.name));
  const advice = useMemo(() => Object.fromEntries(running.map((d: any) => [d.name, stageAdvice(planned, d.name, rec.tyreSets?.[d.name])])), [planned]);
  const [plans, setPlans] = useState<Record<string, any>>(() => Object.fromEntries(running.map((d: any) => {
    const a = advice[d.name];
    return [d.name, { runs: a ? Math.min(2, a.maxRuns) : 2, release: a?.recommended || 'late', compound: a?.compound || stageCompound(stage, ctx.wp.isWet) }];
  })));
  const set = (n: string, k: string, v: any) => setPlans((p) => ({ ...p, [n]: { ...p[n], [k]: v } }));
  const prevStage = rec.stages?.[rec.stageIndex - 1];
  const first = advice[running[0]?.name];

  return (
    <div className="ses-root ses-quali">
      <StageHeader session={session} cfg={cfg} stageIdx={rec.stageIndex} cond={cond} round={ctx.round} label="Plan the stage" remaining={entrants.length} />
      {prevStage && (
        <p className="ses-note">{prevStage.stageId} complete. Eliminated: {prevStage.eliminated.map((n: string) => carCode(n)).join(', ')}.</p>
      )}
      <div className="ses-plan">
        {drivers.map((d: any) => {
          if (!entrants.includes(d.name)) {
            const out = (rec.stages || []).find((st: any) => st.eliminated.includes(d.name));
            const row = out?.rows.find((r: any) => r.name === d.name);
            return (
              <Panel key={d.name} title={d.name} code={carCode(d.name)} className="is-out">
                <p className="ses-empty"><CircleX size={14} strokeWidth={1.6} /> Out in {out?.stageId} · P{row?.pos} · {fmtLap(row?.best)}. Lines up P{row?.pos} before any penalties.</p>
              </Panel>
            );
          }
          const a = advice[d.name];
          const p = plans[d.name];
          const sets = normTyreSets(rec.tyreSets?.[d.name], session.id);
          const compounds = ctx.wp.isWet ? ['Intermediate'] : ['Soft', 'Medium'];
          return (
            <Panel key={d.name} title={d.name} code={carCode(d.name)} aside={<span className="ses-muted" title="New sets · used sets">Tyres: {compounds.map((c) => `${c[0]} ${sets[c] ?? 0} new${sets.used[c] ? ` + ${sets.used[c]} used` : ''}`).join(' · ')}</span>}>
              <div className="ses-field">
                <span className="ses-label">Runs</span>
                <div className="ses-seg">{[1, 2, 3].map((n) => (
                  <button key={n} type="button" className={`ses-seg-btn ${p.runs === n ? 'is-on' : ''}`} disabled={a && n > a.maxRuns}
                    title={a && n > a.maxRuns ? (n > a.runsByTime ? `Only ${a.runsByTime} run${a.runsByTime > 1 ? 's' : ''} fit in ${stage.minutes} minutes` : 'Not enough tyre sets') : undefined}
                    onClick={() => set(d.name, 'runs', n)}>{n === 3 ? '3 runs (if time allows)' : `${n} run${n > 1 ? 's' : ''}`}</button>
                ))}</div>
                {a && <p className="ses-hint">{runPlanHint(a, p.runs, stage, rec.stageIndex, cfg)}</p>}
                {a?.fitFor && a.fitFor[p.release]?.[p.runs] < p.runs && (
                  <p className="ses-warnline"><AlertTriangle size={12} strokeWidth={1.75} />Only {a.fitFor[p.release][p.runs]} run{a.fitFor[p.release][p.runs] > 1 ? 's' : ''} fit{a.fitFor[p.release][p.runs] > 1 ? '' : 's'} with a {p.release} final release{p.release !== 'late' && a.fitFor.late?.[p.runs] > a.fitFor[p.release][p.runs] ? '. Release the final run late to fit more.' : '.'}</p>
                )}
              </div>
              <div className="ses-field">
                <span className="ses-label">{p.runs > 1 ? 'Final run release' : 'Release'}</span>
                <div className="ses-release">
                  {(a?.options || []).map((o: any) => (
                    <button key={o.window} type="button" className={`ses-release-opt ${p.release === o.window ? 'is-on' : ''}`} onClick={() => set(d.name, 'release', o.window)}>
                      <strong>{o.window[0].toUpperCase() + o.window.slice(1)}{a.recommended === o.window ? <em className="ses-rec">Recommended</em> : null}</strong>
                      <span>~{fmtClockMin(o.release)} in · {o.density.toFixed(0)} cars around</span>
                      <span>Est. loss +{o.vsBest.toFixed(3)}s</span>
                    </button>
                  ))}
                </div>
              </div>
              {!ctx.wp.isWet && stage.compounds.length > 1 && (
                <div className="ses-field">
                  <span className="ses-label">Tyre</span>
                  <div className="ses-seg">{stage.compounds.map((c: string) => (
                    <button key={c} type="button" className={`ses-seg-btn ${p.compound === c ? 'is-on' : ''}`} onClick={() => set(d.name, 'compound', c)}><TyreBadge compound={c} />{c}{(sets[c] ?? 0) === 0 ? ' (used set)' : ''}</button>
                  ))}</div>
                </div>
              )}
              {!ctx.wp.isWet && stage.compounds.length === 1 && <p className="ses-note">{stage.compounds[0]} tyres are mandatory in {stage.id}{a?.requireNew ? ', and every run needs a new set' : ''}.</p>}
            </Panel>
          );
        })}
        <Panel title="Qualifying strategy" code="i">
          {first ? (
            <>
              <LineChart height={120} xLabel="Minute" yLabel="Cars on track" yFormat={(v) => v.toFixed(0)} xDomain={[0, stage.minutes]} yDomain={[0, Math.max(4, first.trafficPeak.cars)]}
                series={[{ id: 'traffic', label: 'Rival cars on track', color: 'var(--hub-warn)', emphasis: true, points: first.traffic.map((p: any) => [p.minute, p.cars] as [number, number]) }]} />
              <ul className="ses-brief">
                <li><span>Recommended release</span><strong>{first.recommended[0].toUpperCase() + first.recommended.slice(1)}</strong></li>
                <li><span>Track evolution this stage</span><strong>−{first.evolutionGain.toFixed(3)} s</strong></li>
                <li><span>Traffic peak</span><strong>{first.trafficPeak.cars} cars at {fmtClockMin(first.trafficPeak.minute)}</strong></li>
                <li><span>Run length</span><strong>{first.runMinutes.toFixed(1)} min incl. turnaround</strong></li>
                <li><span>Runs that fit the stage</span><strong>{first.runsByTime} (tyres allow {first.maxRuns})</strong></li>
                <li><span>Failed lap</span><strong>Retry if time and a set allow</strong></li>
                <li><span>Cut-off</span><strong>{ko.eliminated[rec.stageIndex] ? `Top ${ko.running[rec.stageIndex] - ko.eliminated[rec.stageIndex]} advance` : 'Pole position'}</strong></li>
              </ul>
              <p className="ses-note">Traffic is from the rival teams' planned runs in this stage. Later laps gain grip but risk traffic, and a lost final lap can't be recovered.</p>
            </>
          ) : <p className="ses-empty">Neither car is running in this stage.</p>}
          <div className="ses-actions">
            <button type="button" className="ses-btn is-primary" disabled={busy} onClick={() => onRunStage(plans)}><Timer size={15} strokeWidth={1.75} />Go green · {stage.id}</button>
          </div>
        </Panel>
      </div>
    </div>
  );
}

/** One line on what a run count means for this car: time, tyres, cut-off. */
function runPlanHint(a: any, runs: number, stage: any, stageIndex: number, cfg: any) {
  const later = cfg.stages.length - 1 - stageIndex;
  const newLeft = (a.newSets ?? 0) - runs;
  const parts: string[] = [];
  if (runs === 1) parts.push('One lap: a failed attempt needs a retry, and the time may not be there');
  else if (runs === 2) parts.push('A banker lap, then a final attempt on the best track');
  else parts.push('Three attempts if the clock allows; the earliest is dropped if it doesn\'t');
  if (a.newSets != null) {
    if (newLeft < 0) parts.push(a.requireNew ? 'not enough new sets' : `${-newLeft} run${-newLeft > 1 ? 's' : ''} on a used set (slower)`);
    else if (later > 0) parts.push(`leaves ${newLeft} new ${a.compound.toLowerCase()} set${newLeft === 1 ? '' : 's'} for ${later === 1 ? cfg.stages[stageIndex + 1].id : `${cfg.stages[stageIndex + 1].id}–${cfg.stages[cfg.stages.length - 1].id}`}`);
  }
  if (a.cutSlots && stageIndex < cfg.stages.length - 1) parts.push(`expected around P${a.expectedRank} of ${a.cutSlots} through`);
  return parts.join(' · ') + '.';
}

function StageHeader({ session, cfg, stageIdx, cond, round, label, remaining, clock, minute, grip, onEnd, endLabel = 'End of stage', paused = false }: any) {
  const stage = cfg.stages[stageIdx];
  return (
    <div className="ses-sessionbar">
      <div className="ses-sessionbar-id">
        <span className="ses-tag is-quali">{stage.id}</span>
        <div><strong>{session.label}</strong><em>{round.name} · {label}</em></div>
      </div>
      <ol className="ses-stages" aria-label="Stages">
        {cfg.stages.map((st: any, i: number) => <li key={st.id} className={i < stageIdx ? 'is-done' : i === stageIdx ? 'is-on' : ''}>{st.id}</li>)}
      </ol>
      {clock ? (
        <div className="ses-clock">
          <span className="ses-clock-time">{fmtClockMin(stage.minutes - minute)}</span>
          <span className="ses-clock-label">{clock.done ? 'Chequered flag' : 'remaining'}</span>
          <span className="ses-progress"><i style={{ width: `${(minute / stage.minutes) * 100}%` }} /></span>
        </div>
      ) : <div className="ses-clock"><span className="ses-clock-time">{stage.minutes}:00</span><span className="ses-clock-label">stage length</span></div>}
      <div className="ses-count"><Users size={14} strokeWidth={1.6} /><strong>{remaining}</strong><em>drivers</em></div>
      <Conditions cond={cond} grip={grip ?? null} />
      {clock && <PlaybackBar clock={clock} endLabel={endLabel} onEnd={onEnd} disabled={paused} />}
    </div>
  );
}

/* ─── Live stage + classification ──────────────────────────────────────── */

function StageLive({ s, ctx, session, cfg, stage, result, fieldSize, cond, onConfirm, onDecide, busy, isLast }: any) {
  const clock = usePlayback(stage.minutes + 2.2, { rate: QUALI_RATE }); // runs on past the flag to finish laps already started
  const minute = clock.minute;
  // A failed lap of ours stops the clock until the player decides
  const decision = pendingDecision(result, minute);
  useEffect(() => {
    if (decision) {
      if (clock.playing) clock.setPlaying(false);
      if (minute > decision.minute + 1e-6) clock.seek(decision.minute);
    }
  }, [decision?.name, decision?.runIndex, minute]);
  const skipToNext = () => {
    const next = nextDecisionMinute(result, minute);
    if (next != null) { clock.seek(next); clock.setPlaying(false); } else clock.toEnd();
  };
  const decide = (name: string, d: any) => { onDecide?.(name, d); if (!clock.done) clock.setPlaying(true); };
  const shown = Math.min(minute, stage.minutes);
  const tower = useMemo(() => stageStandings(result, minute, fieldSize), [result, Math.floor(minute * 8)]);
  const playerTeam = s.team?.name;
  const ours = tower.rows.filter((r: any) => r.isPlayer).map((r: any) => r.name);
  const [sel, setSel] = useState<string | null>(ours[0] || null);
  const stageOffsetProgress = (cfg.stages.slice(0, result.stageIndex).reduce((t: number, st: any) => t + st.minutes + 7, 0) + shown) / (cfg.stages.reduce((t: number, st: any) => t + st.minutes, 0) + 14);
  const grip = gripAt(cond.gripStart, stageOffsetProgress, 0.75);
  const done = clock.done;

  const markers: TrackMarker[] = clock.done ? [] : result.rows.map((r: any) => {
    const run = r.runs.find((x: any) => minute >= x.release && minute < x.inEnd);
    if (!run) return null;
    const state = minute < run.flyStart ? 'out' : minute < run.flyEnd ? 'flying' : 'in';
    const [a, b] = state === 'out' ? [run.release, run.flyStart] : state === 'flying' ? [run.flyStart, run.flyEnd] : [run.flyEnd, run.inEnd];
    return { id: r.name, code: carCode(r.name), t: (minute - a) / Math.max(1e-6, b - a), color: teamColor(r.teamName, playerTeam), isPlayer: r.isPlayer, state } as TrackMarker;
  }).filter(Boolean) as TrackMarker[];

  const sectorClass = (row: any, k: number, v: number | null) => {
    if (v == null) return '';
    if (tower.fastestSectors[k] != null && Math.abs(v - tower.fastestSectors[k]) < 1e-6) return 'is-purple';
    const pb = row.bestSectors?.[k];
    return pb != null && Math.abs(v - pb) < 1e-6 ? 'is-green' : 'is-yellow';
  };
  const cutIdx = tower.eliminations ? tower.rows.length - tower.eliminations : null;
  const nextId = cfg.stages[result.stageIndex + 1]?.id;

  return (
    <div className="ses-root ses-quali">
      <StageHeader session={session} cfg={cfg} stageIdx={result.stageIndex} cond={cond} round={ctx.round} label={done ? 'Classification' : 'Live timing'} remaining={result.rows.length} clock={clock} minute={shown} grip={grip}
        onEnd={skipToNext} endLabel={nextDecisionMinute(result, minute) != null ? 'Skip to next call' : 'End of stage'} paused={Boolean(decision)} />
      {decision && <RetryDecision d={decision} stage={stage} busy={busy} onDecide={decide} />}
      {ours.length > 0 && <RunManager result={result} ours={ours} tower={tower} minute={minute} stage={stage} done={done} busy={busy || Boolean(decision)} onDecide={decide} />}
      <div className="ses-grid2">
        <Panel title={done ? `${stage.id} classification` : 'Timing'} code="01" className="ses-tower-panel"
          aside={tower.eliminations ? <span className="ses-muted">Bottom {tower.eliminations} {done ? 'eliminated' : 'in the drop zone'}</span> : <span className="ses-muted">Pole shoot-out</span>}>
          <table className="ses-tower is-quali">
            <thead><tr><th>Pos</th><th>Driver</th><th className="num">Best</th><th className="num">Gap</th><th className="num">S1</th><th className="num">S2</th><th className="num">S3</th><th className="num">Last</th><th>Tyre</th><th>Status</th></tr></thead>
            <tbody>
              {tower.rows.map((r: any, i: number) => {
                const secs = r.liveSectors && r.liveSectors.some((x: any) => x != null) ? r.liveSectors : r.lastSectors;
                const elim = done && r.danger;
                return (
                  <React.Fragment key={r.name}>
                    {cutIdx === i && <tr className="ses-cutline" aria-hidden="true"><td colSpan={10}><span>{done ? 'Eliminated' : 'Drop zone'}</span></td></tr>}
                    <motion.tr layout="position" transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }} className={`${r.isPlayer ? 'is-player' : ''} ${r.danger ? 'is-danger' : ''} ${elim ? 'is-elim' : ''} ${sel === r.name ? 'is-sel' : ''}`} onClick={() => setSel(r.name)}>
                      <td className="ses-pos">{r.pos}</td>
                      <td><span className="ses-drv"><TeamStripe color={teamColor(r.teamName, playerTeam)} /><strong>{carCode(r.name)}</strong></span></td>
                      <td className="num"><strong className={r.pos === 1 && r.best != null ? 'is-purple' : ''}>{fmtLap(r.best)}</strong></td>
                      <td className="num">{r.pos === 1 ? '' : fmtGap(r.gap)}</td>
                      {[0, 1, 2].map((k) => <td key={k} className={`num ses-sec ${sectorClass(r, k, secs?.[k] ?? null)}`}>{fmtSec(secs?.[k] ?? null)}</td>)}
                      <td className={`num ${!r.lastValid ? 'is-deleted' : ''}`} title={r.lastFailure ? (RUN_FAILURES as any)[r.lastFailure]?.label : undefined}>{r.lastAborted ? <em className="ses-muted">{r.lastFailure === 'flag' ? 'No lap' : 'Aborted'}</em> : fmtLap(r.last)}</td>
                      <td>{r.compound ? <TyreBadge compound={r.compound} /> : '–'}</td>
                      <td><em className={`ses-status is-${r.status.split(' ')[0].toLowerCase()}`}>{done ? (elim ? 'Eliminated' : tower.eliminations ? 'Through' : `P${r.pos}`) : r.status}</em></td>
                    </motion.tr>
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
          <p className="ses-legendline"><i className="is-purple" />Fastest overall <i className="is-green" />Personal best <i className="is-yellow" />Slower <i className="is-deleted" />Deleted lap</p>
        </Panel>

        <div className="ses-col">
          <Panel title="Circuit" code="02" aside={<span className="ses-legend"><i className="is-flying" />Flying <i className="is-out" />Out / in lap</span>}>
            <SessionTrack round={ctx.round} markers={markers} selected={sel} onSelect={setSel} height={260} />
          </Panel>
          <Panel title="Our drivers" code="03">
            {ours.length === 0 && <p className="ses-empty">Neither car is running in this stage.</p>}
            {ours.map((n: string) => {
              const r = tower.rows.find((x: any) => x.name === n);
              const full = result.rows.find((x: any) => x.name === n);
              const cut = cutIdx != null ? tower.rows[cutIdx - 1] : null;
              const margin = r?.best != null && cut?.best != null && cut.name !== n ? r.best - cut.best : null;
              return (
                <div key={n} className="ses-ourcar">
                  <div className="ses-ourcar-head"><strong>{n}</strong><span className={`ses-pill ${r?.danger ? 'is-bad' : 'is-good'}`}>{r?.danger ? <AlertTriangle size={12} strokeWidth={1.75} /> : <CircleCheck size={12} strokeWidth={1.75} />}P{r?.pos}</span></div>
                  <dl className="ses-kv">
                    <div><dt>Best</dt><dd>{fmtLap(r?.best)}</dd></div>
                    <div><dt>Status</dt><dd>{done ? '—' : r?.status}</dd></div>
                    <div><dt>Flying laps done</dt><dd>{r?.laps ?? 0}</dd></div>
                    <div><dt>{tower.eliminations ? 'Vs cut-off' : 'Vs pole'}</dt><dd className={margin != null ? (margin < 0 ? 'is-up' : 'is-down') : ''}>{margin != null ? `${margin >= 0 ? '+' : ''}${margin.toFixed(3)}` : r?.pos === 1 ? 'Fastest' : '–'}</dd></div>
                    <div><dt>Plan</dt><dd>{full?.plan ? `${full.plan.runs} run${full.plan.runs > 1 ? 's' : ''} · ${full.plan.release}` : '–'}{full?.plan?.requested > full?.plan?.runs ? <em> ({full.plan.requested} asked, {full.plan.runs} fit)</em> : null}</dd></div>
                    <div><dt>Traffic</dt><dd>{full?.runs.filter((x: any) => x.flyEnd <= minute && x.traffic > 0).map((x: any) => `+${x.traffic.toFixed(2)}s`).join(', ') || 'Clear'}</dd></div>
                  </dl>
                </div>
              );
            })}
          </Panel>
        </div>
      </div>

      {done && (
        <div className="ses-endcta">
          <p>
            {tower.eliminations
              ? <>Through to {nextId}: {result.advancing.length} cars. Eliminated: {result.eliminated.map((n: string) => carCode(n)).join(', ')}.</>
              : <>{carCode(tower.rows[0]?.name)} takes {session.id === 'SQ' ? 'sprint pole' : 'pole position'} with {fmtLap(tower.rows[0]?.best)}.</>}
          </p>
          <button type="button" className="ses-btn is-primary" disabled={busy} onClick={onConfirm}>
            {isLast ? <><Flag size={15} strokeWidth={1.75} />Confirm grid</> : <><Clock size={15} strokeWidth={1.75} />Continue to {nextId}</>}<ChevronRight size={15} strokeWidth={1.75} />
          </button>
        </div>
      )}
    </div>
  );
}

/* ─── Failed lap: send out again or stay in ────────────────────────────── */

function RetryDecision({ d, stage, busy, onDecide }: any) {
  const f = (RUN_FAILURES as any)[d.failure] || { label: 'Lap failed', detail: 'The attempt did not produce a usable lap.' };
  const left = stage.minutes - d.minute;
  const answer = (choice: string) => onDecide(d.name, { runIndex: d.runIndex, choice });
  return (
    <motion.section className="ses-decision" role="alertdialog" aria-labelledby="ses-decision-title" aria-describedby="ses-decision-body"
      initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}>
      <div className="ses-decision-head">
        <AlertTriangle size={18} strokeWidth={1.75} />
        <div>
          <h3 id="ses-decision-title">{d.name}: {f.label}</h3>
          <p id="ses-decision-body">{f.detail} {fmtClockMin(left)} left in {stage.id}.</p>
        </div>
      </div>
      <ul className="ses-decision-facts">
        {d.possible ? (
          <>
            <li><span>Back out</span><strong>with {fmtClockMin(Math.max(0, stage.minutes - d.release))} left</strong></li>
            <li><span>Flying lap starts</span><strong>{fmtClockMin(Math.max(0, stage.minutes - d.flyStart))} before the flag</strong></li>
            <li><span>Tyres</span><strong><TyreBadge compound={d.compound} /> {d.newSet ? 'New set' : 'Used set (slower)'}</strong></li>
            {d.margin < 1 && <li className="is-warn"><span>Risk</span><strong>Tight: a slow out lap could miss the flag</strong></li>}
          </>
        ) : <li className="is-warn"><span>Another run</span><strong>{d.reason || 'Not possible'}</strong></li>}
        {d.plannedLeft > 0 && <li><span>Still planned</span><strong>{d.plannedLeft} run{d.plannedLeft > 1 ? 's' : ''}{d.possible ? ' (may be pushed back or dropped if you go now)' : ''}</strong></li>}
      </ul>
      <div className="ses-decision-actions">
        <button type="button" className="ses-btn is-primary" disabled={busy || !d.possible} onClick={() => answer('retry')}><RotateCcw size={15} strokeWidth={1.75} />Send Out Again</button>
        {d.plannedLeft > 0 && <button type="button" className="ses-btn" disabled={busy} onClick={() => answer('plan')}><ListChecks size={15} strokeWidth={1.75} />Keep Plan</button>}
        <button type="button" className="ses-btn" disabled={busy} onClick={() => answer('stay')}><Warehouse size={15} strokeWidth={1.75} />Stay In Garage</button>
      </div>
    </motion.section>
  );
}

/* ─── Run management: our cars at a glance ─────────────────────────────── */

function RunManager({ result, ours, tower, minute, stage, done, busy, onDecide }: any) {
  const left = Math.max(0, stage.minutes - minute);
  return (
    <Panel title="Run management" code="RM" aside={<span className="ses-muted">{done ? 'Stage over' : `${fmtClockMin(left)} left in ${stage.id}`}</span>}>
      <div className="ses-tablewrap">
        <table className="ses-runs-table">
          <thead><tr><th>Driver</th><th className="num">Runs</th><th className="num">Planned</th><th className="num">Best</th><th>Tyre</th><th>Status</th><th>Another run</th><th aria-label="Actions" /></tr></thead>
          <tbody>
            {ours.map((n: string) => {
              const o = runOutlook(result, n, minute);
              const r = tower.rows.find((x: any) => x.name === n);
              if (!o) return null;
              const sets = o.sets;
              const inGarage = !o.live;
              const canAsk = !done && inGarage && o.planned === 0 && !o.stopped && o.possible && minute < stage.minutes;
              return (
                <tr key={n} className={r?.danger ? 'is-danger' : ''}>
                  <td><strong>{carCode(n)}</strong> <span className="ses-muted">P{r?.pos}</span></td>
                  <td className="num">{o.completed}</td>
                  <td className="num">{done ? '–' : o.planned}</td>
                  <td className="num">{fmtLap(r?.best)}</td>
                  <td>
                    {o.compound ? <span className="ses-tyrecell"><TyreBadge compound={o.compound} />{o.newSet == null ? '' : o.newSet ? 'New' : 'Used'}</span> : '–'}
                    {sets && <em className="ses-muted"> · {(result.isWet ? ['Intermediate'] : stage.compounds).map((c: string) => `${c[0]}${sets[c] ?? 0}`).join(' ')} new left</em>}
                  </td>
                  <td>{done ? '—' : o.stopped ? 'In garage (done)' : r?.status}</td>
                  <td className={o.possible && !done ? 'is-up' : 'ses-muted'}>
                    {done ? '—' : o.possible ? `Yes · can leave with ${fmtClockMin(Math.max(0, stage.minutes - (o.leaveAt ?? minute)))} left` : `No · ${o.reason}`}
                  </td>
                  <td>{canAsk && (
                    <button type="button" className="ses-btn is-small" disabled={busy} onClick={() => onDecide(n, { extra: +minute.toFixed(3) })}><Plus size={13} strokeWidth={1.75} />Send out</button>
                  )}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="ses-note">A failed lap stops the clock so you can send the car out again or keep it in. Up to two extra runs per stage, only while there's time to start a flying lap before the flag and a set to run.</p>
    </Panel>
  );
}
