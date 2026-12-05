import React, { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { Award, TrendingUp, X } from 'lucide-react';
import { useDialogFocus } from '../useDialogFocus.ts';
import { getDriverHeadshotUrl } from '../../data/drivers.js';
import { DEV_ATTRIBUTES, attr, computeOVR } from '../../game/driverDevelopment.js';
import { awardHistory, getActiveBoost } from '../../game/driverOfTheWeek.js';
import { getDriverSeasonSummary } from '../../utils/driverProfileModel.js';
import { DriverCard, Flag } from './DriverCard.tsx';
import { RARITY_INFO, cardModel, type CardDriver } from './driverCardModel.ts';
import { awardCardModel } from './DriverOfTheWeekReveal.tsx';
import './cardBase.css';
import './driverCards.css';
import './dotw.css';

const EASE = [0.22, 1, 0.36, 1] as const;
const RARITY_SPOT: Record<string, string> = { legendary: '#a99bff', elite: '#e2bd62', worldclass: '#b8c7dc', special: '#b79aff', standard: '#d7dbe0', dotw: '#c08cff' };
const pos = (n: any) => (n == null ? 'DNF' : `P${n}`);

/** Career numbers recorded in this save. */
function careerOf(state: any, name: string) {
  const races = (state.raceHistory || []).filter((r: any) => r.driverResults?.some((d: any) => d.name === name));
  const finishes = races.map((r: any) => r.driverResults.find((d: any) => d.name === name)).filter((d: any) => !d.retired && Number.isFinite(d.finishPos));
  return {
    starts: races.length,
    wins: state.driverWins?.[name] || 0,
    podiums: state.driverPodiums?.[name] || 0,
    best: state.bestFinishes?.[name] ?? (finishes.length ? Math.min(...finishes.map((d: any) => d.finishPos)) : null),
    seasons: new Set(races.map((r: any) => r.season)).size,
    awards: awardHistory(state, { driver: name }).length,
  };
}

/** Small SVG line of OVR over recorded weekends (dev.history). */
function Progression({ points }: { points: { label: string; ovr: number }[] }) {
  if (points.length < 2) return <p className="text-[12px] text-[var(--ct-faint)]">Rating progression appears once two weekends are recorded.</p>;
  const w = 320, h = 70, lo = Math.min(...points.map(p => p.ovr)) - 1, hi = Math.max(...points.map(p => p.ovr)) + 1;
  const x = (i: number) => (i / (points.length - 1)) * w;
  const y = (v: number) => h - ((v - lo) / (hi - lo || 1)) * h;
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.ovr).toFixed(1)}`).join(' ');
  return (
    <svg viewBox={`-4 -6 ${w + 8} ${h + 12}`} className="h-[82px] w-full" role="img" aria-label={`Overall from ${points[0].ovr} to ${points[points.length - 1].ovr} across ${points.length} weekends`}>
      <path d={d} fill="none" stroke="var(--ct-team)" strokeWidth="2" strokeLinejoin="round" />
      {points.map((p, i) => <circle key={i} cx={x(i)} cy={y(p.ovr)} r="2.5" fill="#fff"><title>{p.label}: {p.ovr}</title></circle>)}
    </svg>
  );
}

type Props = { appState: any; driver: CardDriver | null; teamName?: string | null; teamColor?: string | null; onClose: () => void };

/**
 * In-game driver profile around the trading card: effective rating with any
 * Driver of the Week boost, all eight attributes, season and career record,
 * rating progression and award history. Read-only.
 */
export function DriverCardProfile(props: Props) {
  return createPortal(<AnimatePresence>{props.driver && <ProfileDialog key={props.driver.name} {...props} driver={props.driver} />}</AnimatePresence>, document.body);
}

function ProfileDialog({ appState, driver, teamName, teamColor, onClose }: Props & { driver: CardDriver }) {
  const panel = useRef<HTMLDivElement>(null);
  useDialogFocus(true, panel, onClose);
  const [inspect, setInspect] = useState<any>(null);

  const m = cardModel(driver, { appState, teamName, teamColor, fee: null });
  const active = getActiveBoost(appState, driver.name);
  const base = computeOVR(driver);
  const season = getDriverSeasonSummary(appState, driver.name);
  const career = careerOf(appState, driver.name);
  const dev = (driver as any).dev;
  const prog = (dev?.history || []).filter((h: any) => Number.isFinite(h.ovr)).slice(-16).map((h: any) => ({ label: h.kind === 'season' ? `S${h.season} end` : `S${h.season} R${h.round}`, ovr: h.ovr }));
  const awards = awardHistory(appState, { driver: driver.name });
  const shown = inspect ? awardCardModel(appState, inspect).model : m;

  return (
    <motion.div
      className="dc-scope dc-modal-backdrop flex items-start justify-center overflow-y-auto p-4 sm:items-center sm:p-8"
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: 0.18 } }}
      onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <motion.div
        ref={panel} role="dialog" aria-modal="true" aria-labelledby="dcp-name"
        className="ct-panel relative grid w-full max-w-[1040px] gap-8 overflow-hidden p-6 sm:p-8 md:grid-cols-[minmax(0,300px)_minmax(0,1fr)]"
        style={{ ['--dc-spot' as string]: RARITY_SPOT[shown.rarity], ['--ct-team' as string]: m.color }}
        initial={{ opacity: 0, y: 24, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 12, scale: 0.98, transition: { duration: 0.16 } }} transition={{ duration: 0.45, ease: EASE }}
      >
        <span className="dc-modal-spot hidden md:block" aria-hidden />
        <button type="button" onClick={onClose} aria-label="Close profile" className="absolute right-4 top-4 z-10 inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-white/10 bg-black/40 text-[var(--ct-muted)] hover:text-white">
          <X size={16} />
        </button>

        <div className="relative mx-auto w-full max-w-[280px] md:max-w-none">
          <motion.div key={shown.award?.id ?? 'current'} initial={{ rotateY: -24, opacity: 0 }} animate={{ rotateY: 0, opacity: 1 }} transition={{ duration: 0.6, ease: EASE }} style={{ transformPerspective: 1000 }}>
            <DriverCard model={shown} headshot={getDriverHeadshotUrl(driver)} maxTilt={12} />
          </motion.div>
          {inspect && (
            <button type="button" onClick={() => setInspect(null)} className="mt-3 w-full cursor-pointer text-center text-[12px] text-[var(--ct-muted)] underline underline-offset-4 hover:text-white">
              Back to current card
            </button>
          )}
        </div>

        <div className="relative flex min-w-0 flex-col gap-6">
          <header>
            <span className="ct-eyebrow">{RARITY_INFO[m.rarity].label} card · {m.team}</span>
            <h3 id="dcp-name" className="mt-2">
              {m.first && <span className="block text-[15px] text-[var(--ct-muted)]">{m.first}</span>}
              <span className="ct-wide block pr-10 text-[clamp(22px,2.6vw,34px)] uppercase leading-none [overflow-wrap:anywhere]">{m.last}</span>
            </h3>
            <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-[var(--ct-muted)]">
              {m.nationality && <span className="inline-flex items-center gap-1.5"><Flag code={m.nationality.code} width={18} />{m.nationality.country}</span>}
              {m.number && <span>#{m.number}</span>}
              {m.age && <span>Age {m.age}</span>}
              {m.contractYears != null && <span>{m.contractYears} season{m.contractYears === 1 ? '' : 's'} on contract</span>}
            </p>
          </header>

          {/* Rating */}
          <section aria-label="Overall rating" className="flex flex-wrap items-center gap-4 rounded-md border border-white/10 bg-white/[0.02] px-4 py-3">
            <div>
              <span className="ct-eyebrow">Overall</span>
              <p className="ct-num mt-1 text-[26px] leading-none text-white">
                {active ? <><span className="text-[var(--ct-muted)]">OVR {base}</span> <span className="text-[var(--ct-faint)]">→</span> OVR {base + active.amount}</> : <>OVR {base}</>}
              </p>
            </div>
            {active ? (
              <div className="dotw-boost !mt-0 flex-1">
                <TrendingUp size={16} />
                <span><strong>+{active.amount} Driver of the Week</strong> · base {base}, bonus +{active.amount}, effective {base + active.amount}</span>
                <em>{active.weekendsLeft} race weekend{active.weekendsLeft === 1 ? '' : 's'} remaining · from S{active.award.season} R{active.award.round} {active.award.raceName}</em>
              </div>
            ) : (
              <p className="flex-1 text-[12px] text-[var(--ct-faint)]">No temporary boosts or penalties active.</p>
            )}
          </section>

          {/* Attributes */}
          <section aria-labelledby="dcp-attrs">
            <h4 id="dcp-attrs" className="ct-eyebrow">Attributes{active ? ` · shown without the +${active.amount} weekend boost` : ''}</h4>
            <ul className="mt-3 grid gap-x-6 gap-y-2.5 sm:grid-cols-2">
              {DEV_ATTRIBUTES.map(a => {
                const v = Math.round(attr(driver, a.key));
                return (
                  <li key={a.key} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 text-[13px]">
                    <span className="text-[var(--ct-muted)]">{a.label}</span>
                    <span className="ct-num">{v}</span>
                    <span className="dc-bar col-span-2"><span className="absolute inset-y-0 left-0 rounded-[2px]" style={{ width: `${v}%`, background: v >= 93 ? 'var(--ct-green)' : v >= 85 ? 'var(--ct-team)' : '#8e8e94' }} /></span>
                  </li>
                );
              })}
            </ul>
          </section>

          {/* Season + career */}
          <section className="grid gap-4 sm:grid-cols-2">
            <div>
              <h4 className="ct-eyebrow">This season</h4>
              <dl className="mt-2 grid grid-cols-3 gap-2 text-[12px]">
                {[['Starts', season.starts], ['Points', season.points], ['Wins', season.wins], ['Podiums', season.podiums], ['Poles', season.poles], ['Avg finish', season.avgFinish ?? '–']].map(([k, v]) => (
                  <div key={k as string} className="rounded border border-white/10 px-2 py-1.5"><dt className="text-[var(--ct-faint)]">{k}</dt><dd className="ct-num m-0 text-[15px] text-white">{v as any}</dd></div>
                ))}
              </dl>
            </div>
            <div>
              <h4 className="ct-eyebrow">Career in this save</h4>
              <dl className="mt-2 grid grid-cols-3 gap-2 text-[12px]">
                {[['Starts', career.starts], ['Wins', career.wins], ['Podiums', career.podiums], ['Best', career.best ? `P${career.best}` : '–'], ['Seasons', career.seasons], ['DOTW', career.awards]].map(([k, v]) => (
                  <div key={k as string} className="rounded border border-white/10 px-2 py-1.5"><dt className="text-[var(--ct-faint)]">{k}</dt><dd className="ct-num m-0 text-[15px] text-white">{v as any}</dd></div>
                ))}
              </dl>
            </div>
          </section>

          <section className="grid gap-4 sm:grid-cols-2">
            <div>
              <h4 className="ct-eyebrow">Recent results</h4>
              {season.form?.length ? (
                <ul className="mt-2 grid gap-1 text-[12px]">
                  {season.form.slice(-5).reverse().map((f: any) => (
                    <li key={f.round} className="flex justify-between gap-3"><span className="truncate text-[var(--ct-muted)]">R{f.round} {f.name}</span><span className="ct-num whitespace-nowrap">{f.grid ? `P${f.grid} → ` : ''}{pos(f.pos)}{f.points ? ` · ${f.points} pts` : ''}</span></li>
                  ))}
                </ul>
              ) : <p className="mt-2 text-[12px] text-[var(--ct-faint)]">No races this season yet.</p>}
            </div>
            <div>
              <h4 className="ct-eyebrow">Rating progression</h4>
              <div className="mt-2"><Progression points={prog} /></div>
            </div>
          </section>

          {/* Awards */}
          <section aria-labelledby="dcp-awards">
            <h4 id="dcp-awards" className="ct-eyebrow flex items-center gap-1.5"><Award size={12} /> Driver of the Week awards</h4>
            {awards.length ? (
              <ul className="mt-2 grid gap-1.5">
                {awards.map((a: any) => (
                  <li key={a.id}>
                    <button type="button" onClick={() => setInspect(inspect?.id === a.id ? null : a)} aria-pressed={inspect?.id === a.id}
                      className={`grid w-full cursor-pointer grid-cols-[minmax(0,1fr)_auto] gap-3 rounded border px-3 py-2 text-left text-[12px] hover:border-[#c08cff]/60 ${inspect?.id === a.id ? 'border-[#c08cff]/70 bg-[#c08cff]/10' : 'border-white/10'}`}>
                      <span className="truncate"><b className="font-normal text-white">S{a.season} R{a.round}</b> <span className="text-[var(--ct-muted)]">{a.raceName}</span></span>
                      <span className="ct-num whitespace-nowrap text-[var(--ct-muted)]">P{a.gridPos} → P{a.finishPos} · exp. P{a.expectedPos} · {a.score.toFixed(1)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : <p className="mt-2 text-[12px] text-[var(--ct-faint)]">No awards yet.</p>}
          </section>
        </div>
      </motion.div>
    </motion.div>
  );
}
