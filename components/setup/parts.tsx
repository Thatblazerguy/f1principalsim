import React, { useCallback, useEffect } from 'react';
import {
  motion, useMotionTemplate, useMotionValue, useReducedMotion, useSpring, useTransform,
} from 'framer-motion';
import { Check } from 'lucide-react';
import { AnimatedNumber } from '../ui/motion.tsx';

export const EASE = [0.22, 1, 0.36, 1] as const;

// ─── TiltCard ────────────────────────────────────────────────────────────────
// A selectable surface with restrained 3D: it tilts toward the pointer (mouse
// only), lifts on hover, and sits raised with a coloured cast shadow when
// selected. Tilt and lift are transforms only; the shadow is its own layer
// whose opacity changes, so nothing repaints per frame.

type TiltCardProps = {
  selected: boolean;
  disabled?: boolean;
  onSelect: () => void;
  maxTilt?: number;
  lift?: number;
  glow?: string;
  className?: string;
  faceClassName?: string;
  label: string;
  role?: 'radio' | 'checkbox';
  children: React.ReactNode;
};

export function TiltCard({
  selected, disabled = false, onSelect, maxTilt = 5, lift = 6, glow,
  className = '', faceClassName = '', label, role = 'radio', children,
}: TiltCardProps) {
  const reduce = useReducedMotion();
  const px = useMotionValue(0.5);
  const py = useMotionValue(0.5);
  const spring = { stiffness: 260, damping: 26, mass: 0.6 };
  const rotateY = useSpring(useTransform(px, [0, 1], [-maxTilt, maxTilt]), spring);
  const rotateX = useSpring(useTransform(py, [0, 1], [maxTilt, -maxTilt]), spring);
  const gx = useTransform(px, v => v * 100);
  const gy = useTransform(py, v => v * 100);
  const glare = useMotionTemplate`radial-gradient(320px circle at ${gx}% ${gy}%, rgba(255,255,255,0.07), transparent 60%)`;

  const onMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (reduce || disabled || e.pointerType !== 'mouse') return;
    const r = e.currentTarget.getBoundingClientRect();
    px.set((e.clientX - r.left) / r.width);
    py.set((e.clientY - r.top) / r.height);
  };
  const onLeave = () => { px.set(0.5); py.set(0.5); };

  return (
    <motion.button
      type="button"
      role={role}
      aria-checked={selected}
      aria-label={label}
      disabled={disabled}
      onClick={onSelect}
      onPointerMove={onMove}
      onPointerLeave={onLeave}
      className={`ct-card ${selected ? 'is-selected' : ''} ${className}`}
      style={{
        rotateX: reduce ? 0 : rotateX,
        rotateY: reduce ? 0 : rotateY,
        transformPerspective: 1000,
        ...(glow ? { ['--ct-glow' as string]: glow } : {}),
      }}
      initial={false}
      animate={{ y: selected ? -lift : 0, scale: selected ? 1.01 : 1 }}
      whileHover={disabled || reduce ? undefined : { y: selected ? -lift - 2 : -3 }}
      whileTap={disabled ? undefined : { scale: 0.985 }}
      transition={{ type: 'spring', stiffness: 320, damping: 28 }}
    >
      <span className="ct-card-shadow" aria-hidden />
      <span className={`ct-card-face ${faceClassName}`}>
        {!reduce && <motion.span className="ct-card-glare" style={{ background: glare }} aria-hidden />}
        <span className="ct-card-reflection" aria-hidden />
        {children}
      </span>
    </motion.button>
  );
}

// ─── Selected tick ───────────────────────────────────────────────────────────
export function SelectedTick({ show, label = 'Selected' }: { show: boolean; label?: string }) {
  return (
    <motion.span
      initial={false}
      animate={{ opacity: show ? 1 : 0, scale: show ? 1 : 0.6 }}
      transition={{ type: 'spring', stiffness: 420, damping: 24 }}
      className="ct-check"
      aria-hidden={!show}
      title={show ? label : undefined}
    >
      <Check size={13} strokeWidth={3} />
    </motion.span>
  );
}

// ─── Money ───────────────────────────────────────────────────────────────────
export const formatMoney = (v: number, opts: { sign?: boolean } = {}) => {
  const n = Math.round(v);
  const abs = Math.abs(n);
  if (n < 0) return `−$${abs}M`;
  return `${opts.sign && n > 0 ? '+' : ''}$${abs}M`;
};

