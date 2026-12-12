import React, { useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { Activity, Flag, Play, SkipForward, Wrench, Timer, Gauge, Layers, Radio, ChevronRight, Lock } from 'lucide-react';
import { PRACTICE_PROGRAMMES, practiceStandings, compactPractice } from '../../game/weekend/practiceSession.js';
import { engineeringFeedback } from '../../game/weekend/practiceFeedback.js';
import { sessionConditions, gripAt } from '../../game/weekend/conditions.js';
import { REGULATIONS, practiceXpFor } from '../../game/weekend/regulations.js';
import { getRunsRemaining } from '../../game/setup/setupLab.js';
import { SECTOR_LABEL } from '../../game/weekend/sectorModel.js';
import {
  usePlayback, PlaybackBar, Conditions, SessionTrack, LineChart, Panel, TeamStripe, Meter, Balance, TyreBadge,
  carCode, teamColor, fmtLap, fmtGap, fmtSec, fmtClockMin, type TrackMarker,
} from './kit.tsx';
import { RookieFp1Panel } from '../availability/RookieFp1Panel.tsx';

/*
 * Free practice. Before the session the player picks a programme for each
 * driver; the session is then simulated lap by lap (game/weekend/practiceSession.js)
 * and replayed here on a session clock. Everything on screen — timing, car
 * positions, long-run pace, the engineering debrief — comes from those laps.
 */

const PRACTICE_RATE = 1.5; // simulated minutes per second at 1×

export function PracticeCenter({ s, ctx, session, weather, onStart, onSkip, onComplete, busy, blocked = null, onLineupChanged }: any) {
  const { wp, round, teams } = ctx;
  const rec = wp.sessions?.[session.id];
  const live = rec?.status === 'in_progress' ? rec.live : null;
  // Re-keyed when the lineup changes (an FP1 rookie in or out) so each car gets a programme
  const lineupKey = (teams[0]?.drivers || []).map((d: any) => d.name).join('|');
  if (!live) return <PracticePlan key={lineupKey} s={s} ctx={ctx} session={session} weather={weather} onStart={onStart} onSkip={onSkip} busy={busy} blocked={blocked} onLineupChanged={onLineupChanged} />;
  return <PracticeLive key={session.id} s={s} round={round} teams={teams} session={session} live={live} weather={weather} wp={wp} onComplete={onComplete} busy={busy} />;
}

/* ─── Before the session: programmes ───────────────────────────────────── */

function PracticePlan({ s, ctx, session, weather, onStart, onSkip, busy, blocked, onLineupChanged }: any) {
  const drivers = ctx.teams[0].drivers;
  const isWet = Boolean(ctx.wp.isWet);
  const cond = sessionConditions(weather, session.id, isWet);
  const defaultProg = session.id === 'FP1' && ctx.wp.format !== 'sprint' ? 'setup' : session.id === 'FP2' ? 'long' : 'quali';
  const [progs, setProgs] = useState<Record<string, string>>(() => Object.fromEntries(drivers.map((d: any, i: number) => [d.name, ctx.wp.format === 'sprint' ? (i === 0 ? 'quali' : 'long') : defaultProg])));
  const runsLeft = getRunsRemaining(s);
  const xp = practiceXpFor(ctx.wp.format, session.id);
  const prev = ['FP1', 'FP2', 'FP3'].filter((id) => id !== session.id && ctx.wp.sessions?.[id]?.result).map((id) => ({ id, r: ctx.wp.sessions[id].result }));
  return (
    <div className="ses-root ses-practice">
      <div className="ses-hero">
        <div>
          <p className="ses-kicker"><span className="ses-tag">{session.short}</span>{session.day} · {REGULATIONS.practice.minutes} minutes{ctx.wp.format === 'sprint' ? ' · only practice of the sprint weekend' : ''}</p>
          <h2 className="ses-title">{session.label}</h2>
          <p className="ses-sub">Choose what each car works on. Programmes decide the tyres, fuel and run plan, and what the engineers learn. +{xp} car XP for completing the session.</p>
        </div>
        <Conditions cond={cond} grip={cond.gripStart} />
      </div>

      {session.id === 'FP1' && (
        <RookieFp1Panel appState={s} round={ctx.round} baseDrivers={(ctx.baseTeams || ctx.teams)[0].drivers} onChanged={onLineupChanged} />
      )}

      <div className="ses-plan">
        {drivers.map((d: any) => (
          <Panel key={d.name} title={d.name} code={carCode(d.name)} aside={<span className="ses-muted">Feedback {d.feedback ?? 75}</span>}>
            <div className="ses-prog" role="radiogroup" aria-label={`${d.name} programme`}>
              {Object.values(PRACTICE_PROGRAMMES).map((p: any) => {
                const on = progs[d.name] === p.id;
                const Icon = p.id === 'quali' ? Timer : p.id === 'long' ? Activity : p.id === 'tyre' ? Layers : Wrench;
                const disabled = p.id === 'setup' && runsLeft <= 0;
                return (
                  <button key={p.id} type="button" role="radio" aria-checked={on} disabled={disabled} className={`ses-prog-opt ${on ? 'is-on' : ''}`} onClick={() => setProgs((x) => ({ ...x, [d.name]: p.id }))}>
                    <Icon size={16} strokeWidth={1.6} />
                    <span><strong>{p.label}</strong><em>{disabled ? 'No setup running left this weekend' : p.brief}</em></span>
                  </button>
                );
              })}
            </div>
          </Panel>
        ))}
        <Panel title="Session brief" code="i">
          <ul className="ses-brief">
            <li><span>Track grip</span><strong>{Math.round(cond.gripStart * 100)}% → {Math.round(cond.gripEnd * 100)}%</strong></li>
            <li><span>Setup running left</span><strong>{runsLeft} run{runsLeft === 1 ? '' : 's'}</strong></li>
            <li><span>Conditions</span><strong>{cond.label}</strong></li>
            {prev.map(({ id, r }) => {
              const best = r.classification?.find((x: any) => x.isPlayer);
              return <li key={id}><span>{id} best (ours)</span><strong>{best ? `${fmtLap(best.best)} · P${best.pos}` : '–'}</strong></li>;
            })}
          </ul>
          <p className="ses-note">Setup and long-run programmes give the setup lab test runs at the end of the session. The setup can still change until {ctx.wp.format === 'sprint' ? 'Sprint Qualifying' : 'Qualifying'}.</p>
          <div className="ses-actions">
            <button type="button" className="ses-btn is-primary" disabled={busy || Boolean(blocked)} onClick={() => onStart(progs)}><Play size={15} strokeWidth={1.75} />Start {session.short}</button>
            <button type="button" className="ses-btn" disabled={busy || Boolean(blocked)} onClick={onSkip} title="Skip this session (no XP, no setup running)"><SkipForward size={15} strokeWidth={1.75} />Skip session</button>
          </div>
          {blocked === 'rookie' && <p className="ses-note" role="alert">A rookie outing can't be put off any longer: put a rookie in the highlighted car to start FP1.</p>}
          {blocked === 'absence' && <p className="ses-note" role="alert">Nominate a replacement for your absent driver first.</p>}
        </Panel>
      </div>
    </div>
  );
}

/* ─── Live session ─────────────────────────────────────────────────────── */

function PracticeLive({ s, round, teams, session, live, weather, wp, onComplete, busy }: any) {
  const clock = usePlayback(live.minutes, { rate: PRACTICE_RATE });
  const minute = clock.minute;
  // At the flag, laps already started still count (same as the saved classification)
  const rows = useMemo(() => practiceStandings(live, clock.done ? Infinity : minute), [live, Math.floor(minute * 4), clock.done]);
  const playerTeam = s.team?.name;
  const ours = live.drivers.filter((d: any) => d.isPlayer);
  const [sel, setSel] = useState<string>(ours[0]?.name || rows[0]?.name);
  const cond = sessionConditions(weather, session.id, live.isWet);
  const grip = gripAt(live.gripStart, minute / live.minutes);
  const fastest = [0, 1, 2].map((k) => Math.min(...rows.map((r: any) => r.bestSectors[k] ?? Infinity)));

  const markers: TrackMarker[] = clock.done ? [] : live.drivers.map((d: any) => {
    const l = d.laps.find((x: any) => x.start <= minute && x.end > minute);
    if (!l) return null;
    const t = (minute - l.start) / Math.max(1e-6, l.end - l.start);
    return { id: d.name, code: carCode(d.name), t, color: teamColor(d.teamName, playerTeam), isPlayer: d.isPlayer, state: l.kind === 'out' ? 'out' : l.kind === 'in' ? 'in' : 'flying' } as TrackMarker;
  }).filter(Boolean) as TrackMarker[];

  const selD = live.drivers.find((d: any) => d.name === sel) || ours[0];
  const debrief = useMemo(() => {
    if (!clock.done) return null;
    const compact = compactPractice(live);
    return ours.map((d: any) => engineeringFeedback(s, round, teams[0].drivers.find((x: any) => x.name === d.name), compact, session.id)).filter(Boolean);
  }, [clock.done]);

  return (
    <div className="ses-root ses-practice">
      <div className="ses-sessionbar">
        <div className="ses-sessionbar-id">
          <span className="ses-tag">{session.short}</span>
          <div><strong>{round.name}</strong><em>{round.circuit} · {session.day}</em></div>
        </div>
        <div className="ses-clock" aria-live="off">
          <span className="ses-clock-time">{fmtClockMin(live.minutes - minute)}</span>
          <span className="ses-clock-label">{clock.done ? 'Chequered flag' : 'remaining'}</span>
          <span className="ses-progress"><i style={{ width: `${(minute / live.minutes) * 100}%` }} /></span>
        </div>
        <Conditions cond={cond} grip={grip} />
        <PlaybackBar clock={clock} />
      </div>

      <div className="ses-grid3">
        <Panel title="Timing" code="01" className="ses-tower-panel" aside={<span className="ses-muted">{rows.filter((r: any) => r.status !== 'Garage').length} on track</span>}>
          <table className="ses-tower">
            <thead><tr><th>Pos</th><th>Driver</th><th className="num">Best</th><th className="num">Gap</th><th className="num">Last</th><th>Tyre</th><th className="num">Laps</th></tr></thead>
            <tbody>
              {rows.map((r: any) => (
                <motion.tr layout="position" transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }} key={r.name} className={`${r.isPlayer ? 'is-player' : ''} ${sel === r.name ? 'is-sel' : ''}`} onClick={() => setSel(r.name)}>
                  <td className="ses-pos">{r.pos}</td>
                  <td><span className="ses-drv"><TeamStripe color={teamColor(r.teamName, playerTeam)} /><strong>{carCode(r.name)}</strong><em className={`ses-status is-${r.status.split(' ')[0].toLowerCase()}`}>{r.status}</em></span></td>
                  <td className="num"><strong className={r.best != null && r.pos === 1 ? 'is-purple' : ''}>{fmtLap(r.best)}</strong></td>
                  <td className="num">{r.pos === 1 ? '' : fmtGap(r.gap)}</td>
                  <td className={`num ${!r.lastValid ? 'is-deleted' : ''}`}>{fmtLap(r.last)}</td>
                  <td>{r.compound ? <TyreBadge compound={r.compound} /> : '–'}</td>
                  <td className="num">{r.laps}</td>
                </motion.tr>
              ))}
            </tbody>
          </table>
        </Panel>

        <div className="ses-col">
          <Panel title="Circuit" code="02" aside={<span className="ses-legend"><i className="is-flying" />Timed <i className="is-out" />Out / in lap</span>}>
            <SessionTrack round={round} markers={markers} selected={sel} onSelect={setSel} height={290} />
          </Panel>
          <Panel title="Track evolution" code="03" aside={<span className="ses-muted">{Math.round(live.gripStart * 100)}% → {Math.round(live.gripEnd * 100)}% grip</span>}>
            <LineChart height={110} xLabel="Minute" yFormat={(v) => `${Math.round(v * 100)}%`}
              xDomain={[0, live.minutes]}
              series={[
                { id: 'grip', label: 'Grip', color: 'var(--hub-t2)', emphasis: false, points: Array.from({ length: 13 }, (_, i) => [i * 5, gripAt(live.gripStart, (i * 5) / live.minutes)] as [number, number]) },
                { id: 'now', label: 'Now', color: 'var(--hub-red-ink)', emphasis: true, points: Array.from({ length: Math.floor(minute / 5) + 1 }, (_, i) => [i * 5, gripAt(live.gripStart, (i * 5) / live.minutes)] as [number, number]).concat([[minute, grip]]) },
              ]} />
          </Panel>
        </div>

        <div className="ses-col">
          <DriverPerformance live={live} rows={rows} minute={minute} sel={selD} ours={ours} fastest={fastest} playerTeam={playerTeam} />
        </div>
      </div>

      {clock.done ? (
        <div className="ses-endrow">
          <div className="ses-debriefs">
            {(debrief || []).map((fb: any) => <Debrief key={fb.driver} fb={fb} sectorTypes={live.sectorTypes} />)}
          </div>
          <div className="ses-endcta">
            <p>Session over. Completing it banks +{practiceXpFor(wp.format, session.id)} car XP and runs the setup tests from your programmes.</p>
            <button type="button" className="ses-btn is-primary" disabled={busy} onClick={onComplete}><Flag size={15} strokeWidth={1.75} />Complete {session.short}<ChevronRight size={15} strokeWidth={1.75} /></button>
          </div>
        </div>
      ) : (
        <p className="ses-note ses-center">The engineering debrief opens at the chequered flag.</p>
      )}
    </div>
  );
}

