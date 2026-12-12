import React, { useMemo, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
  AlertTriangle, ArrowRight, CheckCircle2, ChevronUp, Circle, Cpu, Loader2, TrendingDown, TrendingUp, UserRound, Users,
} from 'lucide-react';
import { TEAM_COLORS } from '../../utils/championshipModel.js';
import {
  BlueprintBackdrop, EASE, Money, RatingGauge, SelectedTick, SpecBar, TeamBadge, TiltCard,
} from './parts.tsx';
import { DriverCard } from '../cards/DriverCard.tsx';
import { DriverProfileModal } from './DriverProfileModal.tsx';
import { RARITY_INFO, cardModel, type CardDriver, type Rarity } from '../cards/driverCardModel.ts';
import '../cards/cardBase.css';
import './createTeam.css';
import { SetupModeSwitch, type SetupMode } from './TakeoverTeamView.tsx';

// ─── Types (mirroring the data screens/setup.tsx owns) ───────────────────────
export type TierOption = {
  id: string; name: string; tagline: string; why: string; ovr: number;
  specs: { aero: number; chassis: number; reliability: number; ovr: number };
};
export type EngineOption = { id: string; name: string; perk: string; price: number; tradeoff: string };
export type BudgetOption = { value: number; label: string };
export type ColourOption = { name: string; hex: string };
export type DriverLike = CardDriver;

export type CreateTeamViewProps = {
  teamName: string; onTeamName: (v: string) => void;
  budget: number; budgetOptions: BudgetOption[]; onBudget: (v: number) => void;
  teamColour: string; colourOptions: ColourOption[]; onTeamColour: (hex: string) => void;
  tiers: TierOption[]; selectedTier: TierOption; onTier: (t: TierOption) => void;
  engines: EngineOption[]; selectedEngine: EngineOption; onEngine: (e: EngineOption) => void;
  drivers: DriverLike[]; selectedDriverNames: string[]; selectedDrivers: DriverLike[]; onToggleDriver: (name: string) => void;
  headshotFor: (d: DriverLike) => string;
  totalSigningFees: number; remainingBudget: number;
  canSubmit: boolean; loading: boolean; errorMsg: string; onNext: () => void;
  principal?: string; onPrincipal?: (v: string) => void;
  onSwitchMode?: (m: SetupMode) => void;
};

// ─── Presentation metadata ───────────────────────────────────────────────────
const TIER_META: Record<string, { code: string; position: string; tone: string; chevrons: number }> = {
  tier1: { code: '01', position: 'Championship contender', tone: '#d8b25e', chevrons: 4 },
  tier2: { code: '02', position: 'Top-five regular', tone: '#c4c8ce', chevrons: 3 },
  tier3: { code: '03', position: 'Points fighter', tone: '#c98c5c', chevrons: 2 },
  tier4: { code: '04', position: 'Development project', tone: '#7f8792', chevrons: 1 },
};
const ENGINE_META: Record<string, { color: string; origin: string }> = {
  mercedes: { color: '#2bd4bd', origin: 'Brixworth' },
  ferrari: { color: '#e8002d', origin: 'Maranello' },
  rbpt: { color: '#3671c6', origin: 'Milton Keynes' },
  audi: { color: '#a7afb8', origin: 'Neuburg' },
  honda: { color: '#e9e9ea', origin: 'Sakura' },
  custom: { color: '#d9a43a', origin: 'In-house' },
};
const TEAM_ALIASES: Record<string, string> = {
  'Red Bull': 'Red Bull Racing', Aston: 'Aston Martin', RB: 'Racing Bulls', Sauber: 'Audi', 'Kick Sauber': 'Audi',
};

function driverMeta(d: DriverLike) {
  const role = d.roleLabel ?? '';
  const f2 = role.match(/^F2\s*\((.+)\)$/);
  if (f2) return { team: `F2 · ${f2[1]}`, seat: 'Junior', color: '#8a8f98' };
  const m = role.match(/^(.*?)\s+(Race|Reserve)$/);
  const raw = m ? m[1] : role;
  const team = TEAM_ALIASES[raw] ?? raw;
  const seat = m?.[2] === 'Reserve' ? 'Reserve' : m?.[2] === 'Race' ? 'Race seat' : '';
  return { team: team || 'Free agent', seat, color: (TEAM_COLORS as Record<string, string>)[team] ?? '#8a8f98' };
}
const feeOf = (d: DriverLike) => d.signingFee ?? d.salary ?? 0;
const splitName = (name: string) => {
  const parts = name.trim().split(/\s+/);
  return parts.length < 2 ? { first: '', last: name } : { first: parts.slice(0, -1).join(' '), last: parts[parts.length - 1] };
};