export function Money({ value, className = '', style, negative = false }: { value: number; className?: string; style?: React.CSSProperties; negative?: boolean }) {
  const fmt = useCallback((v: number) => (negative ? (Math.round(v) === 0 ? '$0M' : `−$${Math.abs(Math.round(v))}M`) : formatMoney(v)), [negative]);
  return <AnimatedNumber value={value} formatter={fmt} className={`ct-num ${className}`} style={style} />;
}

// ─── Rating gauge ────────────────────────────────────────────────────────────
// 270° arc. The scale runs 70–100, the range the tiers actually span, so the
// difference between an 80 and a 94 reads at a glance.
export function RatingGauge({ value, color, active, size = 76 }: { value: number; color: string; active: boolean; size?: number }) {
  const r = (size - 10) / 2;
  const c = 2 * Math.PI * r;
  const arc = c * 0.75;
  const pct = Math.max(0, Math.min(1, (value - 70) / 30));
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} style={{ transform: 'rotate(135deg)' }} aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="rgba(237,237,237,0.08)" strokeWidth={4} strokeDasharray={`${arc} ${c}`} strokeLinecap="round" />
        <motion.circle
          cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={4} strokeLinecap="round"
          strokeDasharray={`${arc} ${c}`}
          initial={{ strokeDashoffset: arc }}
          animate={{ strokeDashoffset: arc * (1 - pct) }}
          transition={{ duration: 1.1, ease: EASE, delay: 0.2 }}
          style={{ filter: active ? `drop-shadow(0 0 6px ${color})` : 'none', transition: 'filter 300ms' }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="ct-num text-[22px] leading-none">{value}</span>
        <span className="ct-eyebrow mt-1 !text-[8px]">OVR</span>
      </div>
    </div>
  );
}

// ─── Spec bar ────────────────────────────────────────────────────────────────
export function SpecBar({ label, value, color }: { label: string; value: number; color: string }) {
  const pct = Math.max(0, Math.min(100, ((value - 70) / 30) * 100));
  return (
    <div className="flex items-center gap-2">
      <span className="w-[62px] shrink-0 text-[10px] uppercase tracking-[0.12em] text-[var(--ct-muted)]">{label}</span>
      <span className="relative h-[3px] flex-1 overflow-hidden rounded-full bg-white/[0.07]">
        <motion.span
          className="absolute inset-y-0 left-0 rounded-full"
          style={{ background: color }}
          initial={{ width: 0 }}
          animate={{ width: `${pct}%` }}
          transition={{ duration: 0.9, ease: EASE, delay: 0.25 }}
        />
      </span>
      <span className="ct-num w-6 text-right text-[11px] text-[var(--ct-text)]">{value}</span>
    </div>
  );
}

// ─── Team badge ──────────────────────────────────────────────────────────────
export function initialsOf(name: string) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '—';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

