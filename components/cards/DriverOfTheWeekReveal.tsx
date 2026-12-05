import React, { useEffect, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { Award, TrendingUp } from 'lucide-react';
import { getDriverHeadshotUrl } from '../../data/drivers.js';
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

/**
 * Post-race Driver of the Week presentation, shown at the top of the race
 * results. A sealed card charges up, flips to reveal the special edition, then
 * the numbers behind the award count in. ~1.6s end to end; instant with
 * reduced motion.
 */
export function DriverOfTheWeekReveal({ award, appState, nextRoundName }: { award: any; appState: any; nextRoundName?: string | null }) {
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
        <span>No Driver of the Week this round: nobody beat their expected result by enough to earn it.</span>
      </div>
    );
  }

  const { driver, model } = awardCardModel(appState, award);
  const delta = award.expectedPos != null ? award.expectedPos - award.finishPos : null;
  const rows = [
    { k: 'Started', v: pos(award.gridPos), sub: award.gridEstimated ? 'estimated' : 'grid' },
    { k: 'Expected', v: pos(award.expectedPos), sub: 'model' },
    { k: 'Finished', v: pos(award.finishPos), sub: delta != null ? `${delta > 0 ? '+' : ''}${Math.round(delta)} vs expected` : '' },
    { k: 'Score', v: award.score.toFixed(1), sub: 'performance' },
  ];

  return (
    <section className="dc-scope dotw-panel" aria-labelledby="dotw-title">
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
              <span className="dotw-back-mark">DOTW</span>
            </div>
          </motion.div>
        </div>

        <motion.div
          className="dotw-info"
          initial={reduce ? false : { opacity: 0, x: 16 }}
          animate={stage === 'open' ? { opacity: 1, x: 0 } : { opacity: 0, x: 16 }}
          transition={{ duration: 0.5, ease: EASE, delay: reduce ? 0 : 0.35 }}
        >
          <p className="ct-eyebrow" style={{ color: '#f7d774' }}>S{award.season} · Round {award.round} · {award.raceName}</p>
          <h2 id="dotw-title" className="ct-wide dotw-title">Driver of the week</h2>
          <p className="dotw-name">{award.driver} <span>· {award.team}</span></p>

          <dl className="dotw-figs">
            {rows.map((r, i) => (
              <motion.div key={r.k} initial={reduce ? false : { opacity: 0, y: 8 }} animate={stage === 'open' ? { opacity: 1, y: 0 } : {}} transition={{ duration: 0.35, ease: EASE, delay: reduce ? 0 : 0.5 + i * 0.07 }}>
                <dt>{r.k}</dt>
                <dd className="ct-num">{r.v}</dd>
                <span>{r.sub}</span>
              </motion.div>
            ))}
          </dl>

          <div className="dotw-boost">
            <TrendingUp size={16} />
            <span>
              <strong>+{award.boost} OVR</strong> for {nextRoundName ? `the ${nextRoundName}` : `round ${award.appliesTo.round}${award.appliesTo.season !== award.season ? ` of season ${award.appliesTo.season}` : ''}`}
              {award.baseOvr != null && <> · {award.baseOvr} → {award.baseOvr + award.boost}</>}
            </span>
            <em>Temporary. Applies in practice, qualifying, sprint and race, then expires.</em>
          </div>

          {award.runnersUp?.length > 0 && (
            <div className="dotw-runners">
              <span className="ct-eyebrow">Also in contention</span>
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
