import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, animate, motion, useReducedMotion } from 'framer-motion';
import { ChevronLeft, ChevronRight, Pause, Play, SkipForward } from 'lucide-react';
import { useDialogFocus } from '../useDialogFocus.ts';
import { getDriverHeadshotUrl } from '../../data/drivers.js';
import { brandingFor, resolveLivery, markerColor } from '../../utils/teamBranding.js';
import { buildSeasonFinale, shortRace, type SeasonFinaleData } from './seasonFinaleModel.ts';
import type { FinaleShot } from './Finale3D.tsx';
import './season-finale.css';

const Finale3D = lazy(() => import('./Finale3D.tsx'));
const EASE = [0.22, 1, 0.36, 1] as const;

/** Which seasons' finale has played: once per season, replayable from the report. */
export const finaleSeen = (s: any, season: number) => !!s?.seasonFinaleSeen?.[season];
export function markFinaleSeen(s: any, season: number) {
  s.seasonFinaleSeen = { ...(s.seasonFinaleSeen || {}), [season]: true };
}

type Chapter = { id: FinaleShot; label: string; ms: number | null; team: string | null; trophy: boolean; burst: boolean };

function useCountUp(to: number, run: boolean, delay = 0, duration = 1.4) {
  const [v, setV] = useState(run ? 0 : to);
  useEffect(() => {
    if (!run) { setV(to); return; }
    setV(0);
    const c = animate(0, to, { duration, delay, ease: EASE, onUpdate: (x) => setV(x) });
    return () => c.stop();
  }, [to, run, delay, duration]);
  return Math.round(v);
}

export function Num({ to, run, delay = 0, suffix = '' }: { to: number; run: boolean; delay?: number; suffix?: string }) {
  const v = useCountUp(to, run, delay);
  return <>{v}{suffix}</>;
}

/** Name revealed letter by letter, rising out of a mask. */
export function RevealName({ text, delay = 0, reduce }: { text: string; delay?: number; reduce: boolean }) {
  const words = String(text || '').split(' ');
  let i = 0;
  return (
    <span className="sf-reveal" aria-label={text}>
      {words.map((w, wi) => (
        <span key={wi} className="sf-word" aria-hidden>
          {[...w].map((ch) => {
            const d = delay + (i++) * 0.035;
            return (
              <span key={d} className="sf-mask">
                <motion.span initial={reduce ? false : { y: '110%' }} animate={{ y: '0%' }} transition={{ duration: 0.7, ease: EASE, delay: d }}>{ch}</motion.span>
              </span>
            );
          })}
        </span>
      ))}
    </span>
  );
}

const fade = (reduce: boolean, delay = 0, y = 16) => ({
  initial: reduce ? false : { opacity: 0, y },
  animate: { opacity: 1, y: 0 },
  transition: { duration: 0.7, ease: EASE, delay },
} as const);

export function Headshot({ name, size = 96, ring }: { name: string; size?: number; ring?: string }) {
  return (
    <span className="sf-head" style={{ width: size, height: size, ['--ring' as any]: ring || 'rgba(255,255,255,0.2)' }}>
      <img src={getDriverHeadshotUrl(name)} alt="" loading="eager" />
    </span>
  );
}

function Stat({ label, value, run, delay }: { label: string; value: number; run: boolean; delay: number }) {
  return (
    <div className="sf-stat">
      <span className="sf-stat-v"><Num to={value} run={run} delay={delay} /></span>
      <span className="sf-stat-l">{label}</span>
    </div>
  );
}