export function TeamBadge({ name, color, size = 56 }: { name: string; color: string; size?: number }) {
  return (
    <motion.div
      className="relative shrink-0"
      style={{ width: size, height: size * 1.12 }}
      key={color}
      initial={{ rotateY: -90, opacity: 0 }}
      animate={{ rotateY: 0, opacity: 1 }}
      transition={{ duration: 0.5, ease: EASE }}
    >
      <svg viewBox="0 0 100 112" width="100%" height="100%" aria-hidden>
        <defs>
          <linearGradient id={`ctb-${color.slice(1)}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor={color} />
            <stop offset="1" stopColor="#0b0b0c" />
          </linearGradient>
        </defs>
        <path d="M50 2 L96 16 L92 70 Q86 96 50 110 Q14 96 8 70 L4 16 Z" fill={`url(#ctb-${color.slice(1)})`} stroke="rgba(255,255,255,0.35)" strokeWidth="1.5" />
        <path d="M50 10 L88 22 L85 68 Q80 90 50 102 Q20 90 15 68 L12 22 Z" fill="none" stroke="rgba(0,0,0,0.35)" strokeWidth="1" />
        <path d="M4 16 L50 2 L96 16 L94 30 L50 18 L6 30 Z" fill="rgba(255,255,255,0.14)" />
      </svg>
      <span
        className="ct-wide absolute inset-0 flex items-center justify-center pt-[6%] text-white"
        style={{ fontSize: size * 0.3, textShadow: '0 2px 6px rgba(0,0,0,0.6)' }}
      >
        {initialsOf(name)}
      </span>
    </motion.div>
  );
}

// ─── Blueprint car (background) ──────────────────────────────────────────────
// A technical side-elevation of a generic open-wheel car drawn in hairlines.
// It moves a few pixels against the pointer for parallax.
export function BlueprintBackdrop() {
  const reduce = useReducedMotion();
  const mx = useMotionValue(0);
  const my = useMotionValue(0);
  const sx = useSpring(mx, { stiffness: 40, damping: 18 });
  const sy = useSpring(my, { stiffness: 40, damping: 18 });
  const carX = useTransform(sx, v => v * -18);
  const carY = useTransform(sy, v => v * -10);
  const floorX = useTransform(sx, v => v * -8);

  useEffect(() => {
    if (reduce) return;
    const onMove = (e: PointerEvent) => {
      mx.set(e.clientX / window.innerWidth - 0.5);
      my.set(e.clientY / window.innerHeight - 0.5);
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => window.removeEventListener('pointermove', onMove);
  }, [reduce, mx, my]);

  const line = 'rgba(237,237,237,0.16)';
  const faint = 'rgba(237,237,237,0.07)';
  return (
    <div className="ct-stage" aria-hidden>
      <div className="ct-ambient ct-ambient--team" />
      <div className="ct-ambient ct-ambient--cool" />
      <motion.div className="ct-floor" style={{ x: floorX }} />
      <motion.svg className="ct-blueprint" viewBox="0 0 1200 320" fill="none" style={{ x: carX, y: carY }}>
        <g stroke={faint} strokeWidth="1" strokeDasharray="4 6">
          <line x1="0" y1="262" x2="1200" y2="262" />
          <line x1="250" y1="40" x2="250" y2="300" />
          <line x1="930" y1="40" x2="930" y2="300" />
        </g>
        <g stroke={faint} strokeWidth="1">
          <line x1="250" y1="30" x2="930" y2="30" />
          <line x1="250" y1="24" x2="250" y2="36" />
          <line x1="930" y1="24" x2="930" y2="36" />
        </g>
        <text x="560" y="22" fill="rgba(237,237,237,0.14)" fontSize="10" fontFamily="Formula1-Regular, sans-serif" letterSpacing="2">WHEELBASE 3600</text>
        <g stroke={line} strokeWidth="1.2" strokeLinejoin="round" strokeLinecap="round">
          {/* front wing */}
          <path d="M28 246 L176 246 L176 236 L60 232 L28 236 Z" />
          <path d="M40 232 L40 252 M170 228 L170 252" />
          {/* nose, chassis, cockpit, engine cover */}
          <path d="M72 232 C140 222 230 206 330 196 L470 182 L520 166 C540 160 560 158 580 158 L610 128 C640 112 690 106 720 112 L760 122 C820 140 900 168 1000 194 L1060 210 L1090 222" />
          {/* halo */}
          <path d="M520 166 C545 136 590 128 640 132 M600 160 L604 134" />
          {/* sidepod */}
          <path d="M560 222 C620 196 700 190 780 196 C850 202 900 216 960 230" />
          <path d="M610 206 L680 200" stroke={faint} />
          {/* floor */}
          <path d="M210 252 L1080 252 L1100 244" />
          {/* rear wing */}
          <path d="M1048 104 L1156 96 L1160 120 L1052 128 Z" />
          <path d="M1056 136 L1150 130 L1152 142 L1058 148 Z" />
          <path d="M1150 96 L1150 230 M1100 148 L1094 214" />
          {/* wheels */}
          <circle cx="250" cy="216" r="46" />
          <circle cx="250" cy="216" r="28" stroke={faint} />
          <circle cx="930" cy="212" r="50" />
          <circle cx="930" cy="212" r="30" stroke={faint} />
          {/* suspension */}
          <path d="M250 216 L380 190 M250 216 L370 214 M930 212 L830 182 M930 212 L840 214" stroke={faint} />
        </g>
        {/* specular sweep along the engine cover */}
        <path d="M612 126 C650 110 700 106 740 116" stroke="rgba(255,255,255,0.28)" strokeWidth="1.4" strokeLinecap="round" />
      </motion.svg>
      <div className="ct-vignette" />
      <div className="ct-grain" />
    </div>
  );
}
