import React, { useRef } from 'react';
import { motion } from 'framer-motion';
import { Check, X } from 'lucide-react';
import { useDialogFocus } from '../useDialogFocus.ts';
import { DriverCard, Flag } from '../cards/DriverCard.tsx';
import { RARITY_INFO, RARITY_SPOT, type CardModel } from '../cards/driverCardModel.ts';

type Props = {
  model: CardModel;
  headshot: string;
  selected: boolean;
  seat?: number;
  seatsFull: boolean;
  remainingBudget: number;
  onToggle: () => void;
  onClose: () => void;
};

const EASE = [0.22, 1, 0.36, 1] as const;

/** Inspect a card up close: large artwork, every attribute, and the signing action. */
export function DriverProfileModal({ model: m, headshot, selected, seat, seatsFull, remainingBudget, onToggle, onClose }: Props) {
  const panel = useRef<HTMLDivElement>(null);
  const action = useRef<HTMLButtonElement>(null);
  useDialogFocus(true, panel, onClose, action);

  const after = selected ? remainingBudget + m.fee : remainingBudget - m.fee;
  const blocked = !selected && seatsFull;
  const rarity = RARITY_INFO[m.rarity];

  return (
    <motion.div
      className="dc-modal-backdrop flex items-center justify-center overflow-y-auto p-4 sm:p-8"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.18 } }}
      onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <motion.div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby="dc-profile-name"
        className="ct-panel relative grid w-full max-w-[980px] gap-8 overflow-hidden p-6 sm:p-8 md:grid-cols-[minmax(0,340px)_minmax(0,1fr)] md:gap-10"
        style={{ ['--dc-spot' as string]: RARITY_SPOT[m.rarity] }}
        initial={{ opacity: 0, y: 24, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 12, scale: 0.98, transition: { duration: 0.16 } }}
        transition={{ duration: 0.45, ease: EASE }}
      >
        <span className="dc-modal-spot hidden md:block" aria-hidden />
        <button
          type="button"
          onClick={onClose}
          aria-label="Close profile"
          className="absolute right-4 top-4 z-10 inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-white/10 bg-black/40 text-[var(--ct-muted)] hover:text-white"
        >
          <X size={16} />
        </button>

        {/* Card */}
        <motion.div
          className="relative mx-auto w-full max-w-[300px] pt-3 md:max-w-none"
          initial={{ rotateY: -24, opacity: 0 }}
          animate={{ rotateY: 0, opacity: 1 }}
          transition={{ duration: 0.7, ease: EASE, delay: 0.05 }}
          style={{ transformPerspective: 1000 }}
        >
          <DriverCard model={m} headshot={headshot} selected={selected} seat={seat} maxTilt={12} />
        </motion.div>

        {/* Details */}
        <div className="relative flex min-w-0 flex-col">
          <span className="ct-eyebrow">{rarity.label} card · Driver profile</span>
          <h3 id="dc-profile-name" className="mt-3">
            {m.first && <span className="block text-[15px] text-[var(--ct-muted)]">{m.first}</span>}
            <span className="ct-wide block pr-10 text-[clamp(22px,2.6vw,34px)] uppercase leading-none [overflow-wrap:anywhere]">{m.last}</span>
          </h3>

          <div className="mt-5 grid grid-cols-2 gap-x-6 gap-y-3 text-[12px] sm:grid-cols-4">
            <Meta label="Base OVR"><span className="ct-num text-[22px] leading-none">{m.baseOvr}</span></Meta>
            {m.potential != null && <Meta label="Potential"><span className="ct-num text-[22px] leading-none">{m.potential}</span></Meta>}
            <Meta label="Nationality">
              <span className="flex items-center gap-2">
                {m.nationality ? <><Flag code={m.nationality.code} country={m.nationality.country} width={22} />{m.nationality.country ?? m.nationality.code}</> : '—'}
              </span>
            </Meta>
            <Meta label="Constructor">
              <span className="flex items-center gap-2"><span className="h-3 w-[3px] rounded-full" style={{ background: m.color }} />{m.team}</span>
            </Meta>
            <Meta label="Number"><span className="ct-num text-[16px]">{m.number ? `#${m.number}` : '—'}</span></Meta>
          </div>
          <p className="mt-3 text-[11px] text-[var(--ct-faint)]">{m.seat}{m.age ? ` · Age ${m.age}` : ''} · {rarity.blurb}</p>

          <div className="mt-6 border-t border-white/[0.07] pt-5">
            <span className="ct-eyebrow mb-4 block">Performance attributes</span>
            <ul className="grid gap-x-8 gap-y-3.5 sm:grid-cols-2">
              {m.stats.map((s, i) => (
                <li key={s.key}>
                  <div className="mb-1.5 flex items-baseline justify-between text-[12px]">
                    <span className="text-[var(--ct-muted)]">
                      {s.label}
                    </span>
                    <span className="ct-num text-[14px]">{s.value ?? '?'}</span>
                  </div>
                  <div className="dc-bar">
                    <motion.span
                      className="absolute inset-y-0 left-0 rounded-[2px]"
                      style={{ background: (s.value ?? 0) >= 93 ? 'var(--ct-green)' : (s.value ?? 0) >= 85 ? 'var(--ct-team)' : '#8e8e94' }}
                      initial={{ width: 0 }}
                      animate={{ width: `${s.value ?? 0}%` }}
                      transition={{ duration: 0.8, ease: EASE, delay: 0.15 + i * 0.05 }}
                    />
                  </div>
                </li>
              ))}
            </ul>
            <p className="mt-4 text-[10.5px] leading-relaxed text-[var(--ct-faint)]">
              Experience comes from career race starts. Base OVR is the game's weighted rating across all eight driving attributes (95 is the maximum). Potential is the projected ceiling; it moves with results each season, and form adds a temporary boost or penalty during the season. Card rarity is visual only.
            </p>
          </div>

          <div className="mt-auto flex flex-col gap-4 border-t border-white/[0.07] pt-5 sm:flex-row sm:items-end sm:justify-between">
            <div className="flex gap-8">
              <div>
                <span className="ct-eyebrow block !text-[9px]">Signing fee</span>
                <span className="ct-num mt-1 block text-[24px] leading-none">${m.fee}M</span>
              </div>
              <div>
                <span className="ct-eyebrow block !text-[9px]">{selected ? 'Budget if released' : 'Budget after signing'}</span>
                <span className="ct-num mt-1 block text-[24px] leading-none" style={{ color: after >= 0 ? 'var(--ct-green)' : 'var(--ct-neg)' }}>
                  {after < 0 ? `−$${Math.abs(after)}M` : `$${after}M`}
                </span>
              </div>
            </div>
            <div className="sm:w-[230px]">
              <button
                ref={action}
                type="button"
                className="ct-cta"
                disabled={blocked}
                onClick={() => { onToggle(); onClose(); }}
                style={selected ? { background: 'linear-gradient(180deg, #2a2b2f, #1a1b1e)', boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.08), inset 0 0 0 1px rgba(240,82,82,0.4)', color: '#f05252' } : undefined}
              >
                {selected ? 'Release driver' : blocked ? 'Seats full' : <><Check size={15} strokeWidth={3} /> Select driver</>}
              </button>
            </div>
          </div>
        </div>
      </motion.div>
    </motion.div>
  );
}

function Meta({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <span className="ct-eyebrow mb-1.5 block !text-[9px]">{label}</span>
      <div className="truncate">{children}</div>
    </div>
  );
}