// ─── Section shell ───────────────────────────────────────────────────────────
function Section({ index, title, meta, children, delay = 0 }: { index: string; title: string; meta?: React.ReactNode; children: React.ReactNode; delay?: number }) {
  return (
    <motion.section
      initial={{ opacity: 0, y: 18 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.6, ease: EASE, delay }}
      className="relative"
    >
      <header className="mb-5 flex items-end justify-between gap-4 border-b border-white/[0.07] pb-3">
        <div className="flex items-baseline gap-3">
          <span className="ct-num text-[11px] text-[var(--ct-team)]">{index}</span>
          <h2 className="ct-wide text-[15px] uppercase tracking-[0.04em]">{title}</h2>
        </div>
        {meta}
      </header>
      {children}
    </motion.section>
  );
}

// ─── Main view ───────────────────────────────────────────────────────────────
export function CreateTeamView(p: CreateTeamViewProps) {
  const reduce = useReducedMotion();
  const [driverFilter, setDriverFilter] = useState<'all' | 'race' | 'junior'>('all');

  const nameReady = p.teamName.trim() !== '';
  const driversReady = p.selectedDriverNames.length === 2;
  const budgetOk = p.remainingBudget >= 0;
  const steps = [
    { label: 'Identity', done: nameReady },
    { label: 'Team tier', done: !!p.selectedTier },
    { label: 'Power unit', done: !!p.selectedEngine },
    { label: 'Drivers', done: driversReady },
  ];
  const progress = steps.filter(s => s.done).length / steps.length;

  const filteredDrivers = useMemo(() => p.drivers.filter(d => {
    if (driverFilter === 'all') return true;
    const isRace = /\sRace$/.test(d.roleLabel ?? '');
    return driverFilter === 'race' ? isRace : !isRace;
  }), [p.drivers, driverFilter]);
  const cards = useMemo(() => filteredDrivers.map(d => ({ d, m: cardModel(d) })), [filteredDrivers]);
  const seatsFull = p.selectedDriverNames.length >= 2;
  const [inspecting, setInspecting] = useState<string | null>(null);
  const inspected = inspecting ? p.drivers.find(d => d.name === inspecting) : undefined;
  const raceCount = useMemo(() => p.drivers.filter(d => /\sRace$/.test(d.roleLabel ?? '')).length, [p.drivers]);

  const blocker = !nameReady ? 'Name your team to continue'
    : !driversReady ? `Sign ${2 - p.selectedDriverNames.length} more driver${p.selectedDriverNames.length === 1 ? '' : 's'} to continue`
    : !budgetOk ? `Over budget by $${Math.abs(p.remainingBudget)}M. Release a driver or pick a cheaper power unit`
    : '';

  return (
    <div
      className="ct-root relative min-h-[calc(100*var(--vh))] overflow-x-clip pb-28 lg:pb-16"
      style={{ ['--ct-team' as string]: p.teamColour }}
    >
      <BlueprintBackdrop />

      <div className="relative z-[1] mx-auto w-full max-w-[1400px] px-5 pt-10 sm:px-8 lg:px-10 lg:pt-14">
        {/* ── Header ─────────────────────────────────────────────────────── */}
        <motion.header
          initial={{ opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.7, ease: EASE }}
          className="mb-10 grid gap-8 lg:mb-14 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-end"
        >
          <div>
            {p.onSwitchMode && <SetupModeSwitch mode="create" onChange={p.onSwitchMode} />}
            <div className="mb-5 flex flex-wrap items-center gap-3">
              <span className="ct-num inline-flex h-7 items-center gap-2 rounded-[4px] border border-white/10 bg-white/[0.04] px-2.5 text-[11px] tracking-[0.14em]">
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--ct-team)]" />2026 SEASON
              </span>
              <span className="ct-eyebrow">Constructor entry · FIA registration</span>
            </div>
            <h1 className="ct-wide text-[clamp(2.1rem,4.6vw,4rem)] uppercase leading-[0.95] tracking-[-0.01em]">
              Create<br className="sm:hidden" /> your <span className="relative inline-block">
                team
                <motion.span
                  className="absolute -bottom-1 left-0 h-[3px] w-full origin-left bg-[var(--ct-team)]"
                  initial={{ scaleX: 0 }} animate={{ scaleX: 1 }} transition={{ duration: 0.8, ease: EASE, delay: 0.35 }}
                />
              </span>
            </h1>
            <p className="mt-5 max-w-[560px] text-[14px] leading-relaxed text-[var(--ct-muted)]">
              Register a new constructor for the grid. Set your identity, choose the car package and power unit partner,
              then sign two drivers within budget.
            </p>
          </div>

          <div className="w-full lg:w-[400px]">
            <div className="mb-3 flex items-baseline justify-between gap-4 whitespace-nowrap">
              <span className="ct-eyebrow">Stage <span className="ct-num text-[var(--ct-text)]">01</span> / 02 · Team creation</span>
              <span className="ct-eyebrow !text-[var(--ct-faint)]">Then: season</span>
            </div>
            <div className="grid grid-cols-4 gap-1.5" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)} aria-label="Team creation progress">
              {steps.map(s => (
                <div key={s.label}>
                  <div className="relative h-[3px] overflow-hidden rounded-full bg-white/[0.08]">
                    <motion.div
                      className="absolute inset-0 origin-left bg-[var(--ct-team)]"
                      initial={false}
                      animate={{ scaleX: s.done ? 1 : 0 }}
                      transition={{ duration: 0.5, ease: EASE }}
                    />
                  </div>
                  <span className={`mt-2 block text-[10px] uppercase tracking-[0.12em] ${s.done ? 'text-[var(--ct-text)]' : 'text-[var(--ct-faint)]'}`}>{s.label}</span>
                </div>
              ))}
            </div>
          </div>
        </motion.header>

        <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_360px] lg:gap-10 xl:grid-cols-[minmax(0,1fr)_390px] xl:gap-14">
          {/* ── Configuration column ─────────────────────────────────────── */}
          <div className="flex min-w-0 flex-col gap-14">
            {/* 01 Identity */}
            <Section index="01" title="Team identity" delay={0.05}>
              <div className="ct-panel grid gap-6 p-5 sm:p-6 md:grid-cols-[minmax(0,1fr)_220px]">
                <div className="flex min-w-0 flex-col gap-6">
                  <div>
                    <label htmlFor="ct-team-name" className="ct-eyebrow mb-2 block">Constructor name</label>
                    <input
                      id="ct-team-name"
                      className="ct-input"
                      type="text"
                      value={p.teamName}
                      onChange={e => p.onTeamName(e.target.value)}
                      placeholder="e.g. Apex Racing"
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </div>

                  {p.onPrincipal && (
                    <div>
                      <label htmlFor="ct-principal" className="ct-eyebrow mb-2 block">Team Principal name <span className="normal-case tracking-normal text-[var(--ct-faint)]">(optional)</span></label>
                      <input
                        id="ct-principal"
                        className="ct-input"
                        type="text"
                        maxLength={40}
                        value={p.principal ?? ''}
                        onChange={e => p.onPrincipal!(e.target.value)}
                        placeholder="Your name"
                        autoComplete="off"
                        spellCheck={false}
                      />
                    </div>
                  )}

                  <div>
                    <span id="ct-budget-label" className="ct-eyebrow mb-2 block">Starting budget</span>
                    <div role="radiogroup" aria-labelledby="ct-budget-label" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                      {p.budgetOptions.map(o => (
                        <button
                          key={o.value}
                          type="button"
                          role="radio"
                          aria-checked={p.budget === o.value}
                          onClick={() => p.onBudget(o.value)}
                          className="ct-seg flex flex-col items-start px-3 py-2.5"
                        >
                          <span className="text-[10px] uppercase tracking-[0.12em] text-[var(--ct-muted)]">{o.label}</span>
                          <span className="ct-num mt-1 text-[16px]">${o.value}M</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <span id="ct-colour-label" className="ct-eyebrow mb-3 block">
                      Team colour · <span className="text-[var(--ct-text)] normal-case tracking-normal">{p.colourOptions.find(c => c.hex === p.teamColour)?.name}</span>
                    </span>
                    <div role="radiogroup" aria-labelledby="ct-colour-label" className="flex flex-wrap gap-3">
                      {p.colourOptions.map(c => (
                        <button
                          key={c.hex}
                          type="button"
                          role="radio"
                          aria-checked={p.teamColour === c.hex}
                          aria-label={c.name}
                          title={c.name}
                          onClick={() => p.onTeamColour(c.hex)}
                          className="ct-swatch"
                          style={{ background: c.hex, color: c.hex }}
                        />
                      ))}
                    </div>
                  </div>
                </div>

                {/* Identity preview */}
                <div className="relative flex flex-col items-center justify-center overflow-hidden rounded-[8px] border border-white/[0.06] bg-black/40 px-4 py-6 [perspective:600px]">
                  <div className="pointer-events-none absolute inset-0 opacity-60" style={{ background: `radial-gradient(80% 60% at 50% 30%, color-mix(in srgb, ${p.teamColour} 28%, transparent), transparent 70%)` }} />
                  <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[38%] border-t border-white/[0.05] bg-gradient-to-b from-white/[0.03] to-transparent" />
                  <TeamBadge name={p.teamName || 'New Team'} color={p.teamColour} size={74} />
                  <p className="ct-wide relative mt-5 max-w-full truncate text-center text-[11.5px] uppercase">
                    {p.teamName.trim() || 'Unnamed team'}
                  </p>
                  <p className="relative mt-1.5 text-[11px] text-[var(--ct-muted)]">
                    {p.selectedEngine.name} power · {p.selectedTier.name}
                  </p>
                  <div className="relative mt-4 flex h-[3px] w-24 overflow-hidden rounded-full">
                    <span className="flex-[3]" style={{ background: p.teamColour }} />
                    <span className="flex-1 bg-white/80" />
                    <span className="flex-[2] bg-black" />
                  </div>
                </div>
              </div>
            </Section>

            {/* 02 Tier */}
            <Section
              index="02"
              title="Team tier"
              delay={0.1}
              meta={<span className="ct-eyebrow hidden whitespace-nowrap xl:inline">2026 baseline package</span>}
            >
              <div role="radiogroup" aria-label="Team tier" className="grid gap-4 sm:grid-cols-2 [perspective:1400px]">
                {p.tiers.map(tier => {
                  const meta = TIER_META[tier.id] ?? { code: '··', position: tier.tagline, tone: '#8a8f98', chevrons: 1 };
                  const sel = p.selectedTier.id === tier.id;
                  return (
                    <TiltCard key={tier.id} selected={sel} onSelect={() => p.onTier(tier)} label={`${tier.name}, ${tier.tagline}, overall ${tier.ovr}`}>
                      <span className="relative block p-5 sm:p-6">
                        <span
                          className="ct-wide pointer-events-none absolute -right-2 -top-5 select-none text-[110px] leading-none"
                          style={{ color: 'transparent', WebkitTextStroke: `1px ${sel ? 'color-mix(in srgb, var(--ct-team) 40%, transparent)' : 'rgba(237,237,237,0.06)'}`, transition: '-webkit-text-stroke-color 300ms' }}
                          aria-hidden
                        >
                          {meta.code}
                        </span>
                        <span className="relative flex items-start justify-between gap-4">
                          <span className="min-w-0">
                            <span className="flex items-center gap-2">
                              <span className="ct-num text-[11px] tracking-[0.14em]" style={{ color: meta.tone }}>{tier.name.toUpperCase()}</span>
                              <span className="flex" aria-hidden>
                                {Array.from({ length: 4 }).map((_, i) => (
                                  <ChevronUp key={i} size={12} strokeWidth={3} className="-ml-1 first:ml-0" style={{ color: i < meta.chevrons ? meta.tone : 'rgba(237,237,237,0.1)' }} />
                                ))}
                              </span>
                            </span>
                            <span className="ct-wide mt-3 block text-[13px] uppercase leading-tight md:text-[14px] xl:text-[17px]">{tier.tagline}</span>
                            <span className="mt-1.5 block text-[12px] text-[var(--ct-muted)]">{meta.position}</span>
                          </span>
                          <span className="flex flex-col items-end gap-2">
                            <SelectedTick show={sel} />
                          </span>
                        </span>

                        <span className="relative mt-5 flex items-center gap-5">
                          <RatingGauge value={tier.ovr} color={sel ? p.teamColour : meta.tone} active={sel} />
                          <span className="flex min-w-0 flex-1 flex-col gap-2">
                            <SpecBar label="Aero" value={tier.specs.aero} color={sel ? p.teamColour : meta.tone} />
                            <SpecBar label="Chassis" value={tier.specs.chassis} color={sel ? p.teamColour : meta.tone} />
                            <SpecBar label="Reliab." value={tier.specs.reliability} color={sel ? p.teamColour : meta.tone} />
                          </span>
                        </span>

                        <span className="relative mt-5 block border-t border-white/[0.06] pt-4 text-[12px] leading-relaxed text-[var(--ct-muted)]">
                          {tier.why}
                        </span>
                      </span>
                    </TiltCard>
                  );
                })}
              </div>
            </Section>

            {/* 03 Power unit */}
            <Section
              index="03"
              title="Power unit supplier"
              delay={0.15}
              meta={<span className="ct-eyebrow hidden whitespace-nowrap xl:inline">Supply contract · 2026 regulations</span>}
            >
              <div role="radiogroup" aria-label="Power unit supplier" className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3 [perspective:1400px]">
                {p.engines.map(engine => {
                  const meta = ENGINE_META[engine.id] ?? { color: '#8a8f98', origin: '' };
                  const sel = p.selectedEngine.id === engine.id;
                  const penalty = engine.perk.trim().startsWith('-');
                  return (
                    <TiltCard
                      key={engine.id}
                      selected={sel}
                      onSelect={() => p.onEngine(engine)}
                      maxTilt={4}
                      lift={5}
                      glow={meta.color}
                      label={`${engine.name} power unit, ${engine.perk}, ${engine.price === 0 ? 'free' : `$${engine.price} million`}`}
                    >
                      <span className="relative block h-full p-4 pl-5">
                        <span className="absolute bottom-3 left-0 top-3 w-[3px] rounded-r-full" style={{ background: meta.color, boxShadow: sel ? `0 0 14px ${meta.color}` : 'none', transition: 'box-shadow 300ms' }} aria-hidden />
                        <span className="pointer-events-none absolute inset-0 opacity-70" style={{ background: `radial-gradient(60% 90% at 0% 50%, color-mix(in srgb, ${meta.color} ${sel ? 16 : 7}%, transparent), transparent 70%)`, transition: 'background 300ms' }} aria-hidden />
                        <span className="relative flex items-start justify-between gap-3">
                          <span className="min-w-0">
                            <span className="flex items-center gap-1.5 text-[10px] uppercase tracking-[0.14em] text-[var(--ct-faint)]">
                              <Cpu size={11} strokeWidth={2} /> {meta.origin}
                            </span>
                            <span className="ct-wide mt-2 block truncate text-[15px] uppercase">{engine.name}</span>
                          </span>
                          <SelectedTick show={sel} />
                        </span>
                        <span className={`relative mt-3 inline-flex items-center gap-1.5 rounded-[4px] px-2 py-1 text-[11px] ${penalty ? 'bg-[rgba(240,82,82,0.1)] text-[var(--ct-neg)]' : 'bg-[rgba(52,211,153,0.08)] text-[var(--ct-green)]'}`}>
                          {penalty ? <TrendingDown size={12} /> : <TrendingUp size={12} />}
                          <span className="ct-bold">{engine.perk}</span>
                        </span>
                        <span className="relative mt-2.5 block min-h-[32px] text-[11.5px] leading-snug text-[var(--ct-muted)]">{engine.tradeoff}</span>
                        <span className="relative mt-3 flex items-end justify-between border-t border-white/[0.06] pt-3">
                          <span className="text-[10px] uppercase tracking-[0.14em] text-[var(--ct-faint)]">Supply cost</span>
                          <span className={`ct-num text-[18px] leading-none ${engine.price === 0 ? 'text-[var(--ct-green)]' : ''}`}>
                            {engine.price === 0 ? 'Free' : `$${engine.price}M`}
                          </span>
                        </span>
                      </span>
                    </TiltCard>
                  );
                })}
              </div>
            </Section>

            {/* 04 Drivers */}
            <Section
              index="04"
              title="Driver market"
              delay={0.2}
              meta={
                <div className="flex items-center gap-3" aria-live="polite">
                  <span className="ct-eyebrow">Drivers selected</span>
                  <span className="ct-num text-[20px] leading-none">
                    <motion.span key={p.selectedDriverNames.length} initial={reduce ? false : { y: -8, opacity: 0 }} animate={{ y: 0, opacity: 1 }} className="inline-block" style={{ color: driversReady ? p.teamColour : undefined }}>
                      {p.selectedDriverNames.length}
                    </motion.span>
                    <span className="text-[var(--ct-faint)]">/2</span>
                  </span>
                  <span className="flex gap-1" aria-hidden>
                    {[0, 1].map(i => (
                      <span key={i} className="h-2 w-5 rounded-[2px] transition-colors duration-300" style={{ background: i < p.selectedDriverNames.length ? p.teamColour : 'rgba(237,237,237,0.1)' }} />
                    ))}
                  </span>
                </div>
              }
            >
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap gap-2" role="group" aria-label="Filter drivers">
                  {([
                    ['all', `All · ${p.drivers.length}`],
                    ['race', `Race drivers · ${raceCount}`],
                    ['junior', `Reserves & F2 · ${p.drivers.length - raceCount}`],
                  ] as const).map(([k, label]) => (
                    <button key={k} type="button" className="ct-chip" aria-pressed={driverFilter === k} onClick={() => setDriverFilter(k)}>{label}</button>
                  ))}
                </div>
                <span className="text-[11px] text-[var(--ct-muted)]">
                  Budget left for signings: <Money value={p.remainingBudget} className={budgetOk ? 'text-[var(--ct-green)]' : 'text-[var(--ct-neg)]'} />
                </span>
              </div>

              <div className="mb-5 flex flex-wrap items-center gap-x-5 gap-y-2" aria-label="Card rarity legend">
                {(['legendary', 'elite', 'worldclass', 'special', 'standard'] as Rarity[]).map(r => (
                  <span key={r} className="flex items-center gap-2 text-[10.5px] text-[var(--ct-muted)]" title={RARITY_INFO[r].blurb}>
                    <span className={`dc-legend dc-legend--${r}`} aria-hidden />
                    {RARITY_INFO[r].label}
                  </span>
                ))}
                <span className="text-[10.5px] text-[var(--ct-faint)]">Rarity is cosmetic.</span>
              </div>

              <div className="ct-panel !rounded-[10px] p-2 sm:p-3">
                <div
                  role="group"
                  aria-label="Available drivers"
                  className="ct-scroll grid max-h-[1040px] grid-cols-2 gap-x-4 gap-y-9 overflow-y-auto px-3 pb-10 pt-8 sm:gap-x-6 2xl:grid-cols-4 [perspective:1800px]"
                >
                  {cards.map(({ d, m }) => {
                    const seatIndex = p.selectedDriverNames.indexOf(d.name);
                    const sel = seatIndex >= 0;
                    return (
                      <DriverCard
                        key={d.name}
                        model={m}
                        headshot={p.headshotFor(d)}
                        selected={sel}
                        seat={sel ? seatIndex + 1 : undefined}
                        locked={!sel && seatsFull}
                        onSelect={() => p.onToggleDriver(d.name)}
                        onInspect={() => setInspecting(d.name)}
                      />
                    );
                  })}
                </div>
              </div>
            </Section>
          </div>

          {/* ── Summary column ───────────────────────────────────────────── */}
          <motion.aside
            initial={{ opacity: 0, x: 16 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.7, ease: EASE, delay: 0.15 }}
            className="min-w-0"
            aria-label="Team summary"
          >
            <div className="lg:sticky lg:top-6">
              <SummaryPanel {...p} blocker={blocker} budgetOk={budgetOk} nameReady={nameReady} driversReady={driversReady} />
            </div>
          </motion.aside>
        </div>
      </div>

      <AnimatePresence>
        {inspected && (
          <DriverProfileModal
            key={inspected.name}
            model={cardModel(inspected)}
            headshot={p.headshotFor(inspected)}
            selected={p.selectedDriverNames.includes(inspected.name)}
            seat={p.selectedDriverNames.indexOf(inspected.name) + 1 || undefined}
            seatsFull={seatsFull}
            remainingBudget={p.remainingBudget}
            onToggle={() => p.onToggleDriver(inspected.name)}
            onClose={() => setInspecting(null)}
          />
        )}
      </AnimatePresence>

      {/* ── Compact action dock (tablet and below) ───────────────────────── */}
      <div className="fixed inset-x-0 bottom-0 z-20 border-t border-white/10 bg-[rgba(8,8,8,0.88)] px-5 py-3 backdrop-blur-xl lg:hidden">
        <div className="mx-auto flex max-w-[900px] items-center gap-4">
          <div className="min-w-0">
            <span className="ct-eyebrow block !text-[9px]">Remaining</span>
            <Money value={p.remainingBudget} className={`text-[20px] ${budgetOk ? 'text-[var(--ct-green)]' : 'text-[var(--ct-neg)]'}`} />
          </div>
          <div className="hidden min-w-0 flex-1 truncate text-[11px] text-[var(--ct-muted)] sm:block">{blocker || 'Ready for season setup'}</div>
          <div className="ml-auto shrink-0">
            <PrimaryAction canSubmit={p.canSubmit} loading={p.loading} onNext={p.onNext} compact />
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Primary action ──────────────────────────────────────────────────────────
function PrimaryAction({ canSubmit, loading, onNext, compact = false, describedBy }: { canSubmit: boolean; loading: boolean; onNext: () => void; compact?: boolean; describedBy?: string }) {
  const reduce = useReducedMotion();
  const enabled = canSubmit && !loading;
  return (
    <motion.button
      type="button"
      onClick={onNext}
      disabled={!enabled}
      aria-describedby={describedBy}
      className="ct-cta"
      style={compact ? { height: 46, fontSize: 11, width: 'auto', padding: '0 22px' } : undefined}
      whileHover={enabled && !reduce ? { y: -2 } : undefined}
      whileTap={enabled ? { y: 1, scale: 0.98 } : undefined}
      transition={{ type: 'spring', stiffness: 500, damping: 30 }}
    >
      {loading ? <><Loader2 size={16} className="animate-spin" /> Processing…</> : <>Next: season setup <ArrowRight size={16} strokeWidth={2.5} /></>}
    </motion.button>
  );
}

// ─── Summary panel ───────────────────────────────────────────────────────────
function SummaryPanel(p: CreateTeamViewProps & { blocker: string; budgetOk: boolean; nameReady: boolean; driversReady: boolean }) {
  const engineCost = p.selectedEngine.price;
  const spent = engineCost + p.totalSigningFees;
  const scale = Math.max(p.budget, spent) || 1;
  const pct = (v: number) => `${(Math.max(0, v) / scale) * 100}%`;
  const engineColour = ENGINE_META[p.selectedEngine.id]?.color ?? '#8a8f98';
  const usedPct = p.budget > 0 ? Math.round((spent / p.budget) * 100) : 0;

  const checks = [
    { ok: p.nameReady, label: p.nameReady ? 'Team name registered' : 'Register a team name' },
    { ok: p.driversReady, label: p.driversReady ? 'Two drivers signed' : `Sign two drivers (${p.selectedDriverNames.length}/2)` },
    { ok: p.budgetOk, label: p.budgetOk ? 'Budget balanced' : `Over budget by $${Math.abs(p.remainingBudget)}M` },
  ];

  return (
    <div className="ct-panel overflow-hidden">
      {/* identity strip */}
      <div className="relative flex items-center gap-4 border-b border-white/[0.06] px-5 py-5">
        <div className="pointer-events-none absolute inset-0" style={{ background: `linear-gradient(100deg, color-mix(in srgb, ${p.teamColour} 18%, transparent), transparent 60%)` }} />
        <div className="relative [perspective:600px]"><TeamBadge name={p.teamName || 'New Team'} color={p.teamColour} size={44} /></div>
        <div className="relative min-w-0">
          <span className="ct-eyebrow block !text-[9px]">Constructor overview</span>
          <span className="ct-wide mt-1 block truncate text-[15px] uppercase">{p.teamName.trim() || 'Unnamed team'}</span>
          <span className="mt-0.5 block text-[11px] text-[var(--ct-muted)]">2026 entry · {p.selectedTier.tagline}</span>
        </div>
      </div>

      {/* package */}
      <div className="grid grid-cols-2 border-b border-white/[0.06]">
        <div className="border-r border-white/[0.06] px-5 py-4">
          <span className="ct-eyebrow block !text-[9px]">Team tier</span>
          <span className="mt-1.5 flex items-baseline gap-2">
            <span className="ct-bold text-[14px]">{p.selectedTier.name}</span>
            <span className="ct-num text-[11px] text-[var(--ct-muted)]">OVR {p.selectedTier.ovr}</span>
          </span>
        </div>
        <div className="px-5 py-4">
          <span className="ct-eyebrow block !text-[9px]">Power unit</span>
          <span className="mt-1.5 flex items-center gap-2">
            <span className="h-2.5 w-[3px] rounded-full" style={{ background: engineColour }} />
            <span className="ct-bold truncate text-[14px]">{p.selectedEngine.name}</span>
          </span>
          <span className="mt-0.5 block truncate text-[10.5px] text-[var(--ct-muted)]">{p.selectedEngine.perk}</span>
        </div>
      </div>

      {/* driver seats */}
      <div className="border-b border-white/[0.06] px-5 py-4">
        <span className="ct-eyebrow mb-3 flex items-center gap-1.5 !text-[9px]"><Users size={11} /> Race seats</span>
        <div className="grid grid-cols-2 gap-2">
          {[0, 1].map(i => {
            const d = p.selectedDrivers[i];
            const meta = d ? driverMeta(d) : null;
            return (
              <div key={i} className="relative h-[58px] overflow-hidden rounded-[6px] border border-white/[0.06] bg-black/30">
                <AnimatePresence mode="popLayout" initial={false}>
                  {d ? (
                    <motion.button
                      type="button"
                      key={d.name}
                      onClick={() => p.onToggleDriver(d.name)}
                      title={`Release ${d.name}`}
                      aria-label={`Release ${d.name} from seat ${i + 1}`}
                      initial={{ opacity: 0, y: 12 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -12 }}
                      transition={{ duration: 0.3, ease: EASE }}
                      className="group absolute inset-0 flex cursor-pointer items-center gap-2 pr-2 text-left"
                      style={{ background: `linear-gradient(90deg, color-mix(in srgb, ${meta!.color} 22%, transparent), transparent 80%)` }}
                    >
                      <img src={p.headshotFor(d)} alt="" className="h-[58px] w-[46px] shrink-0 object-cover object-top" />
                      <span className="min-w-0">
                        <span className="ct-wide block truncate text-[9px] uppercase">{splitName(d.name).last}</span>
                        <span className="ct-num block text-[11px] text-[var(--ct-muted)] group-hover:hidden">${feeOf(d)}M</span>
                        <span className="hidden text-[10px] text-[var(--ct-neg)] group-hover:block">Release</span>
                      </span>
                    </motion.button>
                  ) : (
                    <motion.div
                      key="empty"
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0 }}
                      className="absolute inset-0 flex items-center gap-2 px-3 text-[var(--ct-faint)]"
                    >
                      <UserRound size={18} strokeWidth={1.5} />
                      <span className="text-[10.5px] uppercase tracking-[0.1em]">Seat {i + 1} open</span>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            );
          })}
        </div>
      </div>

      {/* finances */}
      <div className="px-5 pb-5 pt-4">
        <span className="ct-eyebrow mb-3 block !text-[9px]">Financial breakdown</span>
        <dl className="m-0 flex flex-col gap-2 text-[12.5px]">
          <div className="flex justify-between"><dt className="text-[var(--ct-muted)]">Starting budget</dt><dd className="m-0"><Money value={p.budget} /></dd></div>
          <div className="flex justify-between">
            <dt className="flex items-center gap-2 text-[var(--ct-muted)]"><span className="h-2 w-2 rounded-[2px]" style={{ background: engineColour }} />Power unit</dt>
            <dd className="m-0"><Money value={engineCost} negative className="text-[var(--ct-neg)]" /></dd>
          </div>
          <div className="flex justify-between">
            <dt className="flex items-center gap-2 text-[var(--ct-muted)]"><span className="h-2 w-2 rounded-[2px]" style={{ background: p.teamColour }} />Driver signing fees</dt>
            <dd className="m-0"><Money value={p.totalSigningFees} negative className="text-[var(--ct-neg)]" /></dd>
          </div>
        </dl>

        {/* allocation bar */}
        <div className="mt-4">
          <div className="relative flex h-2.5 overflow-hidden rounded-[3px] bg-white/[0.05]" role="img" aria-label={`${usedPct}% of starting budget committed`}>
            <motion.span className="h-full" style={{ background: engineColour }} initial={false} animate={{ width: pct(engineCost) }} transition={{ duration: 0.6, ease: EASE }} />
            <motion.span className="h-full border-l border-black/50" style={{ background: p.teamColour }} initial={false} animate={{ width: pct(p.totalSigningFees) }} transition={{ duration: 0.6, ease: EASE }} />
            <motion.span
              className="h-full border-l border-black/50"
              style={{ background: 'repeating-linear-gradient(135deg, rgba(52,211,153,0.35) 0 4px, rgba(52,211,153,0.18) 4px 8px)' }}
              initial={false}
              animate={{ width: pct(p.remainingBudget) }}
              transition={{ duration: 0.6, ease: EASE }}
            />
            {!p.budgetOk && (
              <span className="absolute inset-y-0 w-[2px] bg-white shadow-[0_0_6px_white]" style={{ left: pct(p.budget) }} title="Budget limit" />
            )}
          </div>
          <div className="mt-1.5 flex justify-between text-[10px] text-[var(--ct-faint)]">
            <span><span className="ct-num">{usedPct}%</span> committed</span>
            {!p.budgetOk && <span className="text-[var(--ct-neg)]">Limit exceeded</span>}
          </div>
        </div>

        {/* remaining: the headline number */}
        <div
          className="relative mt-5 overflow-hidden rounded-[8px] border px-4 py-4 transition-colors duration-300"
          style={{
            borderColor: p.budgetOk ? 'rgba(52,211,153,0.22)' : 'rgba(240,82,82,0.35)',
            background: p.budgetOk
              ? 'radial-gradient(120% 140% at 100% 0%, rgba(52,211,153,0.14), rgba(8,8,8,0.6) 60%)'
              : 'radial-gradient(120% 140% at 100% 0%, rgba(240,82,82,0.18), rgba(8,8,8,0.6) 60%)',
          }}
        >
          <span className="ct-eyebrow block !text-[9px]">Remaining budget</span>
          <Money
            value={p.remainingBudget}
            className="mt-1 block text-[clamp(30px,3vw,40px)] leading-none tracking-[-0.01em]"
            style={{ color: p.budgetOk ? 'var(--ct-green)' : 'var(--ct-neg)', textShadow: `0 0 24px ${p.budgetOk ? 'rgba(52,211,153,0.3)' : 'rgba(240,82,82,0.35)'}` }}
          />
          <span className="mt-1.5 block text-[10.5px] text-[var(--ct-muted)]">
            Carried into the season for upgrades, staff and operations
          </span>
        </div>

        {/* readiness */}
        <ul className="mt-5 flex flex-col gap-2">
          {checks.map(c => (
            <li key={c.label} className={`flex items-center gap-2 text-[11.5px] ${c.ok ? 'text-[var(--ct-text)]' : 'text-[var(--ct-muted)]'}`}>
              {c.ok
                ? <CheckCircle2 size={14} className="shrink-0 text-[var(--ct-green)]" />
                : (c.label.startsWith('Over') ? <AlertTriangle size={14} className="shrink-0 text-[var(--ct-neg)]" /> : <Circle size={14} className="shrink-0 text-[var(--ct-faint)]" />)}
              <span className={!c.ok && c.label.startsWith('Over') ? 'text-[var(--ct-neg)]' : ''}>{c.label}</span>
            </li>
          ))}
        </ul>

        {p.errorMsg && (
          <div role="alert" className="mt-4 rounded-[6px] border border-[rgba(240,82,82,0.4)] bg-[rgba(240,82,82,0.08)] px-3 py-2.5 text-[12px]">{p.errorMsg}</div>
        )}

        <div className="mt-5">
          <PrimaryAction canSubmit={p.canSubmit} loading={p.loading} onNext={p.onNext} describedBy="ct-cta-hint" />
          <p id="ct-cta-hint" className="mt-2.5 min-h-[16px] text-center text-[11px] text-[var(--ct-muted)]">
            {p.blocker || <span className="text-[var(--ct-text)]">Configuration valid. Proceed to season rules</span>}
          </p>
        </div>
      </div>
    </div>
  );
}