/** Constructors' position after each round, drawn in as the chapter opens. */
function Progression({ points, teams, color, reduce }: { points: { round: number; pos: number | null }[]; teams: number; color: string; reduce: boolean }) {
  const pts = points.filter((p) => p.pos != null) as { round: number; pos: number }[];
  if (pts.length < 2) return null;
  const W = 520, H = 150, pad = 14;
  const x = (i: number) => pad + (i / (pts.length - 1)) * (W - pad * 2);
  const y = (pos: number) => pad + ((pos - 1) / Math.max(1, teams - 1)) * (H - pad * 2);
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.pos).toFixed(1)}`).join(' ');
  const last = pts[pts.length - 1];
  const best = Math.min(...pts.map((p) => p.pos));
  return (
    <figure className="sf-prog">
      <figcaption><span>Constructors’ position, round by round</span><span>Best P{best}</span></figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Constructors’ position by round, finishing P${last.pos}`}>
        {[1, Math.ceil(teams / 2), teams].map((p) => (
          <g key={p}>
            <line x1={pad} x2={W - pad} y1={y(p)} y2={y(p)} className="sf-prog-grid" />
            <text x={W - pad} y={y(p) - 4} textAnchor="end" className="sf-prog-tick">P{p}</text>
          </g>
        ))}
        <motion.path d={d} fill="none" stroke={color} strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round"
          initial={reduce ? false : { pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 2.2, ease: 'easeInOut', delay: 0.6 }} />
        <motion.circle cx={x(pts.length - 1)} cy={y(last.pos)} r={5} fill={color}
          initial={reduce ? false : { scale: 0 }} animate={{ scale: 1 }} transition={{ delay: 2.7, duration: 0.4, ease: EASE }} />
      </svg>
    </figure>
  );
}