function DriverPerformance({ live, rows, minute, sel, ours, fastest, playerTeam }: any) {
  if (!sel) return null;
  const myRow = rows.find((r: any) => r.name === sel.name);
  const laps = sel.laps.filter((l: any) => l.timed && l.end <= minute);
  const mate = ours.find((d: any) => d.name !== sel.name) || null;
  const mateRow = mate ? rows.find((r: any) => r.name === mate.name) : null;
  const series = ours.map((d: any) => ({
    id: d.name, label: carCode(d.name), color: d.name === sel.name ? 'var(--hub-red-ink)' : 'var(--hub-t2)', emphasis: d.name === sel.name,
    points: d.laps.filter((l: any) => l.timed && l.valid && l.end <= minute && l.kind !== 'cool').map((l: any, i: number) => [i + 1, l.time] as [number, number]),
  }));
  if (!sel.isPlayer) series.push({ id: sel.name, label: carCode(sel.name), color: teamColor(sel.teamName, playerTeam), emphasis: true, points: laps.filter((l: any) => l.valid && l.kind !== 'cool').map((l: any, i: number) => [i + 1, l.time] as [number, number]) });
  const longLaps = laps.filter((l: any) => l.kind === 'long');
  const lr = longLaps.length >= 4 && minute >= live.minutes ? sel.longRun : null;
  const consistency = (() => {
    const xs = laps.filter((l: any) => l.kind === 'long' && !l.mistake).map((l: any) => l.time);
    if (xs.length < 3) return null;
    const m = xs.reduce((a: number, b: number) => a + b, 0) / xs.length;
    return Math.sqrt(xs.reduce((a: number, b: number) => a + (b - m) ** 2, 0) / (xs.length - 1));
  })();
  return (
    <>
      <Panel title={sel.name} code="04" aside={<span className="ses-muted">{PRACTICE_PROGRAMMES[sel.programme as keyof typeof PRACTICE_PROGRAMMES]?.label || (sel.programme === 'mixed' ? 'Quali runs + long run' : sel.programme)}</span>}>
        <LineChart height={140} yLabel="Lap time" xLabel="Lap" yFormat={(v) => fmtLap(v)} series={series} />
        <div className="ses-sectors">
          {[0, 1, 2].map((k) => {
            const v = myRow?.bestSectors?.[k];
            const isFast = v != null && Math.abs(v - fastest[k]) < 1e-6;
            return (
              <div key={k} className="ses-sector">
                <span>S{k + 1}{live.sectorTypes ? ` · ${SECTOR_LABEL[live.sectorTypes[k] as keyof typeof SECTOR_LABEL]}` : ''}</span>
                <strong className={isFast ? 'is-purple' : ''}>{fmtSec(v)}</strong>
                <em>{v != null && Number.isFinite(fastest[k]) ? (isFast ? 'Session best' : `+${(v - fastest[k]).toFixed(3)}`) : '–'}</em>
              </div>
            );
          })}
        </div>
      </Panel>
      <Panel title="Long run and tyres" code="05">
        <dl className="ses-kv">
          <div><dt>Long-run pace</dt><dd>{lr ? fmtLap(lr.avg) : longLaps.length ? `${longLaps.length} laps so far` : '–'}</dd></div>
          <div><dt>Degradation</dt><dd>{lr?.deg != null ? `${lr.deg >= 0 ? '+' : ''}${lr.deg.toFixed(3)} s/lap` : '–'}</dd></div>
          <div><dt>Consistency (σ)</dt><dd>{consistency != null ? `${consistency.toFixed(3)} s` : '–'}</dd></div>
          <div><dt>Compound bests</dt><dd className="ses-compbest">{Object.entries(laps.filter((l: any) => l.valid).reduce((m: any, l: any) => ({ ...m, [l.compound]: Math.min(m[l.compound] ?? Infinity, l.time) }), {})).map(([c, t]: any) => <span key={c}><TyreBadge compound={c} />{fmtLap(t)}</span>)}</dd></div>
        </dl>
        {mate && sel.isPlayer && (
          <div className="ses-mate">
            <span className="ses-muted">vs {mate.name}</span>
            <div><span>Best lap</span><strong className={myRow?.best != null && mateRow?.best != null ? (myRow.best <= mateRow.best ? 'is-up' : 'is-down') : ''}>{myRow?.best != null && mateRow?.best != null ? `${myRow.best - mateRow.best >= 0 ? '+' : ''}${(myRow.best - mateRow.best).toFixed(3)}` : '–'}</strong></div>
            <div><span>Laps</span><strong>{myRow?.laps ?? 0} / {mateRow?.laps ?? 0}</strong></div>
          </div>
        )}
      </Panel>
    </>
  );
}

