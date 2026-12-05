import React, { useState } from 'react';
import { Award } from 'lucide-react';
import { getDriverHeadshotUrl } from '../../data/drivers.js';
import { awardHistory } from '../../game/driverOfTheWeek.js';
import { DriverCard } from './DriverCard.tsx';
import { DriverCardProfile } from './DriverCardProfile.tsx';
import { MiniDriverCard } from './MiniDriverCard.tsx';
import { cardModel, type CardDriver } from './driverCardModel.ts';
import { awardCardModel, findGameDriver } from './DriverOfTheWeekReveal.tsx';
import './cardBase.css';
import './driverCards.css';
import './dotw.css';

/**
 * The player's lineup as mini trading cards (rating and name), stacked in the
 * narrow left column of the Drivers screen. Clicking one picks that driver for
 * the panels around it; the link below opens the full card profile.
 */
export function LineupCards({ appState, drivers, selected, onSelect }: { appState: any; drivers: CardDriver[]; selected: number; onSelect: (i: number) => void }) {
  const [profile, setProfile] = useState<CardDriver | null>(null);
  const team = appState.team;
  const reserve = team.reserveDriver;
  const current = drivers[selected];
  const currentModel = current ? cardModel(current, { appState, teamName: team.name }) : null;
  return (
    <section className="dc-scope lc-hand-wrap" aria-label="Driver cards">
      <ul className="lc-minis">
        {drivers.map((d, i) => {
          const isReserve = reserve && d.name === reserve.name;
          const m = cardModel(d, { appState, teamName: team.name, teamColor: team.color, role: isReserve ? 'RES' : 'RACE', fee: null });
          return (
            <li key={d.name}>
              <MiniDriverCard
                model={m}
                headshot={getDriverHeadshotUrl(d)}
                selected={i === selected}
                tag={isReserve ? 'Reserve' : `Seat ${i + 1}`}
                onSelect={() => onSelect(i)}
                label={`${d.name}, overall ${m.ovrText}${m.boost ? `, including a ${m.boost} point Driver of the Week boost` : ''}. ${isReserve ? 'Reserve' : `Race seat ${i + 1}`}. Show their details`}
              />
            </li>
          );
        })}
      </ul>
      {current && (
        <button type="button" className="lc-hand-cta" onClick={() => setProfile(current)}>
          View {current.name.split(' ').slice(-1)[0]}'s card
          {currentModel?.boost ? <span className="lc-hand-boost">+{currentModel.boost} boost · {currentModel.weekendsLeft} weekend left</span> : null}
        </button>
      )}
      <DriverCardProfile appState={appState} driver={profile} teamName={team.name} teamColor={team.color} onClose={() => setProfile(null)} />
    </section>
  );
}

/** Every Driver of the Week award this season, newest first, with inspectable cards. */
export function DriverOfTheWeekHistory({ appState }: { appState: any }) {
  const seasons = [...new Set(awardHistory(appState).map((a: any) => a.season))].sort((a: any, b: any) => b - a) as number[];
  const current = appState.season?.year ?? seasons[0];
  const [season, setSeason] = useState<number>(current);
  const [profile, setProfile] = useState<CardDriver | null>(null);
  const awards = awardHistory(appState, { season });
  const ours = new Set([...(appState.team?.drivers || []), appState.team?.reserveDriver].filter(Boolean).map((d: any) => d.name));

  return (
    <section className="dc-scope lc-history" aria-labelledby="dotw-hist-title">
      <header className="lc-history-head">
        <h3 id="dotw-hist-title" className="dm-below-title !m-0 flex items-center gap-2"><Award size={16} /> Driver of the Week</h3>
        {seasons.length > 1 && (
          <label className="text-[12px] text-[var(--ct-muted)]">Season{' '}
            <select value={season} onChange={e => setSeason(Number(e.target.value))} className="ml-1 rounded border border-white/15 bg-black/40 px-2 py-1 text-white">
              {[...new Set([current, ...seasons])].map(s => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
        )}
      </header>
      <p className="mt-1 text-[12px] text-[var(--ct-muted)]">
        Awarded after each Grand Prix to the driver who most outperformed what was expected from their car and grid slot. The winner gets +2 OVR for the next race weekend only.
      </p>
      {awards.length ? (
        <ul className="lc-awards">
          {awards.map((a: any) => {
            const { driver, model } = awardCardModel(appState, a);
            const live = findGameDriver(appState, a.driver);
            return (
              <li key={a.id} className={ours.has(a.driver) ? 'is-ours' : ''}>
                <div className="lc-award-card">
                  <DriverCard model={model} headshot={getDriverHeadshotUrl(driver)} maxTilt={8}
                    onInspect={live ? () => setProfile(live) : undefined}
                    label={`Driver of the Week, round ${a.round} ${a.raceName}: ${a.driver}`} />
                </div>
                <div className="lc-award-info">
                  <span className="ct-eyebrow">R{a.round} · {a.raceName}</span>
                  <strong>{a.driver}</strong>
                  <span className="text-[var(--ct-muted)]">{a.team}{ours.has(a.driver) ? ' · your driver' : ''}</span>
                  <span className="ct-num">P{a.gridPos} → P{a.finishPos} <em>exp. P{a.expectedPos}</em></span>
                  <span className="ct-num">Score {a.score.toFixed(1)} · +{a.boost} OVR for R{a.appliesTo.round}{a.appliesTo.season !== a.season ? ` (S${a.appliesTo.season})` : ''}</span>
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="mt-3 rounded border border-white/10 px-4 py-3 text-[13px] text-[var(--ct-faint)]">No awards in {season} yet. The first is given after the opening Grand Prix.</p>
      )}
      <DriverCardProfile appState={appState} driver={profile} onClose={() => setProfile(null)} />
    </section>
  );
}
