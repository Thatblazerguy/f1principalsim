import React from 'react';
import { motion } from 'framer-motion';
import { ArrowRight, Building2, Cpu, Loader2, Target, UserRound, Wallet } from 'lucide-react';
import { BlueprintBackdrop, EASE, Money, RatingGauge, SelectedTick, SpecBar, TeamBadge, TiltCard } from './parts.tsx';
import '../cards/cardBase.css';
import './createTeam.css';

export type SetupMode = 'create' | 'takeover';

export type TakeoverDriver = { name: string; overall?: number; rating?: number };
export type TakeoverTeam = {
  name: string;
  color: string;
  powerUnit?: string;
  specs: { aero: number; chassis: number; reliability: number; ovr: number };
  drivers: TakeoverDriver[];
  reserveDriver?: TakeoverDriver | null;
  budget: number;
  expectation: { label: string; short: string };
  target: { label: string; of: number };
  home: string;
};

/** "Create a team" / "Take over a team" switch shown at the top of both setup views. */
export function SetupModeSwitch({ mode, onChange }: { mode: SetupMode; onChange: (m: SetupMode) => void }) {
  const opts: [SetupMode, string][] = [['create', 'Create a new team'], ['takeover', 'Take over a team']];
  return (
    <div role="radiogroup" aria-label="How do you want to start?" className="mb-6 inline-flex rounded-[6px] border border-white/10 bg-white/[0.03] p-1">
      {opts.map(([id, label]) => (
        <button
          key={id}
          type="button"
          role="radio"
          aria-checked={mode === id}
          onClick={() => onChange(id)}
          className={`rounded-[4px] px-3.5 py-2 text-[11px] uppercase tracking-[0.1em] transition-colors duration-150 ${mode === id ? 'bg-[var(--ct-team)] text-white' : 'text-[var(--ct-muted)] hover:text-[var(--ct-text)]'}`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export type TakeoverTeamViewProps = {
  teams: TakeoverTeam[];
  selected: TakeoverTeam | null;
  onSelect: (name: string) => void;
  principal: string;
  onPrincipal: (v: string) => void;
  headshotFor: (d: TakeoverDriver) => string;
  loading: boolean;
  errorMsg: string;
  onNext: () => void;
  onSwitchMode: (m: SetupMode) => void;
};

export function TakeoverTeamView(p: TakeoverTeamViewProps) {
  const sel = p.selected;
  const teamColour = sel?.color ?? '#e10600';
  const nameReady = p.principal.trim() !== '';
  const canSubmit = nameReady && !!sel && !p.loading;
  const blocker = !nameReady ? 'Enter your name to sign the contract' : !sel ? 'Choose a team to take over' : '';

  return (
    <div className="ct-root relative min-h-[calc(100*var(--vh))] overflow-x-clip pb-28 lg:pb-16" style={{ ['--ct-team' as string]: teamColour }}>
      <BlueprintBackdrop />
      <div className="relative z-[1] mx-auto w-full max-w-[1400px] px-5 pt-10 sm:px-8 lg:px-10 lg:pt-14">
        <motion.header initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, ease: EASE }} className="mb-10 lg:mb-14">
          <SetupModeSwitch mode="takeover" onChange={p.onSwitchMode} />
          <h1 className="ct-wide text-[clamp(2.1rem,4.6vw,4rem)] uppercase leading-[0.95] tracking-[-0.01em]">Take over a team</h1>
          <p className="mt-5 max-w-[600px] text-[14px] leading-relaxed text-[var(--ct-muted)]">
            Step in as Team Principal of a constructor already on the grid. You keep its car, power unit, drivers and livery,
            and inherit the board's expectations with them.
          </p>
        </motion.header>

        <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_360px] xl:grid-cols-[minmax(0,1fr)_390px] xl:gap-14">
          <div className="flex min-w-0 flex-col gap-12">
            <section>
              <header className="mb-5 flex items-baseline gap-3 border-b border-white/[0.07] pb-3">
                <span className="ct-num text-[11px] text-[var(--ct-team)]">01</span>
                <h2 className="ct-wide text-[15px] uppercase tracking-[0.04em]">Your contract</h2>
              </header>
              <div className="ct-panel p-5 sm:p-6">
                <label htmlFor="tk-principal" className="ct-eyebrow mb-2 block">Team Principal name</label>
                <input
                  id="tk-principal"
                  className="ct-input"
                  type="text"
                  maxLength={40}
                  value={p.principal}
                  onChange={e => p.onPrincipal(e.target.value)}
                  placeholder="Your name"
                  autoComplete="off"
                  spellCheck={false}
                />
                <p className="mt-2 text-[11.5px] text-[var(--ct-muted)]">Used in the press announcement and around your team HQ.</p>
              </div>
            </section>

            <section>
              <header className="mb-5 flex items-end justify-between gap-4 border-b border-white/[0.07] pb-3">
                <div className="flex items-baseline gap-3">
                  <span className="ct-num text-[11px] text-[var(--ct-team)]">02</span>
                  <h2 className="ct-wide text-[15px] uppercase tracking-[0.04em]">Choose your team</h2>
                </div>
                <span className="ct-eyebrow hidden whitespace-nowrap sm:inline">{p.teams.length} teams on the grid</span>
              </header>
              <div role="radiogroup" aria-label="Team to take over" className="grid gap-4 sm:grid-cols-2 [perspective:1400px]">
                {p.teams.map(t => {
                  const isSel = sel?.name === t.name;
                  return (
                    <TiltCard key={t.name} selected={isSel} onSelect={() => p.onSelect(t.name)} glow={t.color} label={`${t.name}, overall ${t.specs.ovr}, ${t.expectation.short}`}>
                      <span className="relative block p-5">
                        <span className="pointer-events-none absolute inset-0 opacity-70" style={{ background: `radial-gradient(70% 80% at 0% 0%, color-mix(in srgb, ${t.color} ${isSel ? 20 : 9}%, transparent), transparent 70%)` }} aria-hidden />
                        <span className="relative flex items-start justify-between gap-3">
                          <span className="flex min-w-0 items-center gap-3">
                            <TeamBadge name={t.name} color={t.color} size={40} />
                            <span className="min-w-0">
                              <span className="ct-wide block truncate text-[14px] uppercase">{t.name}</span>
                              <span className="mt-1 flex items-center gap-1.5 text-[11px] text-[var(--ct-muted)]"><Cpu size={11} /> {t.powerUnit || 'Customer'} · {t.home}</span>
                            </span>
                          </span>
                          <SelectedTick show={isSel} />
                        </span>

                        <span className="relative mt-4 flex items-center gap-4">
                          <RatingGauge value={t.specs.ovr} color={t.color} active={isSel} size={64} />
                          <span className="flex min-w-0 flex-1 flex-col gap-1.5">
                            <SpecBar label="Aero" value={t.specs.aero} color={t.color} />
                            <SpecBar label="Chassis" value={t.specs.chassis} color={t.color} />
                            <SpecBar label="Reliab." value={t.specs.reliability} color={t.color} />
                          </span>
                        </span>

                        <span className="relative mt-4 flex items-center gap-2">
                          {t.drivers.map(d => (
                            <span key={d.name} className="flex min-w-0 flex-1 items-center gap-2 rounded-[5px] border border-white/[0.06] bg-black/30 pr-2">
                              <img src={p.headshotFor(d)} alt="" className="h-9 w-8 shrink-0 rounded-l-[5px] object-cover object-top" />
                              <span className="truncate text-[11px]">{d.name.split(' ').slice(-1)[0]}</span>
                            </span>
                          ))}
                        </span>

                        <span className="relative mt-4 flex items-center justify-between border-t border-white/[0.06] pt-3 text-[11px]">
                          <span className="text-[var(--ct-muted)]">{t.expectation.short}</span>
                          <Money value={t.budget} className="text-[13px]" />
                        </span>
                      </span>
                    </TiltCard>
                  );
                })}
              </div>
            </section>
          </div>

          <motion.aside initial={{ opacity: 0, x: 16 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.5, ease: EASE, delay: 0.1 }} className="min-w-0" aria-label="Takeover summary">
            <div className="ct-panel overflow-hidden lg:sticky lg:top-6">
              <div className="relative flex items-center gap-4 border-b border-white/[0.06] px-5 py-5">
                <div className="pointer-events-none absolute inset-0" style={{ background: `linear-gradient(100deg, color-mix(in srgb, ${teamColour} 18%, transparent), transparent 60%)` }} />
                <div className="relative"><TeamBadge name={sel?.name || '?'} color={teamColour} size={44} /></div>
                <div className="relative min-w-0">
                  <span className="ct-eyebrow block !text-[9px]">Takeover</span>
                  <span className="ct-wide mt-1 block truncate text-[15px] uppercase">{sel?.name || 'No team chosen'}</span>
                  <span className="mt-0.5 block truncate text-[11px] text-[var(--ct-muted)]">Team Principal: {p.principal.trim() || 'unsigned'}</span>
                </div>
              </div>

              {sel ? (
                <dl className="m-0 flex flex-col gap-3 px-5 py-5 text-[12.5px]">
                  <Row icon={<Target size={13} />} label="Board target" value={`${sel.target.label} or better (of ${sel.target.of})`} />
                  <Row icon={<Building2 size={13} />} label="Brief" value={sel.expectation.label} />
                  <Row icon={<Wallet size={13} />} label="Operating budget" value={<Money value={sel.budget} />} />
                  <Row icon={<Cpu size={13} />} label="Power unit" value={sel.powerUnit || 'Customer'} />
                  <Row icon={<UserRound size={13} />} label="Race drivers" value={sel.drivers.map(d => d.name).join(' & ')} />
                  {sel.reserveDriver && <Row icon={<UserRound size={13} />} label="Reserve" value={sel.reserveDriver.name} />}
                </dl>
              ) : (
                <p className="px-5 py-6 text-[12.5px] text-[var(--ct-muted)]">Pick a team to see the board's brief, budget and line-up you'd inherit.</p>
              )}

              <div className="border-t border-white/[0.06] px-5 pb-5 pt-4">
                {p.errorMsg && <div role="alert" className="mb-4 rounded-[6px] border border-[rgba(240,82,82,0.4)] bg-[rgba(240,82,82,0.08)] px-3 py-2.5 text-[12px]">{p.errorMsg}</div>}
                <button type="button" className="ct-cta" onClick={p.onNext} disabled={!canSubmit} aria-describedby="tk-hint">
                  {p.loading ? <><Loader2 size={16} className="animate-spin" /> Processing…</> : <>Next: season setup <ArrowRight size={16} strokeWidth={2.5} /></>}
                </button>
                <p id="tk-hint" className="mt-2.5 min-h-[16px] text-center text-[11px] text-[var(--ct-muted)]">
                  {blocker || <span className="text-[var(--ct-text)]">Ready to sign. Proceed to season rules</span>}
                </p>
              </div>
            </div>
          </motion.aside>
        </div>
      </div>
    </div>
  );
}

function Row({ icon, label, value }: { icon: React.ReactNode; label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <dt className="flex shrink-0 items-center gap-2 text-[var(--ct-muted)]">{icon}{label}</dt>
      <dd className="m-0 text-right">{value}</dd>
    </div>
  );
}
