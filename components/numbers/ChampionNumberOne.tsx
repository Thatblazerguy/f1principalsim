import React, { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Crown, ArrowRight } from 'lucide-react';
import { pendingChampionDecision, decideChampionNumber, markChampionSeen, numberStore } from '../../game/driverNumbers.js';
import { getDriverHeadshotUrl } from '../../data/drivers.js';
import { usePrefersReducedMotion } from '../driverToolsMotion.ts';
import './numbers.css';

/*
 * End of season: the drivers' champion decides whether to race as #1 next
 * year. The player's champion chooses here (once, saved); an AI champion's
 * choice was made by game/driverNumbers.js and is revealed here once.
 */

const EASE = [0.22, 1, 0.36, 1] as const;

export function ChampionNumberOne({ appState, onDone }: { appState: any; onDone: () => void }) {
  const reduced = usePrefersReducedMotion();
  const [rec] = useState<any>(() => pendingChampionDecision(appState) || numberStore(appState).champion);
  const [choice, setChoice] = useState<'claim' | 'keep' | null>(rec?.isPlayer ? rec.decision : rec?.decision ?? null);
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { if (!rec) onDone(); }, [rec]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!rec) return null;

  const next = (rec.season || 1) + 1;
  const own = rec.permanentNumber;
  const last = rec.driver.split(' ').slice(-1)[0];
  const claimNote = own
    ? `The champion's number goes on the car for the title defence. #${own} is held for ${last} and comes back if the title goes elsewhere.`
    : "The champion's number goes on the car for the title defence.";
  const decided = Boolean(choice);
  const shown = choice === 'keep' ? (own ?? '–') : 1;

  const choose = (c: 'claim' | 'keep') => {
    const res = decideChampionNumber(appState, c);
    if (!res.ok) { setError(res.error || 'That choice could not be saved.'); return; }
    setChoice(c);
  };
  const finish = () => {
    markChampionSeen(appState);
    setLeaving(true);
    window.setTimeout(onDone, reduced ? 0 : 520);
  };

  const t = (delay = 0, y = 14) => (reduced
    ? { initial: false as const, animate: { opacity: 1 } }
    : { initial: { opacity: 0, y }, animate: { opacity: 1, y: 0 }, transition: { duration: 0.6, ease: EASE, delay } });

  return (
    <motion.section className="n1-root" aria-labelledby="n1-title"
      initial={reduced ? false : { opacity: 0 }} animate={{ opacity: leaving ? 0 : 1, scale: leaving && !reduced ? 1.02 : 1 }}
      transition={{ duration: leaving ? 0.5 : 0.7, ease: EASE }}>
      <div className="n1-stage" aria-hidden>
        <motion.span className="n1-ring" initial={reduced ? false : { scale: 0.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ duration: 1.2, ease: EASE, delay: 0.2 }} />
        <AnimatePresence mode="wait" initial={false}>
          <motion.div key={String(shown)} style={{ position: 'relative', display: 'grid', placeItems: 'center' }}
            initial={reduced ? false : { opacity: 0, y: 30, filter: 'blur(8px)' }} animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
            exit={reduced ? undefined : { opacity: 0, y: -20, filter: 'blur(6px)' }} transition={{ duration: 0.8, ease: EASE }}>
            <span className="n1-num-ghost">{shown}</span>
            <span className="n1-num">{shown}</span>
          </motion.div>
        </AnimatePresence>
      </div>

      <div className="n1-copy">
        <motion.p className="n1-kicker" {...t(0.1)}><Crown size={13} strokeWidth={1.6} />World Champion · Season {rec.season}</motion.p>
        <motion.div className="n1-driver" {...t(0.2)}>
          <img src={getDriverHeadshotUrl(rec.driver)} alt="" />
          <div>
            <h1 id="n1-title">{rec.driver}</h1>
            <span>{rec.team || 'Drivers’ Champion'}{own ? ` · #${own}` : ''}</span>
          </div>
        </motion.div>

        <motion.p className="n1-q" {...t(0.32)}>The Number 1 belongs to the World Champion. {rec.isPlayer ? 'Will you claim it?' : `Will ${last} claim it?`}</motion.p>

        <AnimatePresence mode="wait" initial={false}>
          {rec.isPlayer && !decided ? (
            <motion.div key="choose" className="n1-choices" {...t(0.42)} exit={reduced ? undefined : { opacity: 0, y: -8 }}>
              <button type="button" className="n1-choice is-claim" onClick={() => choose('claim')}>
                <span className="n1-chip">1</span>
                <span><b>Claim Number 1</b><em>Race as #1 in Season {next}.{own ? ` #${own} stays reserved for ${last}.` : ''}</em></span>
              </button>
              <button type="button" className="n1-choice" onClick={() => choose('keep')}>
                <span className={`n1-chip${own && own >= 10 ? ' is-2d' : ''}`}>{own ?? '–'}</span>
                <span><b>Keep My Number</b><em>{own ? `Stay on #${own}.` : 'Keep a personal number.'} Number 1 stays unused next season.</em></span>
              </button>
            </motion.div>
          ) : (
            <motion.div key="verdict" className="n1-verdict" {...t(rec.isPlayer ? 0 : 0.42)}>
              <b>{choice === 'claim' ? `${rec.driver} will race as #1 in Season ${next}.` : `${rec.driver} keeps ${own ? `#${own}` : 'their number'}.`}</b>
              <p>{rec.isPlayer
                ? (choice === 'claim' ? claimNote : 'Number 1 will not be used next season.')
                : rec.reason}</p>
            </motion.div>
          )}
        </AnimatePresence>
        {error && <p className="n1-fine" role="alert">{error}</p>}

        {(decided || !rec.isPlayer) && (
          <motion.button type="button" className="n1-go" onClick={finish} {...t(0.15, 6)}>
            Continue to Season {rec.season} report<ArrowRight size={15} strokeWidth={1.8} />
          </motion.button>
        )}
        {rec.isPlayer && !decided && <p className="n1-fine">This choice is final and is saved with your career.</p>}
      </div>
    </motion.section>
  );
}
