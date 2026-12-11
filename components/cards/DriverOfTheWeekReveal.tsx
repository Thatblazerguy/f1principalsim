import React, { useEffect, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { Award, TrendingUp } from 'lucide-react';
import { getDriverHeadshotUrl } from '../../data/drivers.js';
import { DOTW_CATEGORIES, DOTW_CONFIG } from '../../game/driverOfTheWeek.js';
import { DriverCard } from './DriverCard.tsx';
import { cardModel, type CardDriver } from './driverCardModel.ts';
import './cardBase.css';
import './driverCards.css';
import './dotw.css';

const EASE = [0.22, 1, 0.36, 1] as const;

/** Find a driver object anywhere in the game by name (they may have moved team since). */
export function findGameDriver(appState: any, name: string): CardDriver | null {
  const teams = [appState?.team, ...(appState?.aiTeams || [])].filter(Boolean);
  for (const t of teams) {
    for (const d of [...(t.drivers || []), t.reserveDriver].filter(Boolean)) if (d.name === name) return d;
  }
  return null;
}

/** Card model for a historic award: the driver as they are now, dressed as that week's edition. */
export function awardCardModel(appState: any, award: any) {
  const d = findGameDriver(appState, award.driver) || ({ name: award.driver, roleLabel: `${award.team} Race` } as CardDriver);
  return { driver: d, model: cardModel(d, { award, teamName: award.team, fee: null }) };
}

const pos = (n: number | null | undefined) => (n == null ? '–' : `P${Math.round(n)}`);
const secs = (n: number) => `${n < 10 ? n.toFixed(1) : Math.round(n * 10) / 10}s`;
const surname = (name: string) => String(name || '').split(' ').slice(-1)[0];

/** Winning margin for the race winner, otherwise the gap to the winner. */
function raceGap(award: any) {
  const d = award.details || {};
  if (award.finishPos === 1 && Number.isFinite(d.margin)) return { k: 'Winning margin', v: secs(d.margin), sub: 'to P2' };
  if (Number.isFinite(d.gapToWinner)) return { k: 'Gap to winner', v: `+${secs(d.gapToWinner)}`, sub: 'at the flag' };
  return null;
}

/** One line on what the drive was built on, from the race data behind the score. */
function highlight(award: any): string | null {
  const d = award.details || {};
  const b = award.breakdown || {};
  // The result speaks for itself (it is on the card); the line explains what else the drive was built on
  const top = DOTW_CATEGORIES.filter((c) => c.key !== 'result').map((c) => ({ ...c, pts: b[c.key] ?? 0 })).sort((x, y) => y.pts - x.pts)[0];
  if (!top || top.pts <= 0) return null;
  if (top.key === 'racecraft' && d.toughestDefence?.held) {
    const t = d.toughestDefence;
    return `Held off ${surname(t.by)} for ${t.attempts} laps${t.deficit > 0.05 ? `, a car ${t.deficit.toFixed(1)}s a lap quicker` : ''}.`;
  }
  if (top.key === 'racecraft' && d.passes) return `${d.passes} on-track pass${d.passes === 1 ? '' : 'es'}, several the overtaking model rated unlikely.`;
  if (top.key === 'dominance' && award.finishPos === 1 && Number.isFinite(d.margin)) {
    return `Won by ${secs(d.margin)}${Number.isFinite(d.lapsLed) ? `, leading ${d.lapsLed} laps` : ''}${d.paceEdge > 0.05 ? `, ${d.paceEdge.toFixed(2)}s a lap clear on pace` : ''}.`;
  }
  if (top.key === 'dominance' && d.teammateEdge > 0.05) return `${d.teammateEdge.toFixed(2)}s a lap quicker than the teammate on clean laps.`;
  if (top.key === 'conditions') return `Made the difference when conditions turned difficult${d.conditions?.placesWon > 0 ? `, gaining ${d.conditions.placesWon} place${d.conditions.placesWon === 1 ? '' : 's'}` : ''}.`;
  if (top.key === 'placesGained') return `Climbed ${award.gridPos - award.finishPos} places from the grid.`;
  if (top.key === 'expectations' && award.expectedPos != null) return `Finished ${pos(award.finishPos)} in a car expected to finish ${pos(award.expectedPos)}.`;
  return null;
}

/**
 * Post-race Driver of the Week presentation, shown at the top of the race
 * results. A sealed card charges up, flips to reveal the special edition, then
 * the numbers behind the award count in. ~1.6s end to end; instant with
 * reduced motion.
 */
/** Text that differs between Driver of the Week and Young Driver of the Week (same scoring, same layout). */
const VARIANTS = {
  dotw: { title: 'Driver of the week', mark: 'DOTW', accent: '#f7d774', empty: 'No Driver of the Week this round: no drive stood out enough across pace, racecraft and results to earn it.' },
  ydotw: { title: 'Young driver of the week', mark: 'YDOTW', accent: '#7dfadb', empty: 'No Young Driver of the Week this round: no driver aged 23 or under, or with fewer than 35 starts, stood out enough.' },
};

export function DriverOfTheWeekReveal({ award, appState, nextRoundName, kind = 'dotw' }: { award: any; appState: any; nextRoundName?: string | null; kind?: 'dotw' | 'ydotw' }) {
  const v = VARIANTS[(award?.type as 'ydotw') === 'ydotw' ? 'ydotw' : kind];
  const reduce = useReducedMotion();
  const [stage, setStage] = useState<'sealed' | 'open'>(reduce ? 'open' : 'sealed');
  useEffect(() => {
    if (reduce) return;
    const t = setTimeout(() => setStage('open'), 750);
    return () => clearTimeout(t);
  }, [reduce]);

  if (!award) {
    return (
      <div className="dc-scope dotw-panel dotw-panel--empty">
        <Award size={16} />
        <span>{v.empty}</span>
      </div>
    );
  }

  const { driver, model } = awardCardModel(appState, award);
  const delta = award.expectedPos != null ? award.expectedPos - award.finishPos : null;
  // Awards from before the five-category model have no breakdown: they keep the old score tile
  const holistic = Boolean(award.breakdown);
  const gap = holistic ? raceGap(award) : null;
  const rows = [
    { k: 'Grid', v: pos(award.gridPos), sub: award.gridEstimated ? 'estimated' : 'start' },
    { k: 'Expected', v: pos(award.expectedPos), sub: 'model' },
    { k: 'Finished', v: pos(award.finishPos), sub: delta != null ? `${delta > 0 ? '+' : ''}${Math.round(delta)} vs expected` : '' },
    gap ?? { k: 'Score', v: award.score.toFixed(1), sub: 'performance' },
  ];
  const weights = award.weights || DOTW_CONFIG.weights;
  const parts = holistic
    ? DOTW_CATEGORIES.map((c) => ({ ...c, pts: award.breakdown[c.key] ?? 0, max: Math.round((weights[c.key] ?? 0) * 100) })).filter((p) => p.max > 0) // older awards had no result part
    : [];
  const why = holistic ? highlight(award) : null;

  return (
    <section className={`dc-scope dotw-panel${award.type === 'ydotw' ? ' dotw-panel--young' : ''}`} aria-labelledby={`${v.mark}-title`}>
      <div className="dotw-burst" aria-hidden />
      <div className="dotw-stage">
        <div className="dotw-card" style={{ perspective: 1200 }}>
          <motion.div
            initial={false}
            animate={stage === 'open' ? { rotateY: 0, scale: 1 } : { rotateY: 180, scale: 0.92 }}
            transition={{ duration: reduce ? 0 : 0.85, ease: EASE }}
            style={{ transformStyle: 'preserve-3d', position: 'relative' }}
          >
            <div style={{ backfaceVisibility: 'hidden' }}>
              <DriverCard model={model} headshot={getDriverHeadshotUrl(driver)} maxTilt={10} />
            </div>
            <div className="dotw-back" style={{ backfaceVisibility: 'hidden', transform: 'rotateY(180deg)' }} aria-hidden>
              <motion.span
                className="dotw-back-glow"
                animate={stage === 'sealed' && !reduce ? { opacity: [0.4, 1, 0.6], scale: [0.9, 1.08, 1] } : { opacity: 0 }}
                transition={{ duration: 0.75, ease: 'easeOut' }}
              />
              <span className="dotw-back-mark">{v.mark}</span>
            </div>
          </motion.div>
        </div>

        <motion.div
          className="dotw-info"
          initial={reduce ? false : { opacity: 0, x: 16 }}
          animate={stage === 'open' ? { opacity: 1, x: 0 } : { opacity: 0, x: 16 }}
          transition={{ duration: 0.5, ease: EASE, delay: reduce ? 0 : 0.35 }}
        >
          <p className="ct-eyebrow" style={{ color: v.accent }}>S{award.season} · Round {award.round} · {award.raceName}</p>
          <h2 id={`${v.mark}-title`} className="ct-wide dotw-title">{v.title}</h2>
          <p className="dotw-name">{award.driver} <span>· {award.team}</span></p>
          {award.type === 'ydotw' && (
            <p className="dotw-why" style={{ marginTop: 4 }}>
              Eligible: {award.eligibility?.reason}. Ranked on the same Driver of the Week score{award.alsoDotw ? ', and also Driver of the Week' : ''}.
            </p>
          )}

          {why && <p className="dotw-why">{why}</p>}

          <dl className="dotw-figs">
            {rows.map((r, i) => (
              <motion.div key={r.k} initial={reduce ? false : { opacity: 0, y: 8 }} animate={stage === 'open' ? { opacity: 1, y: 0 } : {}} transition={{ duration: 0.35, ease: EASE, delay: reduce ? 0 : 0.5 + i * 0.07 }}>
                <dt>{r.k}</dt>
                <dd className="ct-num">{r.v}</dd>
                <span>{r.sub}</span>
              </motion.div>
            ))}
          </dl>

          {holistic && (
            <div className="dotw-breakdown" aria-label="Performance breakdown">
              <div className="dotw-breakdown-head">
                <span className="ct-eyebrow">Performance breakdown</span>
                <span className="dotw-total ct-num"><b>{award.score.toFixed(1)}</b>/100</span>
              </div>
              <ul>
                {parts.map((p, i) => (
                  <li key={p.key} className={p.pts > 0 ? '' : 'is-zero'}>
                    <span className="dotw-part-label">{p.label}</span>
                    <span className="dotw-bar" aria-hidden>
                      <motion.span
                        initial={reduce ? false : { scaleX: 0 }}
                        animate={stage === 'open' ? { scaleX: p.max ? p.pts / p.max : 0 } : { scaleX: 0 }}
                        transition={{ duration: reduce ? 0 : 0.6, ease: EASE, delay: reduce ? 0 : 0.6 + i * 0.06 }}
                      />
                    </span>
                    <span className="dotw-part-pts ct-num">{p.pts.toFixed(1)}<em>/{p.max}</em></span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="dotw-boost">
            <TrendingUp size={16} />
            <span>
              <strong>+{award.boost} OVR</strong> for {nextRoundName ? `the ${nextRoundName}` : `round ${award.appliesTo.round}${award.appliesTo.season !== award.season ? ` of season ${award.appliesTo.season}` : ''}`}
              {award.baseOvr != null && <> · {award.baseOvr} → {award.baseOvr + award.boost}</>}
            </span>
            <em>Temporary. Applies in practice, qualifying, sprint and race, then expires.{award.boost < 2 ? ' A stronger boost the driver holds counts instead; boosts never add up.' : ''}</em>
          </div>
          {award.development && (
            <div className="dotw-boost">
              <TrendingUp size={16} />
              <span><strong>{award.development.mult}× development</strong> for the next {award.development.rounds} Grands Prix</span>
              <em>Race growth only, within the season cap. Three of these awards in one season add +1 potential at season end.</em>
            </div>
          )}

          {award.runnersUp?.length > 0 && (
            <div className="dotw-runners">
              <span className="ct-eyebrow">Runners-up</span>
              <ul>
                {award.runnersUp.map((r: any) => (
                  <li key={r.name}><b>{r.name}</b><span>{pos(r.gridPos)} → {pos(r.finishPos)} (exp. {pos(r.expectedPos)})</span><em className="ct-num">{r.score.toFixed(1)}</em></li>
                ))}
              </ul>
            </div>
          )}
        </motion.div>
      </div>
    </section>
  );
}
