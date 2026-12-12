import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { ChevronLeft, ChevronRight, Crown, Pause, Play, SkipForward, Sparkles, Star, TrendingUp } from 'lucide-react';
import { useDialogFocus } from '../useDialogFocus.ts';
import { getDriverHeadshotUrl } from '../../data/drivers.js';
import { awardDef, awardRewardLine, seasonAwards, markCeremonySeen } from '../../game/awards/index.js';
import { DriverCard } from '../cards/DriverCard.tsx';
import { awardCardModel } from '../cards/DriverOfTheWeekReveal.tsx';
import { brandingFor, markerColor } from '../../utils/teamBranding.js';
import { RevealName, Headshot, Num } from '../season/SeasonFinale.tsx';
import type { StagePhase, TrophyKind } from './AwardsStage3D.tsx';
import '../cards/cardBase.css';
import '../cards/driverCards.css';
import '../season/season-finale.css';
import './awards-night.css';

const AwardsStage3D = lazy(() => import('./AwardsStage3D.tsx'));
const EASE = [0.22, 1, 0.36, 1] as const;

/** Per award: icon, the line read before it, colour and what the nominees are called. */
export const NIGHT_COPY: Record<string, { icon: any; eyebrow: string; color: string; nominees: string; announce: string }> = {
  futurestar: { icon: Sparkles, eyebrow: 'The next generation', color: '#ff9de6', nominees: 'The nominees', announce: 'And the Future Star is…' },
  doty:       { icon: Star, eyebrow: 'The season’s best driver', color: '#9fc0ff', nominees: 'The nominees', announce: 'And the Driver of the Year is…' },
  wdc:        { icon: Crown, eyebrow: 'Champion of the world', color: '#ffe08a', nominees: 'The title contenders', announce: 'And the World Champion is…' },
};

type Step = { i: number; phase: StagePhase; ms: number | null };
const P = (n: any) => (n == null ? '–' : `P${Math.round(n)}`);
const surname = (n: string) => String(n || '').split(' ').slice(-1)[0];

const fade = (reduce: boolean, delay = 0, y = 14) => ({
  initial: reduce ? false : { opacity: 0, y },
  animate: { opacity: 1, y: 0 },
  transition: { duration: 0.6, ease: EASE, delay },
} as const);

/** Winner plus runners-up, in a fixed order that doesn't give the winner away. */
function nomineesFor(award: any) {
  const list = [{ name: award.driver, team: award.team }, ...(award.runnersUp || []).slice(0, award.type === 'wdc' ? 2 : 3)];
  return list.filter((x, i, a) => x?.name && a.findIndex((y) => y.name === x.name) === i).sort((a, b) => surname(a.name).localeCompare(surname(b.name)));
}

function teamColour(appState: any, team: string) {
  const b = team ? brandingFor(appState, team) : null;
  return b ? markerColor(b) : '#85858b';
}

function AwardCard({ appState, award, reduce, delay = 0, maxTilt = 12 }: { appState: any; award: any; reduce: boolean; delay?: number; maxTilt?: number }) {
  const { driver, model } = useMemo(() => awardCardModel(appState, award), [appState, award]);
  return (
    <motion.div className="dc-scope an-card" style={{ perspective: 1400 }}
      initial={reduce ? false : { rotateY: 180, opacity: 0, scale: 0.85 }} animate={{ rotateY: 0, opacity: 1, scale: 1 }}
      transition={{ duration: 1.1, ease: EASE, delay }}>
      <DriverCard model={model} headshot={getDriverHeadshotUrl(driver)} maxTilt={maxTilt} />
    </motion.div>
  );
}

function rewardList(award: any) {
  const def = awardDef(award.type);
  return [
    def?.rewards.ovr ? `+${def.rewards.ovr} permanent OVR` : null,
    def?.rewards.potential ? `+${def.rewards.potential} potential` : null,
    def?.rewards.devMult ? `${def.rewards.devMult}× development for ${def.rewards.devRounds} Grands Prix` : null,
  ].filter(Boolean) as string[];
}

/**
 * Season awards night: Future Star, Driver of the Year and the World
 * Champion. Each award opens with its title, shows the nominees, then reveals
 * the winner under the spotlight with the trophy, the collectible card, the
 * season figures and the rewards. The night closes with every trophy on stage.
 */
