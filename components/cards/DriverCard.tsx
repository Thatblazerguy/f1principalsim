import React, { useLayoutEffect, useRef, useState } from 'react';
import { motion, useMotionValue, useReducedMotion, useSpring, useTransform } from 'framer-motion';
import { Check, Crown, Maximize2 } from 'lucide-react';
import { RARITY_INFO, type CardModel } from './driverCardModel.ts';
import { offlineFlag } from '../../data/offlineAssets.js';
import './cardBase.css';
import './driverCards.css';
import './editions.css';
import '../ratings/ratings.css';

type DriverCardProps = {
  model: CardModel;
  headshot: string;
  selected?: boolean;
  locked?: boolean;
  seat?: number;
  /** Omit for a display-only card (e.g. the expanded profile). */
  onSelect?: () => void;
  onInspect?: () => void;
  maxTilt?: number;
  /** Small status ribbon at the bottom-left, e.g. availability or "Over budget". */
  badge?: { label: string; tone?: 'pos' | 'mid' | 'neg' | 'neutral' } | null;
  /** Accessible label override for the select hit area. */
  label?: string;
};

export function Flag({ code, country, width }: { code: string; country?: string | null; width?: number }) {
  const [failed, setFailed] = useState(false);
  if (!/^[A-Z]{2}$/.test(code) || failed) {
    return <span className="dc-small" style={{ color: 'var(--dc-ink-soft)' }}>{code}</span>;
  }
  return (
    <img
      className="dc-flag"
      style={width ? { width } : undefined}
      src={offlineFlag(code) || `https://flagcdn.com/w80/${code.toLowerCase()}.png`}
      alt={country ?? code}
      title={country ?? code}
      loading="lazy"
      onError={() => setFailed(true)}
    />
  );
}

/**
 * A collectible driver card. Tilts toward the pointer, the portrait drifts a
 * little further than the frame (layered depth), and light/foil layers follow
 * the pointer through CSS variables. All motion is transform or opacity.
 */
/**
 * One line of the name plate, shrunk to fit the plate width. Sizes are in
 * container units (cqw), so the measured ratio holds at every card size: it is
 * measured once per text (after web fonts load) rather than on every resize.
 */
export function FitLine({ text, max, className, style, unit = 'cqw' }: { text: string; max: number; className: string; style?: React.CSSProperties; unit?: 'cqw' | 'px' }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [size, setSize] = useState(max);
  useLayoutEffect(() => {
    let live = true;
    const fit = () => {
      const el = ref.current;
      if (!el || !live) return;
      const prev = el.style.fontSize;
      el.style.fontSize = `${max}${unit}`;
      // scrollWidth/clientWidth ignore CSS transforms (tilt, flip), unlike getBoundingClientRect
      const textW = el.scrollWidth;
      const boxW = el.clientWidth;
      el.style.fontSize = prev;
      if (!boxW) return; // not laid out (hidden); keep the current size
      setSize(textW > boxW ? (max * boxW) / textW * 0.97 : max);
    };
    fit();
    document.fonts?.ready.then(fit);
    return () => { live = false; };
  }, [text, max, unit]);
  return <span ref={ref} className={`${className} block w-full whitespace-nowrap`} style={{ ...style, fontSize: `${size.toFixed(2)}${unit}` }}>{text}</span>;
}