function Debrief({ fb, sectorTypes }: any) {
  return (
    <Panel title={`Debrief · ${fb.driver}`} code={<Radio size={12} strokeWidth={1.75} />} aside={<span className="ses-muted">Setup score {fb.setupScore}/100{fb.locked ? ' · parc fermé' : ''}</span>} className="ses-debrief">
      <div className="ses-debrief-grid">
        <div>
          <p className="ses-label">Balance <strong>{fb.balanceLabel}</strong></p>
          <Balance value={fb.balance} left="Understeer" right="Oversteer" />
          <p className="ses-label">Aerodynamic balance <strong>{fb.aeroLabel}</strong></p>
          <Balance value={fb.aero} left="Low downforce" right="High drag" />
          <p className="ses-label">Mechanical grip <strong>{fb.mechanicalLabel}</strong></p>
          <Meter value={fb.mechanical} tone={fb.mechanical < 55 ? 'is-warn' : ''} label="Mechanical grip" />
        </div>
        <div>
          <dl className="ses-kv">
            <div><dt>Tyre behaviour</dt><dd>{fb.tyres ? `${fb.tyres.verdict} (${fb.tyres.deg >= 0 ? '+' : ''}${fb.tyres.deg.toFixed(3)} s/lap)` : 'No long run'}</dd></div>
            <div><dt>Strongest sector</dt><dd>{fb.sectors ? `S${fb.sectors.strongest + 1}${sectorTypes ? ` (${SECTOR_LABEL[sectorTypes[fb.sectors.strongest] as keyof typeof SECTOR_LABEL]})` : ''}` : '–'}</dd></div>
            <div><dt>Weakest sector</dt><dd>{fb.sectors ? `S${fb.sectors.weakest + 1}${sectorTypes ? ` (${SECTOR_LABEL[sectorTypes[fb.sectors.weakest] as keyof typeof SECTOR_LABEL]})` : ''} +${fb.sectors.gaps[fb.sectors.weakest].toFixed(3)}` : '–'}</dd></div>
          </dl>
          <ul className="ses-radio">
            {fb.radio.map((m: any, i: number) => <li key={i}>“{m.text}”</li>)}
          </ul>
          {fb.suggestions.length > 0 && (
            <>
              <p className="ses-label">Suggested changes {fb.locked && <Lock size={11} strokeWidth={1.75} />}</p>
              <ul className="ses-suggest">{fb.suggestions.map((x: any) => <li key={x.key}><Gauge size={12} strokeWidth={1.6} />{x.text}</li>)}</ul>
            </>
          )}
        </div>
      </div>
    </Panel>
  );
}