export function AwardsNight({ appState, season, onDone }: { appState: any; season: number; onDone: () => void }) {
  const reduce = !!useReducedMotion();
  const panel = useRef<HTMLDivElement>(null);
  const awards = useMemo(() => seasonAwards(appState, season), [appState, season]);
  const mobile = typeof window !== 'undefined' && window.innerWidth < 760;
  const playerTeam = appState?.team?.name;

  const steps: Step[] = useMemo(() => {
    const out: Step[] = [];
    awards.forEach((a: any, i: number) => {
      out.push({ i, phase: 'intro', ms: 3600 });
      if (nomineesFor(a).length >= 2) out.push({ i, phase: 'nominees', ms: 5600 });
      out.push({ i, phase: 'reveal', ms: null });
    });
    out.push({ i: -1, phase: 'summary', ms: null });
    return out;
  }, [awards]);

  const [k, setK] = useState(0);
  const [paused, setPaused] = useState(false);
  const [burst, setBurst] = useState(0);
  const step = steps[k];
  const award = step.i >= 0 ? awards[step.i] : null;
  const copy = award ? NIGHT_COPY[award.type] : null;
  const accent = copy?.color || '#ffe08a';
  const def = award ? awardDef(award.type) : null;
  const Icon = copy?.icon || Crown;

  const go = useCallback((n: number) => setK((x) => Math.max(0, Math.min(steps.length - 1, x + n))), [steps.length]);
  const nextAward = () => { const j = steps.findIndex((s, idx) => idx > k && s.phase === 'intro'); setK(j >= 0 ? j : steps.length - 1); };
  const finish = useCallback(() => { markCeremonySeen(appState, season); onDone(); }, [appState, season, onDone]);
  useDialogFocus(true, panel, () => setK(steps.length - 1));

  useEffect(() => {
    if (step.phase !== 'reveal' && step.phase !== 'summary') return;
    const t = setTimeout(() => setBurst((b) => b + 1), reduce ? 0 : step.phase === 'reveal' ? 1100 : 600);
    return () => clearTimeout(t);
  }, [k, step.phase, reduce]);
  useEffect(() => {
    if (paused || reduce || step.ms == null) return;
    const t = setTimeout(() => go(1), step.ms);
    return () => clearTimeout(t);
  }, [k, paused, reduce, step.ms, go]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') { e.preventDefault(); go(1); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
      else if (e.key === ' ' && (e.target as HTMLElement)?.tagName !== 'BUTTON') { e.preventDefault(); setPaused((p) => !p); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go]);

  if (!awards.length) {
    return createPortal(
      <div className="sf-root an-root" role="dialog" aria-modal="true" aria-label={`Season ${season} awards`} ref={panel}>
        <div className="sf-center">
          <p className="sf-kicker">Season {season} awards</p>
          <p className="sf-sub">No season awards were made this year.</p>
          <div className="sf-cta-row"><button type="button" className="sf-cta" onClick={finish} autoFocus>Continue <ChevronRight size={16} /></button></div>
        </div>
      </div>, document.body);
  }

  // Progress: one segment per award plus the closing line-up
  const segs = [...awards.map((a: any, i: number) => ({ key: a.id, label: awardDef(a.type)?.name || a.type, first: steps.findIndex((s) => s.i === i), last: steps.map((s) => s.i).lastIndexOf(i) })),
    { key: 'summary', label: 'All winners', first: steps.length - 1, last: steps.length - 1 }];
  const isSummary = step.phase === 'summary';
  const kinds = awards.map((a: any) => a.type as TrophyKind);
  const s = award?.stats || {};

  return createPortal(
    <div className="sf-root an-root" ref={panel} role="dialog" aria-modal="true" aria-label={`Season ${season} awards night`} style={{ ['--accent' as any]: accent }}>
      <div className="sf-stage" aria-hidden>
        <Suspense fallback={<div className="sf-stage-fallback" />}>
          <AwardsStage3D kinds={kinds} focus={isSummary ? 'all' : step.i} phase={step.phase} accent={accent} burst={burst} reduced={reduce} mobile={mobile} />
        </Suspense>
      </div>
      <div className={`sf-vignette an-vignette is-${step.phase}`} aria-hidden />

      <div className="sf-top">
        <ol className="sf-progress" aria-label="Awards">
          {segs.map((g) => {
            const done = k > g.last;
            const on = k >= g.first && k <= g.last;
            const frac = on ? (k - g.first + 1) / (g.last - g.first + 1) : 0;
            return (
              <li key={g.key}>
                <button type="button" onClick={() => setK(g.first)} aria-label={g.label} aria-current={on ? 'step' : undefined}>
                  <span className="sf-progress-fill" style={{ transform: `scaleX(${done ? 1 : frac})`, transition: 'transform 0.5s cubic-bezier(0.22,1,0.36,1)' }} />
                </button>
              </li>
            );
          })}
        </ol>
        <div className="sf-top-row">
          <span className="sf-eyebrow">Season {season} awards night{award ? ` · ${def?.name}` : ' · All winners'}</span>
          <div className="sf-controls">
            {step.ms != null && !reduce && (
              <button type="button" className="sf-icon" onClick={() => setPaused((p) => !p)} aria-label={paused ? 'Play' : 'Pause'}>{paused ? <Play size={15} /> : <Pause size={15} />}</button>
            )}
            {!isSummary && <button type="button" className="sf-skip" onClick={() => setK(steps.length - 1)}><SkipForward size={14} /> All winners</button>}
          </div>
        </div>
      </div>

      <AnimatePresence mode="wait">
        <motion.section key={`${step.i}-${step.phase}`} className={`sf-chapter an-ch-${step.phase}`}
          initial={reduce ? false : { opacity: 0 }} animate={{ opacity: 1 }} exit={reduce ? undefined : { opacity: 0, transition: { duration: 0.3 } }}>

          {award && step.phase === 'intro' && (
            <div className="sf-center">
              <motion.p className="sf-kicker an-kicker" style={{ color: accent }} {...fade(reduce, 0.2)}><Icon size={14} /> {copy!.eyebrow}</motion.p>
              <h1 className="sf-mega an-mega"><RevealName text={def?.name || ''} delay={0.45} reduce={reduce} /></h1>
              <motion.p className="sf-sub" {...fade(reduce, 1.3)}>{def?.blurb}</motion.p>
            </div>
          )}

          {award && step.phase === 'nominees' && (
            <div className="sf-center an-nominees-wrap">
              <motion.h2 className="sf-h2" {...fade(reduce, 0.1)}>{copy!.nominees}</motion.h2>
              <ol className="an-nominees">
                {nomineesFor(award).map((n: any, j: number) => (
                  <motion.li key={n.name} {...fade(reduce, 0.4 + j * 0.35, 24)}>
                    <Headshot name={n.name} size={mobile ? 64 : 96} ring={teamColour(appState, n.team)} />
                    <strong>{n.name}</strong>
                    <span><i style={{ background: teamColour(appState, n.team) }} />{n.team}</span>
                    {n.team === playerTeam && <em>Your driver</em>}
                  </motion.li>
                ))}
              </ol>
              <motion.p className="an-announce" style={{ color: accent }}
                initial={reduce ? false : { opacity: 0, letterSpacing: '0.4em' }} animate={{ opacity: 1, letterSpacing: '0.12em' }} transition={{ duration: 1.2, ease: EASE, delay: 2.4 }}>
                {copy!.announce}
              </motion.p>
            </div>
          )}

          {award && step.phase === 'reveal' && (
            <div className="an-reveal">
              <AwardCard appState={appState} award={award} reduce={reduce} delay={0.5} />
              <div className="an-info">
                <motion.div className="sf-crown" style={{ color: accent }} {...fade(reduce, 0.2)}><Icon size={13} /> {def?.name}</motion.div>
                <h1 className="sf-name"><RevealName text={award.driver} delay={0.6} reduce={reduce} /></h1>
                <motion.p className="sf-team-line" {...fade(reduce, 1.2)}>
                  <i style={{ background: teamColour(appState, award.team) }} />{award.team}
                  {award.team === playerTeam && <span className="an-yours">Your driver</span>}
                  {award.alsoDoty && <span className="an-yours an-doty">Also Driver of the Year</span>}
                </motion.p>
                <motion.div className="sf-stats an-stats" {...fade(reduce, 1.4)}>
                  <div className="sf-stat"><span className="sf-stat-v">{P(s.position)}</span><span className="sf-stat-l">Championship</span></div>
                  <div className="sf-stat"><span className="sf-stat-v"><Num to={Math.round(s.points || 0)} run={!reduce} delay={1.5} /></span><span className="sf-stat-l">Points</span></div>
                  <div className="sf-stat"><span className="sf-stat-v"><Num to={s.wins || 0} run={!reduce} delay={1.6} /></span><span className="sf-stat-l">Wins</span></div>
                  <div className="sf-stat"><span className="sf-stat-v"><Num to={s.podiums || 0} run={!reduce} delay={1.7} /></span><span className="sf-stat-l">Podiums</span></div>
                  {s.carRank != null && <div className="sf-stat"><span className="sf-stat-v">#{Math.round(s.carRank)}</span><span className="sf-stat-l">Car rank</span></div>}
                </motion.div>
                {award.why?.length > 0 && (
                  <motion.ul className="an-why" {...fade(reduce, 1.9)}>
                    {award.why.slice(0, 3).map((w: string) => <li key={w}>{w}</li>)}
                  </motion.ul>
                )}
                <motion.div className="an-rewards" {...fade(reduce, 2.2)}>
                  {rewardList(award).map((r) => <span key={r}><TrendingUp size={12} />{r}</span>)}
                  <em>Applied when next season starts.</em>
                </motion.div>
                {award.runnersUp?.length > 0 && (
                  <motion.p className="an-runners" {...fade(reduce, 2.4)}>
                    Runners-up: {award.runnersUp.slice(0, 3).map((r: any) => r.points != null ? `${r.name} (${r.points} pts)` : r.name).join(', ')}
                  </motion.p>
                )}
              </div>
            </div>
          )}

          {isSummary && (
            <div className="an-summary">
              <motion.p className="sf-kicker" {...fade(reduce, 0.1)}>Season {season} honours</motion.p>
              <motion.h1 className="sf-mega an-summary-title" {...fade(reduce, 0.25)}>The winners</motion.h1>
              <ol className="an-tiles">
                {awards.map((a: any, j: number) => {
                  const c = NIGHT_COPY[a.type];
                  return (
                    <motion.li key={a.id} style={{ ['--tile' as any]: c.color }} {...fade(reduce, 0.5 + j * 0.25, 28)}>
                      <button type="button" className="an-tile" onClick={() => setK(steps.findIndex((x) => x.i === j && x.phase === 'reveal'))}>
                        <span className="an-tile-award"><c.icon size={12} /> {awardDef(a.type)?.name}</span>
                        <span className="an-tile-row">
                          <Headshot name={a.driver} size={52} ring={c.color} />
                          <span><strong>{a.driver}</strong><em>{a.team}{a.team === playerTeam ? ' · your driver' : ''}</em></span>
                        </span>
                        <span className="an-tile-reward">{awardRewardLine(a)}</span>
                      </button>
                    </motion.li>
                  );
                })}
              </ol>
              <motion.div className="sf-cta-row" {...fade(reduce, 1.4)}>
                <button type="button" className="sf-cta" onClick={finish} autoFocus>Continue <ChevronRight size={16} /></button>
                <button type="button" className="sf-ghost" onClick={() => setK(0)}>Watch again</button>
              </motion.div>
            </div>
          )}
        </motion.section>
      </AnimatePresence>

      {!isSummary && (
        <div className="sf-nav">
          <button type="button" className="sf-icon" onClick={() => go(-1)} disabled={k === 0} aria-label="Previous"><ChevronLeft size={18} /></button>
          {step.phase === 'reveal'
            ? <button type="button" className="sf-next an-next" onClick={nextAward} autoFocus>{step.i === awards.length - 1 ? 'All winners' : 'Next award'} <ChevronRight size={16} /></button>
            : <button type="button" className="sf-next" onClick={() => go(1)}>{step.phase === 'nominees' ? 'Reveal' : 'Next'} <ChevronRight size={16} /></button>}
        </div>
      )}
    </div>,
    document.body,
  );
}
