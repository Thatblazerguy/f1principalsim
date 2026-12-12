import React, { useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import { CalendarDays, ChevronRight, FastForward, Flag, Square, Trophy, Zap } from 'lucide-react';
import { state } from "../state.js";
import { ensureSeasonTimeline, getRoundRaceDay, formatSeasonDate, getSeasonDate } from "../utils/seasonTimeline.js";
import { getTrackPath } from "../data/realTrackLayouts.js";
import { skipToRound, weekendOpen } from "../game/weekend/autoWeekend.js";
import { syncGame } from "../lib/supabaseApi.js";
import { useDialogFocus } from "../components/useDialogFocus.ts";
import { mountLayout, pageTitle, pageSubtitle } from '../components/HubLayout.tsx';
import '../components/calendar/calendar.css';

const EASE = [0.22, 1, 0.36, 1] as const;
const gp = (name: string) => String(name || '').replace(/\s*Grand Prix/i, ' GP').trim();
const place = (name: string) => String(name || '').replace(/\s*Grand Prix/i, '').trim();

type RoundView = {
  r: any; raceDay: number; date: string; month: string;
  status: 'done' | 'current' | 'future';
  open: boolean; daysAway: number;
  winner: { name: string; team: string } | null;
  mine: { name: string; pos: number; retired: boolean; points: number }[];
  points: number;
};

function buildRounds(s: any): RoundView[] {
  const year = s.season.year || 1;
  const cal = s.season.calendar || [];
  const total = Math.min(s.season.totalRounds || 24, cal.length || 24);
  return cal.slice(0, total).map((r: any) => {
    const raceDay = getRoundRaceDay(r.round);
    const recs = (s.raceHistory || []).filter((h: any) => h.round === r.round && (h.season ?? 1) === year);
    const rec = recs.find((h: any) => h.type !== 'sprint');
    const sprintPts = (recs.find((h: any) => h.type === 'sprint')?.driverResults || []).filter((d: any) => d.team === s.team?.name).reduce((a: number, d: any) => a + (d.points || 0), 0);
    const status: RoundView['status'] = r.round < s.season.round ? 'done' : r.round === s.season.round ? 'current' : 'future';
    const mine = (rec?.driverResults || []).filter((d: any) => d.team === s.team?.name).map((d: any) => ({ name: d.name, pos: d.finishPos, retired: d.retired, points: d.points || 0 }));
    const w = rec?.driverResults?.find((d: any) => d.finishPos === 1);
    return {
      r, raceDay, date: formatSeasonDate(year, raceDay),
      month: getSeasonDate(year, raceDay).toLocaleDateString('en-US', { month: 'long', timeZone: 'UTC' }),
      status, open: status === 'current' && weekendOpen(s), daysAway: Math.max(0, raceDay - (s.season.currentDay || 1)),
      winner: w ? { name: w.name, team: w.team } : null,
      mine, points: mine.reduce((a: number, d: any) => a + d.points, 0) + sprintPts,
    };
  });
}

const surname = (n: string) => String(n || '').split(' ').slice(-1)[0];
const resultTone = (mine: RoundView['mine']) => {
  const best = Math.min(...mine.filter((d) => !d.retired).map((d) => d.pos), 99);
  return best === 1 ? 'win' : best <= 3 ? 'podium' : best <= 10 ? 'points' : mine.length ? 'none' : 'unknown';
};

function Track({ name, className }: { name: string; className?: string }) {
  return (
    <svg className={className} viewBox="-40 -40 580 580" aria-hidden preserveAspectRatio="xMidYMid meet">
      <path d={getTrackPath(name)} fill="none" stroke="currentColor" strokeWidth={14} strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

function ResultChips({ mine }: { mine: RoundView['mine'] }) {
  if (!mine.length) return null;
  return (
    <span className="cal-chips">
      {mine.map((d) => (
        <span key={d.name} className={`cal-chip ${d.retired ? 'is-dnf' : d.pos === 1 ? 'is-win' : d.pos <= 3 ? 'is-podium' : d.pos <= 10 ? 'is-points' : ''}`} title={d.name}>
          {surname(d.name).slice(0, 3).toUpperCase()} {d.retired ? 'DNF' : `P${d.pos}`}
        </span>
      ))}
    </span>
  );
}

// ─── Skip dialog: confirm, then live progress ─────────────────────────────

type RunState = { target: number; total: number; results: any[]; running: boolean; done: boolean; error: string | null; stopping: boolean };

function SkipDialog({ s, rounds, target, onClose, onGoWeekend, onGoOffseason }: {
  s: any; rounds: RoundView[]; target: number; onClose: () => void; onGoWeekend: () => void; onGoOffseason: () => void;
}) {
  const reduce = !!useReducedMotion();
  const panel = useRef<HTMLDivElement>(null);
  const stopRef = useRef(false);
  const total = rounds.length;
  const toEnd = target > total;
  const from = s.season.round;
  const count = Math.max(0, Math.min(target, total + 1) - from);
  const first = rounds.find((x) => x.r.round === from);
  const last = rounds.find((x) => x.r.round === Math.min(target, total + 1) - 1);
  const dest = rounds.find((x) => x.r.round === target);
  const midWeekend = Boolean(s.weekendProgress?.round === from && Object.values(s.weekendProgress?.sessions || {}).some((r: any) => r?.status));
  const [run, setRun] = useState<RunState | null>(null);
  useDialogFocus(true, panel, () => { if (!run?.running) onClose(); });

  const start = async () => {
    stopRef.current = false;
    setRun({ target, total: count, results: [], running: true, done: false, error: null, stopping: false });
    const out = await skipToRound(s, target, {
      onRound: (summary: any) => setRun((r) => r && { ...r, results: [...r.results, summary] }),
      shouldStop: () => stopRef.current,
    });
    await syncGame();
    setRun((r) => r && { ...r, running: false, done: true, error: out.ok ? null : out.error || 'Stopped.' });
  };

  const gained = run ? run.results.reduce((a, x) => a + x.points, 0) : 0;
  const wins = run ? run.results.filter((x) => x.mine.some((d: any) => d.pos === 1 && !d.retired)).length : 0;
  const podiums = run ? run.results.reduce((a, x) => a + x.mine.filter((d: any) => d.pos <= 3 && !d.retired).length, 0) : 0;
  const pct = run ? (run.results.length / Math.max(1, run.total)) * 100 : 0;
  const nextName = run?.running ? rounds.find((x) => x.r.round === s.season.round)?.r.name : null;
  const arrived = run?.done && !run.error;

  return createPortal(
    <div className="cal-modal" role="dialog" aria-modal="true" aria-labelledby="cal-modal-title">
      <motion.div className="cal-modal-scrim" initial={reduce ? false : { opacity: 0 }} animate={{ opacity: 1 }} onClick={() => { if (!run?.running) onClose(); }} />
      <motion.div ref={panel} className="cal-modal-panel" initial={reduce ? false : { opacity: 0, y: 18, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={{ duration: 0.4, ease: EASE }}>
        {dest && <Track name={dest.r.name} className="cal-modal-track" />}
        {!run && (
          <>
            <p className="cal-eyebrow">{toEnd ? 'Simulate the season' : `Skip to round ${target}`}</p>
            <h2 id="cal-modal-title" className="cal-modal-title">{toEnd ? 'Simulate the rest of the season' : `Skip to the ${dest?.r.name}`}</h2>
            <p className="cal-modal-lead">
              {count === 0
                ? <>No races to run first: the calendar moves on to race day.</>
                : <><b>{count} {count === 1 ? 'race' : 'races'}</b> will be simulated, from the {gp(first?.r.name)} (round {from}) to the {gp(last?.r.name)} (round {last?.r.round}).{!toEnd && <> You'll arrive at the start of the {gp(dest?.r.name)} weekend.</>}</>}
            </p>
            <ul className="cal-modal-list">
              <li><Zap size={14} />Every session runs on the full engine: practice, qualifying, sprints and the Grand Prix, with the days in between. Points, finances, development, contracts and awards all update as if you'd played them.</li>
              <li><Flag size={14} />Your team's calls are made automatically: standard practice programmes, default qualifying runs, the race sim's own strategy and the weekend's recommended objective.</li>
              <li><CalendarDays size={14} />If a driver can't race or a rookie FP1 outing is due, the first eligible driver is put in the car. Power-unit parts are changed before they wear into failure range, with grid penalties once the allocation runs out.</li>
              {midWeekend && <li className="is-warn"><ChevronRight size={14} />Your current weekend is already under way. It'll be finished from where you left it.</li>}
            </ul>
            <p className="cal-modal-fine">Simulated results are final and can't be replayed.</p>
            <div className="cal-modal-actions">
              <button type="button" className="cal-btn" onClick={onClose}>Cancel</button>
              <button type="button" className="cal-btn is-primary" onClick={start} autoFocus>
                <FastForward size={15} />{count === 0 ? 'Go to race day' : `Simulate ${count} ${count === 1 ? 'race' : 'races'}`}
              </button>
            </div>
          </>
        )}

        {run && (
          <>
            <p className="cal-eyebrow">{run.running ? (run.stopping ? 'Stopping after this race' : 'Simulating') : arrived ? 'Done' : 'Stopped'}</p>
            <h2 id="cal-modal-title" className="cal-modal-title">
              {run.running ? (nextName ? `Round ${s.season.round}: ${gp(nextName)}` : 'Travelling to the next round') : arrived ? (toEnd ? 'Season complete' : `Welcome to the ${gp(dest?.r.name)}`) : `Stopped at round ${s.season.round}`}
            </h2>
            <div className="cal-progress" role="progressbar" aria-valuemin={0} aria-valuemax={run.total} aria-valuenow={run.results.length}>
              <motion.span animate={{ width: `${pct}%` }} transition={{ duration: reduce ? 0 : 0.4, ease: EASE }} />
            </div>
            <div className="cal-run-stats">
              <span><b>{run.results.length}</b>/{run.total} races</span>
              <span><b>+{gained}</b> points</span>
              <span><b>{wins}</b> {wins === 1 ? 'win' : 'wins'}</span>
              <span><b>{podiums}</b> {podiums === 1 ? 'podium' : 'podiums'}</span>
            </div>
            <ol className="cal-run-list">
              <AnimatePresence initial={false}>
                {[...run.results].reverse().map((x) => (
                  <motion.li key={x.round} initial={reduce ? false : { opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} transition={{ duration: 0.3, ease: EASE }}>
                    <span className="cal-run-round">R{x.round}</span>
                    <span className="cal-run-name">{gp(x.name)}</span>
                    <span className="cal-run-winner"><Trophy size={12} />{surname(x.winner?.name || '–')}</span>
                    <ResultChips mine={x.mine} />
                    <span className={`cal-run-pts ${x.points ? '' : 'is-zero'}`}>+{x.points}</span>
                    {x.notes?.length > 0 && <span className="cal-run-note">{x.notes.join(' · ')}</span>}
                  </motion.li>
                ))}
              </AnimatePresence>
            </ol>
            {run.error && run.error !== 'Stopped.' && <p className="cal-modal-error">{run.error}</p>}
            <div className="cal-modal-actions">
              {run.running ? (
                <button type="button" className="cal-btn" disabled={run.stopping} onClick={() => { stopRef.current = true; setRun((r) => r && { ...r, stopping: true }); }}>
                  <Square size={13} />{run.stopping ? 'Stopping…' : 'Stop after this race'}
                </button>
              ) : (
                <>
                  <button type="button" className="cal-btn" onClick={onClose}>Back to calendar</button>
                  {s.season.round > total
                    ? <button type="button" className="cal-btn is-primary" onClick={onGoOffseason} autoFocus><Trophy size={15} />Season finale</button>
                    : <button type="button" className="cal-btn is-primary" onClick={onGoWeekend} autoFocus>Go to race weekend<ChevronRight size={15} /></button>}
                </>
              )}
            </div>
          </>
        )}
      </motion.div>
    </div>,
    document.body,
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────

function CalendarPage({ root }: { root: HTMLElement }) {
  const s = state as any;
  const reduce = !!useReducedMotion();
  const [skipTarget, setSkipTarget] = useState<number | null>(null);
  const rounds = useMemo(() => buildRounds(s), [s.season.round, s.season.currentDay, s.raceHistory?.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const total = rounds.length;
  const year = s.season.year || 1;
  const seasonOver = s.season.round > total;
  const current = rounds.find((x) => x.status === 'current') || null;
  const doneCount = rounds.filter((x) => x.status === 'done').length;
  const seasonPoints = s.standings?.teams?.[s.team?.name] ?? rounds.reduce((a, x) => a + x.points, 0);
  const sprints = rounds.filter((x) => x.r.sprint && s.season.rules?.sprints !== false).length;

  const months = useMemo(() => {
    const out: { month: string; items: RoundView[] }[] = [];
    rounds.forEach((x) => {
      const last = out[out.length - 1];
      if (last && last.month === x.month) last.items.push(x); else out.push({ month: x.month, items: [x] });
    });
    return out;
  }, [rounds]);

  const goWeekend = () => { import('./weekend.tsx').then((m) => m.renderWeekend(root)); };
  const goOffseason = () => { import('./offseason.tsx').then((m) => m.renderOffseason(root)); };
  const closeSkip = () => { setSkipTarget(null); renderCalendar(root); };
  const scrollTo = (round: number) => document.getElementById(`cal-round-${round}`)?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });

  return (
    <div className="cal-page">
      <header className="cal-head">
        <div>
          {pageTitle(`Season ${year} calendar`)}
          {pageSubtitle(seasonOver ? 'Every round is done. Head to the offseason for the season finale.' : 'Pick any race to skip ahead to it. Every race before it is simulated in full.')}
        </div>
        <div className="cal-head-actions">
          {seasonOver
            ? <button type="button" className="cal-btn is-primary" onClick={goOffseason}><Trophy size={15} />Season finale</button>
            : <button type="button" className="cal-btn" onClick={() => setSkipTarget(total + 1)}><FastForward size={15} />Simulate rest of season</button>}
        </div>
      </header>

      <div className="cal-stats">
        <div><span>Rounds run</span><b>{doneCount}<em>/{total}</em></b></div>
        <div><span>Your points</span><b>{seasonPoints}</b></div>
        <div><span>Sprint weekends</span><b>{sprints}</b></div>
        <div><span>Season day</span><b>{s.season.currentDay}</b></div>
      </div>

      {/* Season rail: one notch per round */}
      <nav className="cal-rail" aria-label="Season rounds">
        {rounds.map((x) => (
          <button key={x.r.round} type="button" onClick={() => scrollTo(x.r.round)}
            className={`cal-notch is-${x.status} tone-${x.status === 'done' ? resultTone(x.mine) : 'none'}`}
            aria-label={`Round ${x.r.round}, ${x.r.name}${x.status === 'done' ? ', completed' : x.status === 'current' ? ', next' : ''}`}>
            <span className="cal-notch-bar" />
            <span className="cal-notch-n">{x.r.round}</span>
          </button>
        ))}
      </nav>

      {/* Next race */}
      {current && (
        <motion.section className="cal-next" initial={reduce ? false : { opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, ease: EASE }}>
          <div className="cal-next-copy">
            <p className="cal-eyebrow">{current.open ? 'Race weekend open' : 'Next race'} · Round {current.r.round}</p>
            <h2 className="cal-next-title">{place(current.r.name)}</h2>
            <p className="cal-next-circuit">{current.r.circuit} · {current.r.country}</p>
            <div className="cal-next-facts">
              <span><b>{current.date}</b>Race day</span>
              <span><b>{current.open ? 'Today' : `${current.daysAway} ${current.daysAway === 1 ? 'day' : 'days'}`}</b>{current.open ? 'Weekend open' : 'To go'}</span>
              <span><b>{current.r.laps}</b>Laps</span>
              <span><b>{current.r.sprint && s.season.rules?.sprints !== false ? 'Sprint' : 'Standard'}</b>Format</span>
            </div>
            <div className="cal-next-actions">
              <button type="button" className="cal-btn is-primary" onClick={goWeekend}>{current.open ? 'Go to race weekend' : 'Weekend preview'}<ChevronRight size={15} /></button>
              <button type="button" className="cal-btn" onClick={() => setSkipTarget(current.r.round + 1)}><FastForward size={14} />Simulate this race</button>
            </div>
          </div>
          <Track name={current.r.name} className="cal-next-track" />
        </motion.section>
      )}

      {months.map((m) => (
        <section key={m.month} className="cal-month">
          <h3 className="cal-month-title">{m.month}</h3>
          <div className="cal-grid">
            {m.items.map((x, i) => {
              const sprint = x.r.sprint && s.season.rules?.sprints !== false;
              return (
                <motion.article key={x.r.round} id={`cal-round-${x.r.round}`}
                  className={`cal-card is-${x.status} tone-${x.status === 'done' ? resultTone(x.mine) : 'none'}`}
                  initial={reduce ? false : { opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease: EASE, delay: Math.min(i, 6) * 0.03 }}>
                  <div className="cal-card-top">
                    <span className="cal-card-round">R{String(x.r.round).padStart(2, '0')}</span>
                    <span className="cal-card-date">{x.date}</span>
                  </div>
                  <Track name={x.r.name} className="cal-card-track" />
                  <h4 className="cal-card-name">{place(x.r.name)}</h4>
                  <p className="cal-card-circuit">{x.r.circuit}</p>
                  <div className="cal-tags">
                    {sprint && <span className="cal-tag is-sprint">Sprint</span>}
                    <span className="cal-tag">{x.r.laps} laps</span>
                    {x.r.difficulty && <span className="cal-tag">{x.r.difficulty}</span>}
                  </div>
                  <div className="cal-card-foot">
                    {x.status === 'done' && (
                      <>
                        <span className="cal-card-winner"><Trophy size={12} />{x.winner ? surname(x.winner.name) : 'No result'}</span>
                        <ResultChips mine={x.mine} />
                      </>
                    )}
                    {x.status === 'current' && (
                      <button type="button" className="cal-card-action is-current" onClick={goWeekend}>{x.open ? 'Weekend open' : `In ${x.daysAway} days`}<ChevronRight size={14} /></button>
                    )}
                    {x.status === 'future' && (
                      <button type="button" className="cal-card-action" onClick={() => setSkipTarget(x.r.round)}>
                        <FastForward size={13} />Skip to here
                        <em>{x.r.round - s.season.round} {x.r.round - s.season.round === 1 ? 'race' : 'races'}</em>
                      </button>
                    )}
                  </div>
                </motion.article>
              );
            })}
          </div>
        </section>
      ))}

      {skipTarget != null && (
        <SkipDialog s={s} rounds={rounds} target={skipTarget} onClose={closeSkip} onGoWeekend={() => { setSkipTarget(null); goWeekend(); }} onGoOffseason={() => { setSkipTarget(null); goOffseason(); }} />
      )}
    </div>
  );
}

export function renderCalendar(root: HTMLElement) {
  ensureSeasonTimeline(state);
  mountLayout(root, 'calendar', <CalendarPage root={root} />, () => renderCalendar(root));
}