const BOOST_LABEL: Record<string, string> = { dotw: 'Driver of the Week', ydotw: 'Young Driver of the Week', dotm: 'Driver of the Month' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Short "when" under the edition banner: S1 · R5, S1 · Jun, Season 1. */
function editionSub(a: any) {
  if (a.type === 'dotm') return `S${a.season} · ${MONTHS[Number(String(a.month || '').split('-')[1]) - 1] ?? ''}`;
  if (a.round == null) return `Season ${a.season}`;
  return `S${a.season} · R${a.round}`;
}

export function DriverCard({ model: m, headshot, selected = false, locked = false, seat, onSelect, onInspect, maxTilt = 9, badge, label }: DriverCardProps) {
  const reduce = useReducedMotion();
  const ref = useRef<HTMLDivElement>(null);
  const raf = useRef(0);
  const [hover, setHover] = useState(false);

  const px = useMotionValue(0.5);
  const py = useMotionValue(0.5);
  const spring = { stiffness: 200, damping: 22, mass: 0.6 };
  const rotateY = useSpring(useTransform(px, [0, 1], [-maxTilt, maxTilt]), spring);
  const rotateX = useSpring(useTransform(py, [0, 1], [maxTilt * 0.8, -maxTilt * 0.8]), spring);
  const imgX = useSpring(useTransform(px, [0, 1], [-7, 7]), spring);
  const imgY = useSpring(useTransform(py, [0, 1], [-4, 4]), spring);
  const imgScale = useSpring(hover && !locked ? 1.06 : 1, spring);

  const setLight = (x: number, y: number) => {
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(() => {
      ref.current?.style.setProperty('--mx', String(Math.round(x * 100)));
      ref.current?.style.setProperty('--my', String(Math.round(y * 100)));
    });
  };

  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (reduce || e.pointerType !== 'mouse') return;
    const r = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    const y = (e.clientY - r.top) / r.height;
    px.set(x); py.set(y); setLight(x, y);
  };
  const onLeave = () => { setHover(false); px.set(0.5); py.set(0.5); setLight(0.5, 0.5); };

  const rarity = RARITY_INFO[m.rarity];

  return (
    <motion.div
      ref={ref}
      data-rarity={m.rarity}
      className={`dc-scope dc-wrap ${selected ? 'is-selected' : ''} ${locked ? 'is-locked' : ''} ${hover ? 'is-hover' : ''}`}
      style={{
        rotateX: reduce ? 0 : rotateX,
        rotateY: reduce ? 0 : rotateY,
        transformPerspective: 900,
        ['--dc-team' as string]: m.color,
      }}
      onPointerEnter={() => setHover(true)}
      onPointerMove={onMove}
      onPointerLeave={onLeave}
      initial={false}
      animate={{ y: selected ? -12 : 0, scale: selected ? [1, 1.07, 1.035] : 1 }}
      whileHover={locked || reduce ? undefined : { y: selected ? -16 : -8 }}
      transition={{ type: 'spring', stiffness: 300, damping: 24, scale: { duration: 0.45, ease: [0.22, 1, 0.36, 1] } }}
    >
      <span className="dc-shadow" aria-hidden />
      <span className="dc-glow" aria-hidden><span /></span>

      <span className="dc-layer dc-metal" aria-hidden />
      <span className="dc-layer dc-sel-rim" aria-hidden />
      <span className="dc-layer dc-gap" aria-hidden />
      <span className="dc-layer dc-line" aria-hidden />
      <span className={`dc-layer dc-face ${m.edition ? 'has-ed' : ''}`} aria-hidden={onSelect ? true : undefined}>
        <span className="dc-pattern" />
        <span className="dc-team-wash" />
        {/* Race number sits behind the photo so it never crosses the face */}
        {m.number && <span className="dc-content dc-back" aria-hidden><span className="dc-ghost-num">{m.number}</span></span>}

        <motion.span className="dc-portrait" style={{ x: imgX, y: imgY, scale: imgScale }}>
          <img src={headshot} alt="" loading="lazy" draggable={false} />
        </motion.span>

        <span className="dc-content">
          {m.edition && (
            <span className={`dc-dotw-banner dc-ed-banner is-${m.edition.id}`}>
              {m.edition.id === 'champion' && <Crown className="dc-ed-crown" aria-hidden />}
              <span>{m.edition.award}</span>
              {m.award && <em>{editionSub(m.award)}</em>}
            </span>
          )}

          {/* Left rail: rating, role, nationality, constructor, number */}
          <span className="dc-rail">
            <span className="dc-ovr">{m.ovrText}</span>
            {(m.boost > 0 || m.formMod !== 0) && (
              <span className="dc-boost" title={`Base ${m.baseOvr}${m.formMod ? ` ${m.formMod > 0 ? '+' : ''}${m.formMod} ${m.form?.label ?? ''} form` : ''}${m.boost ? ` + ${m.boost} ${BOOST_LABEL[m.boostType ?? 'dotw'] ?? 'award'} boost` : ''} (temporary)`}>
                <span className="dc-boost-base">{m.baseOvr}</span>{m.formMod + m.boost > 0 ? '+' : ''}{m.formMod + m.boost}
              </span>
            )}
            {m.form && m.form.id !== 'neutral' && <span className={`dc-form rt-form is-${m.form.id}`}>{m.form.label}</span>}
            <span className="dc-role">{m.role}</span>
            <span className="my-[1.5cqw] block h-px w-[9cqw] bg-[var(--dc-rule)]" />
            {m.nationality && <Flag code={m.nationality.code} country={m.nationality.country} />}
            <span className="mt-[1.2cqw] flex items-center gap-[1cqw]">
              <span className="block h-[5cqw] w-[1.1cqw] min-w-[2px] rounded-full" style={{ background: m.color }} />
              <span className="dc-role">{m.code}</span>
            </span>
            {m.number && <span className="dc-role mt-[0.6cqw]" style={{ color: 'var(--dc-ink-soft)' }}>#{m.number}</span>}
          </span>

          {/* Name plate */}
          <span className="absolute inset-x-[4.5%] top-[55.2%] z-[2] flex flex-col items-center text-center" title={m.name}>
            {m.first && <FitLine className="dc-first" max={4.4} text={m.first} />}
            <FitLine className="dc-name uppercase" max={7.6} text={m.last} />
            <FitLine className="dc-small mt-[0.8cqw]" max={4.6} text={m.team} style={{ color: 'var(--dc-ink-soft)' }} />
          </span>

          <span className="dc-rule absolute inset-x-[12%] top-[72%]" />

          {/* Attributes */}
          <span className="absolute inset-x-[12%] top-[74.5%] grid grid-cols-3 gap-x-[2cqw] gap-y-[1.6cqw]">
            {m.stats.map(s => (
              <span key={s.key} className="flex items-baseline justify-center gap-[1.4cqw]" title={s.range ? `${s.label}: scouted ${s.range[0]}–${s.range[1]}` : s.value == null ? `${s.label}: not scouted` : s.label}>
                <span className="dc-stat-val" style={s.value == null || s.range ? { color: 'var(--dc-ink-soft)' } : undefined}>{s.value == null ? '??' : `${s.range ? '~' : ''}${s.value}`}</span>
                <span className="dc-stat-key">{s.short}</span>
              </span>
            ))}
          </span>

          {/* Fee + rarity at the point */}
          <span className="absolute inset-x-0 top-[88%] flex flex-col items-center">
            <span className="dc-small uppercase tracking-[0.18em]" style={{ color: 'var(--dc-ink-soft)', fontSize: 'max(7px, 3.8cqw)' }}>{rarity.label}</span>
            {m.fee != null && <span className="dc-fee mt-[0.4cqw]">{m.feeLabel ? <span className="dc-fee-label">{m.feeLabel} </span> : null}${Number.isInteger(m.fee) ? m.fee : m.fee.toFixed(1)}M</span>}
          </span>
        </span>

        <span className="dc-foil" />
        <span className="dc-sheen" />
        <span className="dc-glare" />
      </span>

      {onSelect && (
        <button
          type="button"
          role="checkbox"
          aria-checked={selected}
          disabled={locked}
          className="dc-hit"
          onClick={onSelect}
          aria-label={label ?? `${m.name}, ${rarity.label} card, overall ${m.ovrText}${m.boost ? ` including a ${m.boost} point boost` : ''}, ${m.team}${m.fee != null ? `, fee $${m.fee} million` : ''}${selected ? `, signed to seat ${seat}` : ''}${locked ? ', both seats filled' : ''}`}
        />
      )}
      {onInspect && (
        <button type="button" className="dc-inspect" onClick={onInspect} aria-label={`Inspect ${m.name}`} title="Inspect card">
          <Maximize2 size={13} strokeWidth={2.2} />
        </button>
      )}

      {badge && <span className={`dc-badge is-${badge.tone || 'neutral'}`}>{badge.label}</span>}
      {selected && (
        <motion.span
          className="dc-selected-tag"
          initial={{ opacity: 0, y: -6, scale: 0.85 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ type: 'spring', stiffness: 460, damping: 24, delay: 0.08 }}
        >
          <Check size={11} strokeWidth={3} /> SELECTED{seat ? ` · SEAT ${seat}` : ''}
        </motion.span>
      )}
    </motion.div>
  );
}
