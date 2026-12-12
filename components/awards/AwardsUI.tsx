import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { CalendarDays, TrendingUp, X } from 'lucide-react';
import { useDialogFocus } from '../useDialogFocus.ts';
import { getDriverHeadshotUrl } from '../../data/drivers.js';
import { awardTypeOf } from '../../game/driverOfTheWeek.js';
import {
  awardDef, awardWhen, awardRewardLine, driverAwardList, isAwardActive, featuredAward,
  pendingAnnouncements, dismissAnnouncement, subscribeAwards, COMPONENT_LABELS,
} from '../../game/awards/index.js';
import { DriverCard } from '../cards/DriverCard.tsx';
import { RARITY_INFO, RARITY_SPOT, editionOf } from '../cards/driverCardModel.ts';
import { awardCardModel } from '../cards/DriverOfTheWeekReveal.tsx';
import '../cards/cardBase.css';
import '../cards/driverCards.css';
import '../cards/dotw.css';
import './awards.css';
import { AwardsNight } from './AwardsNight.tsx';

const EASE = [0.22, 1, 0.36, 1] as const;
const P = (n: any) => (n == null ? '–' : `P${Math.round(n)}`);

/** Points-out-of-100 bars for a monthly or season award (weights stored with the award). */
export function AwardBreakdown({ award, reduce = false }: { award: any; reduce?: boolean }) {
  const weights = award.weights || {};
  const rows = Object.keys(weights).map((k) => ({ k, label: (COMPONENT_LABELS as any)[k] || k, pts: award.breakdown?.[k] ?? 0, max: Math.round(weights[k] * 100) }));
  if (!rows.length) return null;
  return (
    <div className="aw-breakdown" aria-label="Score breakdown">
      <div className="aw-breakdown-head">
        <span className="ct-eyebrow">Why they won</span>
        {Number.isFinite(award.score) && <span className="ct-num"><b>{award.score.toFixed(1)}</b>/100{award.penalty ? <em> after −{award.penalty} penalties</em> : null}</span>}
      </div>
      <ul>
        {rows.map((r, i) => (
          <li key={r.k} className={r.pts > 0 ? '' : 'is-zero'}>
            <span>{r.label}</span>
            <span className="aw-bar" aria-hidden><motion.span initial={reduce ? false : { scaleX: 0 }} animate={{ scaleX: r.max ? r.pts / r.max : 0 }} transition={{ duration: reduce ? 0 : 0.6, ease: EASE, delay: reduce ? 0 : 0.25 + i * 0.05 }} /></span>
            <span className="ct-num">{r.pts.toFixed(1)}<em>/{r.max}</em></span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ─── Driver profile: special card collection ────────────────────────────────

/**
 * Every edition a driver has earned, newest first. Each tile is the driver's
 * card dressed as that edition with the OVR they had when they earned it.
 * Clicking one shows it large in the profile (onInspect).
 */
export function SpecialCardsGallery({ appState, driverName, inspectId, onInspect }: { appState: any; driverName: string; inspectId?: string | null; onInspect: (award: any | null) => void }) {
  const list = driverAwardList(appState, driverName);
  const featured = featuredAward(appState, driverName);
  if (!list.length) return <p className="mt-2 text-[12px] text-[var(--ct-faint)]">No special cards yet. Awards earn editions: Driver of the Week, Young Driver of the Week, Driver of the Month and the season awards.</p>;
  const counts = list.reduce((m: Record<string, number>, a: any) => ((m[awardTypeOf(a)] = (m[awardTypeOf(a)] || 0) + 1), m), {});
  return (
    <div>
      <p className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-[var(--ct-muted)]">
        {Object.entries(counts).map(([t, n]) => <span key={t}>{awardDef(t)?.name} ×{n as number}</span>)}
      </p>
      <ul className="aw-gallery mt-3">
        {list.map((a: any) => {
          const { driver, model } = awardCardModel(appState, a);
          const active = isAwardActive(appState, a);
          const ed = editionOf(a);
          const on = inspectId === a.id;
          return (
            <li key={a.id}>
              <button type="button" className={`aw-tile ${on ? 'is-on' : ''}`} onClick={() => onInspect(on ? null : a)} aria-pressed={on}
                aria-label={`${RARITY_INFO[ed ?? 'standard'].label} card, ${awardDef(awardTypeOf(a))?.name}, ${awardWhen(a)}${active ? ', active' : ''}`}>
                <span className="aw-tile-card"><DriverCard model={model} headshot={getDriverHeadshotUrl(driver)} maxTilt={6} /></span>
                <span className="aw-tile-meta">
                  <b>{awardDef(awardTypeOf(a))?.name}</b>
                  <span>{awardWhen(a)}</span>
                  <span className="ct-num">{a.baseOvr != null ? `OVR ${a.baseOvr} when earned` : ''}</span>
                  <span className="aw-reward">{awardRewardLine(a)}</span>
                  {active && <em className="aw-live">Active</em>}
                  {featured?.id === a.id && <em className="aw-feat">Main card</em>}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// ─── Driver of the Month announcement ───────────────────────────────────────

/**
 * Pop-up host for awards that need an announcement (Driver of the Month).
 * Mounted once in the hub layout: shows whatever is pending in the save and
 * picks up new awards as days are simulated.
 */
export function AwardAnnouncementHost({ appState, onDismissed }: { appState: any; onDismissed?: () => void }) {
  const [, setTick] = useState(0);
  useEffect(() => { const off = subscribeAwards(() => setTick((t) => t + 1)); return () => { off(); }; }, []);
  const next = pendingAnnouncements(appState)[0] || null;
  const close = () => {
    if (!next) return;
    dismissAnnouncement(appState, next.id);
    setTick((t) => t + 1);
    onDismissed?.();
  };
  return createPortal(<AnimatePresence>{next && <MonthDialog key={next.id} appState={appState} award={next} onClose={close} />}</AnimatePresence>, document.body);
}

function MonthDialog({ appState, award, onClose }: { appState: any; award: any; onClose: () => void }) {
  const panel = useRef<HTMLDivElement>(null);
  const reduce = !!useReducedMotion();
  useDialogFocus(true, panel, onClose);
  const { driver, model } = awardCardModel(appState, award);
  const s = award.stats || {};
  return (
    <motion.div className="dc-scope dc-modal-backdrop flex items-start justify-center overflow-y-auto p-4 sm:items-center sm:p-8"
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <motion.div ref={panel} role="dialog" aria-modal="true" aria-labelledby="dotm-title"
        className="ct-panel aw-dialog relative grid w-full max-w-[920px] gap-8 p-6 sm:p-8 md:grid-cols-[260px_minmax(0,1fr)]"
        style={{ ['--dc-spot' as string]: RARITY_SPOT.dotm }}
        initial={{ opacity: 0, y: 24, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 12 }} transition={{ duration: 0.45, ease: EASE }}>
        <button type="button" onClick={onClose} aria-label="Close" className="aw-close"><X size={16} /></button>
        <motion.div initial={reduce ? false : { rotateY: 90, opacity: 0 }} animate={{ rotateY: 0, opacity: 1 }} transition={{ duration: 0.7, ease: EASE, delay: 0.15 }} style={{ transformPerspective: 1000 }} className="mx-auto w-full max-w-[240px]">
          <DriverCard model={model} headshot={getDriverHeadshotUrl(driver)} maxTilt={10} />
        </motion.div>
        <div className="flex min-w-0 flex-col gap-4">
          <p className="ct-eyebrow flex items-center gap-1.5" style={{ color: '#ffb48a' }}><CalendarDays size={12} /> {award.announcedLabel} · Season {award.season}</p>
          <h2 id="dotm-title" className="ct-wide text-[clamp(20px,2.4vw,30px)] uppercase leading-none">Driver of the month</h2>
          <p className="text-[15px] text-white">{award.driver} <span className="text-[var(--ct-muted)]">· {award.team} · {award.monthLabel}</span></p>
          {award.reasons?.length > 0 && <p className="text-[13px] text-[var(--ct-muted)]">Built on {award.reasons.join(', ').toLowerCase()}.</p>}
          <dl className="aw-figs">
            {[['Grands Prix', `${s.starts}/${award.rounds?.length}`], ['Points', `${s.points}`], ['Expected pts', `${s.expectedPoints}`], ['Avg finish', P(s.avgFinish)], ['Avg grid', P(s.avgGrid)], ['DNFs', `${s.dnfs ?? 0}`]].map(([k, v]) => (
              <div key={k}><dt>{k}</dt><dd className="ct-num">{v}</dd></div>
            ))}
          </dl>
          {award.races?.length > 0 && (
            <ul className="aw-races">
              {award.races.map((r: any) => <li key={r.round}><span>R{r.round} {r.name}</span><span className="ct-num">{P(r.gridPos)} → {P(r.finishPos)} · {r.points} pts</span></li>)}
            </ul>
          )}
          <AwardBreakdown award={award} reduce={reduce} />
          <div className="dotw-boost !mt-0">
            <TrendingUp size={16} />
            <span><strong>+{award.boost} OVR</strong> for every race weekend in {award.announcedLabel}</span>
            <em>Temporary; expires when {award.announcedLabel} ends. A stronger award boost counts instead of it, never on top.</em>
          </div>
          {award.runnersUp?.length > 0 && <p className="text-[12px] text-[var(--ct-faint)]">Runners-up: {award.runnersUp.map((r: any) => `${r.name} (${r.score.toFixed(1)})`).join(', ')}</p>}
          <button type="button" className="aw-primary self-start" onClick={onClose}>Continue</button>
        </div>
      </motion.div>
    </motion.div>
  );
}

// ─── Season awards ceremony ─────────────────────────────────────────────────

/**
 * End-of-season awards night: Future Star, Driver of the Year, then the World
 * Champion as the biggest reveal, on the 3D stage (components/awards/AwardsNight.tsx).
 * Shown once per season automatically; can be replayed from the season report.
 */
export function SeasonAwardsCeremony({ appState, season, onDone }: { appState: any; season: number; onDone: () => void }) {
  return <AwardsNight appState={appState} season={season} onDone={onDone} />;
}