export function SeasonFinale({ appState, season, onDone }: { appState: any; season: number; onDone: () => void }) {
  const reduce = !!useReducedMotion();
  const panel = useRef<HTMLDivElement>(null);
  const data: SeasonFinaleData = useMemo(() => buildSeasonFinale(appState, season), [appState, season]);
  const mobile = typeof window !== 'undefined' && window.innerWidth < 760;

  const chapters: Chapter[] = useMemo(() => {
    const list: Chapter[] = [{ id: 'intro', label: 'Season over', ms: 4200, team: data.driverChampion?.team || null, trophy: false, burst: false }];
    if (data.driverChampion) list.push({ id: 'drivers', label: 'Drivers’ champion', ms: 10000, team: data.driverChampion.team, trophy: true, burst: true });
    if (data.constructorChampion) list.push({ id: 'constructors', label: 'Constructors’ champion', ms: 8500, team: data.constructorChampion.name, trophy: true, burst: true });
    if (data.driversTop3.length >= 2) list.push({ id: 'podium', label: 'Final standings', ms: 8000, team: data.driverChampion?.team || null, trophy: false, burst: false });
    if (data.player) list.push({ id: 'team', label: 'Your season', ms: 11000, team: data.player.team, trophy: false, burst: data.player.isConstructorChampion });
    if (data.moments.length) list.push({ id: 'moments', label: 'Best moments', ms: 4500 + data.moments.length * 1400, team: data.player?.team || null, trophy: false, burst: false });
    list.push({ id: 'next', label: `Season ${season + 1}`, ms: null, team: data.player?.team || null, trophy: false, burst: false });
    return list;
  }, [data, season]);

  const [idx, setIdx] = useState(0);
  const [paused, setPaused] = useState(false);
  const [burst, setBurst] = useState(0);
  const ch = chapters[idx];
  const isLast = idx === chapters.length - 1;

  const go = useCallback((n: number) => setIdx((i) => Math.max(0, Math.min(chapters.length - 1, i + n))), [chapters.length]);
  const finish = useCallback(() => onDone(), [onDone]);
  useDialogFocus(true, panel, () => setIdx(chapters.length - 1));

  // Auto-advance; a confetti burst on each champion reveal.
  useEffect(() => {
    if (ch.burst) { const t = setTimeout(() => setBurst((b) => b + 1), reduce ? 0 : 900); return () => clearTimeout(t); }
  }, [idx, ch.burst, reduce]);
  useEffect(() => {
    if (paused || reduce || ch.ms == null) return;
    const t = setTimeout(() => go(1), ch.ms);
    return () => clearTimeout(t);
  }, [idx, paused, reduce, ch.ms, go]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') { e.preventDefault(); go(1); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
      else if (e.key === ' ' && (e.target as HTMLElement)?.tagName !== 'BUTTON') { e.preventDefault(); setPaused((p) => !p); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go]);

  const branding = ch.team ? brandingFor(appState, ch.team) : null;
  const livery = useMemo(() => (branding ? resolveLivery(branding) : null), [branding]);
  const accent = branding ? markerColor(branding) : '#E10600';
  const playerBranding = data.player ? brandingFor(appState, data.player.team) : null;
  const playerAccent = playerBranding ? markerColor(playerBranding) : '#E10600';
  const teamCount = 1 + (appState.aiTeams?.length || 0);
  const run = !reduce;

  return createPortal(
    <div className="sf-root" ref={panel} role="dialog" aria-modal="true" aria-label={`Season ${season} finale`} style={{ ['--accent' as any]: accent }}>
      <div className="sf-stage" aria-hidden>
        <Suspense fallback={<div className="sf-stage-fallback" />}>
          <Finale3D shot={ch.id} livery={livery as any} accent={accent} trophy={ch.trophy} burst={burst} reduced={reduce} mobile={mobile} />
        </Suspense>
      </div>
      <div className="sf-vignette" aria-hidden />

      {/* Story-style progress */}
      <div className="sf-top">
        <ol className="sf-progress" aria-label="Chapters">
          {chapters.map((c, i) => (
            <li key={c.id}>
              <button type="button" onClick={() => setIdx(i)} aria-label={c.label} aria-current={i === idx ? 'step' : undefined}>
                <span className="sf-progress-fill"
                  style={{
                    transform: `scaleX(${i < idx ? 1 : 0})`,
                    ...(i === idx ? (c.ms && !reduce ? { animation: `sf-fill ${c.ms}ms linear forwards`, animationPlayState: paused ? 'paused' : 'running' } : { transform: 'scaleX(1)' }) : null),
                  }} key={`${i}-${idx}`} />
              </button>
            </li>
          ))}
        </ol>
        <div className="sf-top-row">
          <span className="sf-eyebrow">Season {season} · {ch.label}</span>
          <div className="sf-controls">
            {!isLast && ch.ms != null && !reduce && (
              <button type="button" className="sf-icon" onClick={() => setPaused((p) => !p)} aria-label={paused ? 'Play' : 'Pause'}>
                {paused ? <Play size={15} /> : <Pause size={15} />}
              </button>
            )}
            {!isLast && <button type="button" className="sf-skip" onClick={() => setIdx(chapters.length - 1)}><SkipForward size={14} /> Skip</button>}
          </div>
        </div>
      </div>

      <AnimatePresence mode="wait">
        <motion.section key={ch.id} className={`sf-chapter sf-ch-${ch.id}`}
          initial={reduce ? false : { opacity: 0 }} animate={{ opacity: 1 }} exit={reduce ? undefined : { opacity: 0, transition: { duration: 0.35 } }}>

          {ch.id === 'intro' && (
            <div className="sf-center">
              <motion.p className="sf-kicker" {...fade(reduce, 0.2)}>{data.completed} {data.completed === 1 ? 'race' : 'races'}. One champion.</motion.p>
              <h1 className="sf-mega"><RevealName text={`Season ${season}`} delay={0.5} reduce={reduce} /></h1>
              <motion.p className="sf-sub" {...fade(reduce, 1.4)}>The chequered flag has fallen on the final round.</motion.p>
            </div>
          )}

          {ch.id === 'drivers' && data.driverChampion && (
            <div className="sf-left">
              <motion.div className="sf-crown" {...fade(reduce, 0.1)}>World Drivers’ Champion</motion.div>
              <div className="sf-champ-row">
                <motion.div initial={reduce ? false : { opacity: 0, scale: 0.6 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.8, ease: EASE, delay: 0.3 }}>
                  <Headshot name={data.driverChampion.name} size={mobile ? 76 : 112} ring="#d8b25a" />
                </motion.div>
                <div>
                  <h1 className="sf-name"><RevealName text={data.driverChampion.name} delay={0.45} reduce={reduce} /></h1>
                  <motion.p className="sf-team-line" {...fade(reduce, 1.1)}><i style={{ background: accent }} />{data.driverChampion.team}</motion.p>
                </div>
              </div>
              <motion.div className="sf-stats" {...fade(reduce, 1.4)}>
                <Stat label="Points" value={data.driverChampion.points} run={run} delay={1.5} />
                <Stat label="Wins" value={data.driverChampion.wins} run={run} delay={1.6} />
                <Stat label="Podiums" value={data.driverChampion.podiums} run={run} delay={1.7} />
                <Stat label="Poles" value={data.driverChampion.poles} run={run} delay={1.8} />
              </motion.div>
              <motion.p className="sf-note" {...fade(reduce, 2.2)}>
                {data.driverRunnerUp && <>{data.driverMargin} points clear of {data.driverRunnerUp.name}. </>}
                {data.clinch
                  ? data.clinch.remaining > 0
                    ? <>Title sealed at the {shortRace(data.clinch.race)} with {data.clinch.remaining} {data.clinch.remaining === 1 ? 'round' : 'rounds'} to spare.</>
                    : <>Decided at the final round, the {shortRace(data.clinch.race)}.</>
                  : <>Decided at the very last race.</>}
              </motion.p>
            </div>
          )}

          {ch.id === 'constructors' && data.constructorChampion && (
            <div className="sf-right">
              <motion.div className="sf-crown" {...fade(reduce, 0.1)}>World Constructors’ Champion</motion.div>
              <h1 className="sf-name"><RevealName text={data.constructorChampion.name} delay={0.3} reduce={reduce} /></h1>
              <motion.div className="sf-stats" {...fade(reduce, 1.1)}>
                <Stat label="Points" value={data.constructorChampion.points} run={run} delay={1.2} />
                <Stat label="Wins" value={data.constructorChampion.wins} run={run} delay={1.3} />
                <Stat label="Podiums" value={data.constructorChampion.podiums} run={run} delay={1.4} />
              </motion.div>
              {data.constructorRunnerUp && (
                <motion.p className="sf-note" {...fade(reduce, 1.8)}>{data.constructorMargin} points ahead of {data.constructorRunnerUp.name}.</motion.p>
              )}
              {data.player?.isConstructorChampion && <motion.p className="sf-pill" {...fade(reduce, 2.2)}>That’s your team.</motion.p>}
            </div>
          )}

          {ch.id === 'podium' && (
            <div className="sf-center sf-podium-wrap">
              <motion.h2 className="sf-h2" {...fade(reduce, 0.1)}>Final drivers’ standings</motion.h2>
              <div className="sf-podium">
                {[1, 0, 2].map((i) => {
                  const d = data.driversTop3[i];
                  if (!d) return <div key={i} />;
                  const heights = [1, 0.74, 0.56];
                  const b = brandingFor(appState, d.team);
                  const c = b ? markerColor(b) : '#888';
                  return (
                    <div key={d.name} className={`sf-step sf-step-${i + 1}`}>
                      <motion.div className="sf-step-who" {...fade(reduce, 0.9 + (2 - i) * 0.35)}>
                        <Headshot name={d.name} size={i === 0 ? 92 : 72} ring={i === 0 ? '#d8b25a' : c} />
                        <strong>{d.name}</strong>
                        <span><i style={{ background: c }} />{d.team}</span>
                        <em>{d.points} pts</em>
                      </motion.div>
                      <motion.div className="sf-step-block" style={{ height: `${heights[i] * 150}px`, ['--team' as any]: c }}
                        initial={reduce ? false : { scaleY: 0 }} animate={{ scaleY: 1 }} transition={{ duration: 0.9, ease: EASE, delay: 0.3 + (2 - i) * 0.35 }}>
                        <span>{i + 1}</span>
                      </motion.div>
                    </div>
                  );
                })}
              </div>
              {data.constructorsTop3.length > 0 && (
                <motion.ol className="sf-ctable" {...fade(reduce, 2.2)}>
                  {data.constructorsTop3.map((t: any) => (
                    <li key={t.name} className={t.name === data.player?.team ? 'is-you' : ''}><b>P{t.pos}</b><span>{t.name}</span><em>{t.points} pts</em></li>
                  ))}
                  {data.player && data.player.pos && data.player.pos > 3 && (
                    <li className="is-you"><b>P{data.player.pos}</b><span>{data.player.team}</span><em>{data.player.points} pts</em></li>
                  )}
                </motion.ol>
              )}
            </div>
          )}

          {ch.id === 'team' && data.player && (
            <div className="sf-left sf-team">
              <motion.div className="sf-crown sf-crown-team" style={{ color: playerAccent }} {...fade(reduce, 0.1)}>Your season · {data.player.team}</motion.div>
              <div className="sf-team-head">
                <motion.div className="sf-grade" style={{ ['--team' as any]: playerAccent }}
                  initial={reduce ? false : { opacity: 0, scale: 1.8, rotate: -8 }} animate={{ opacity: 1, scale: 1, rotate: 0 }} transition={{ duration: 0.8, ease: EASE, delay: 0.5 }}>
                  {data.player.grade}
                </motion.div>
                <div>
                  <h1 className="sf-name sf-name-sm">{data.player.pos ? `P${data.player.pos} in the constructors` : 'No classified finish'}</h1>
                  <motion.p className="sf-sub sf-sub-left" {...fade(reduce, 0.9)}>
                    {data.player.headline}
                    {data.player.expectedPos && data.player.pos ? <> (car ranked P{data.player.expectedPos})</> : null}.
                  </motion.p>
                </div>
              </div>
              <motion.div className="sf-stats" {...fade(reduce, 1.1)}>
                <Stat label="Points" value={data.player.points} run={run} delay={1.2} />
                <Stat label="Wins" value={data.player.wins} run={run} delay={1.3} />
                <Stat label="Podiums" value={data.player.podiums} run={run} delay={1.4} />
                <Stat label="Poles" value={data.player.poles} run={run} delay={1.5} />
                <Stat label="DNFs" value={data.player.dnfs} run={run} delay={1.6} />
              </motion.div>
              <motion.div {...fade(reduce, 1.3)}>
                <Progression points={data.player.progression} teams={teamCount} color={playerAccent} reduce={reduce} />
              </motion.div>
              {data.player.leadDriver && (
                <motion.p className="sf-note" {...fade(reduce, 2.6)}>
                  Lead driver: <b>{data.player.leadDriver.name}</b>, P{data.player.leadDriver.pos} in the drivers’ championship with {data.player.leadDriver.points} points.
                  {data.player.hasDriverChampion ? ' And world champion.' : ''}
                </motion.p>
              )}
            </div>
          )}

          {ch.id === 'moments' && (
            <div className="sf-moments-wrap">
              <motion.h2 className="sf-h2" {...fade(reduce, 0.1)}>Moments of the season</motion.h2>
              <ol className="sf-moments">
                {data.moments.map((m, i) => (
                  <motion.li key={m.id} className={`sf-moment is-${m.tone}`} style={{ ['--team' as any]: m.tone === 'high' ? playerAccent : undefined }}
                    initial={reduce ? false : { opacity: 0, y: 40, rotateX: -35 }} animate={{ opacity: 1, y: 0, rotateX: 0 }}
                    transition={{ duration: 0.8, ease: EASE, delay: 0.4 + i * 0.9 }}>
                    <div className="sf-moment-top">
                      <span>Round {m.round} · {shortRace(m.race)}</span>
                      {m.tone === 'grid' && <span className="sf-tag">Around the grid</span>}
                      {m.tone === 'low' && <span className="sf-tag">Low point</span>}
                    </div>
                    {m.stat && <div className="sf-moment-stat">{m.stat}</div>}
                    <h3>{m.title}</h3>
                    <p>{m.detail}</p>
                  </motion.li>
                ))}
              </ol>
            </div>
          )}

          {ch.id === 'next' && (
            <div className="sf-center">
              <motion.p className="sf-kicker" {...fade(reduce, 0.2)}>Season {season} is in the books</motion.p>
              <h1 className="sf-mega"><RevealName text={`Season ${season + 1}`} delay={0.5} reduce={reduce} /></h1>
              <motion.p className="sf-sub" {...fade(reduce, 1.3)}>Awards night, the driver market and a new rule book are next. The work for next year starts now.</motion.p>
              <motion.div className="sf-cta-row" {...fade(reduce, 1.7)}>
                <button type="button" className="sf-cta" onClick={finish} autoFocus>Continue to the offseason <ChevronRight size={16} /></button>
                <button type="button" className="sf-ghost" onClick={() => setIdx(0)}>Watch again</button>
              </motion.div>
            </div>
          )}
        </motion.section>
      </AnimatePresence>

      {!isLast && (
        <div className="sf-nav">
          <button type="button" className="sf-icon" onClick={() => go(-1)} disabled={idx === 0} aria-label="Previous"><ChevronLeft size={18} /></button>
          <button type="button" className="sf-next" onClick={() => go(1)}>Next <ChevronRight size={16} /></button>
        </div>
      )}
    </div>,
    document.body,
  );
}
