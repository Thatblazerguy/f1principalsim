import React, { useState } from 'react';
import { GraduationCap, Check } from 'lucide-react';
import {
  complianceFor, eligibleRookies, planFor, setPlayerRookie, forcedSeats, fp1SessionsLeft, enginePartners,
  REQUIRED_PER_SEAT, ROOKIE_GROUPS, rookieSourceLabel,
} from '../../game/rookieFp1.js';
import { getDriverHeadshotUrl } from '../../data/drivers.js';
import { teamColor } from '../session/kit.tsx';
import './availability.css';

/*
 * FP1 plan: which race seat (if any) a rookie takes over for this session.
 * Both cars can run a rookie at the same FP1. Rookies come from the team's
 * contracted drivers, the youth academy, or on loan from a team with the same
 * power unit (game/rookieFp1.js). Seats whose outings can't be put off any
 * longer are highlighted, and FP1 won't start until they have a rookie.
 */

const GROUP_ORDER = ['contracted', 'academy', 'loan'] as const;

export function RookieFp1Panel({ appState, round, baseDrivers, onChanged }: { appState: any; round: any; baseDrivers: any[]; onChanged?: () => void }) {
  const [error, setError] = useState('');
  const [open, setOpen] = useState<number | null>(null);
  const team = appState.team;
  if (!team || !round) return null;
  const comp = complianceFor(appState, team.name);
  const plan = planFor(appState, round.round, team.name);
  const forced = new Set(forcedSeats(appState, team.name, round.round));
  const left = fp1SessionsLeft(appState, round.round);
  const seatNames = baseDrivers.map((d: any) => d.name);
  const partners = enginePartners(appState, team).map((t: any) => t.name);
  // Everyone the team could field at this FP1 (the other car's pick is shown, not hidden)
  const options = eligibleRookies(appState, team, { exclude: new Set(seatNames), round: round.round });

  const change = (seat: number, value: string | null) => {
    const res = setPlayerRookie(appState, round.round, seat, value, baseDrivers);
    setError(res.ok ? '' : res.error || 'That rookie cannot run.');
    if (res.ok) { setOpen(null); onChanged?.(); }
  };

  // Fill every car without a rookie with the best one still free (own drivers before loans)
  const fillBoth = () => {
    const taken = new Set(plan.map((p: any) => p.rookie));
    for (let seat = 0; seat < Math.min(2, baseDrivers.length); seat++) {
      if (plan.some((p: any) => p.seat === seat)) continue;
      const pick = options.find((o: any) => !taken.has(o.driver.name));
      if (!pick) { setError('Not enough eligible rookies to fill both cars.'); break; }
      const res = setPlayerRookie(appState, round.round, seat, pick.driver.name, baseDrivers);
      if (!res.ok) { setError(res.error || 'Could not place that rookie.'); break; }
      taken.add(pick.driver.name);
    }
    setOpen(null);
    onChanged?.();
  };

  const counts = GROUP_ORDER.map((g) => ({ g, n: options.filter((o: any) => o.group === g).length }));

  return (
    <section className={`av-rookie ${forced.size ? 'is-due' : ''}`} aria-label="Rookie FP1 outing">
      <div className="av-rookie-head">
        <h3><GraduationCap size={15} strokeWidth={1.6} />Rookie running · {comp.done}/{comp.required} outings this season</h3>
        <p>Each race seat must go to a rookie in {REQUIRED_PER_SEAT} FP1 sessions. {left} FP1 session{left === 1 ? '' : 's'} left including this one.</p>
      </div>
      <div className="av-rookie-bar">
        <span className="av-src-legend">
          {options.length} eligible rookie{options.length === 1 ? '' : 's'}
          {counts.filter((c) => c.n).map((c) => <span key={c.g}>{c.n} {ROOKIE_GROUPS[c.g].label.toLowerCase()}</span>)}
        </span>
        {options.length >= 2 && plan.length < 2 && (
          <button type="button" className="av-mini-btn" onClick={fillBoth}>Rookies in both cars</button>
        )}
      </div>
      <div className="av-seats">
        {baseDrivers.slice(0, 2).map((d: any, seat: number) => {
          const s = comp.seats[seat];
          const current = plan.find((p: any) => p.seat === seat)?.rookie || '';
          const otherSeat = plan.find((p: any) => p.seat !== seat);
          const chosen = options.find((o: any) => o.driver.name === current);
          const isOpen = open === seat;
          return (
            <div key={d.name} className={`av-seat ${forced.has(seat) && !current ? 'is-forced' : ''}`}>
              <div className="av-seat-top">
                <b>Car {seat + 1} · {d.name}</b>
                <span className="av-dots" aria-label={`${s.done} of ${s.required} rookie outings`}>
                  {Array.from({ length: s.required }, (_, k) => <i key={k} className={k < s.done ? 'is-done' : ''} />)}
                </span>
              </div>
              <button type="button" className={`av-current ${current ? 'is-rookie' : ''}`} aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : seat)}>
                <img src={getDriverHeadshotUrl(chosen?.driver || d)} alt="" loading="lazy" />
                <span>
                  <b>{current || d.name}</b>
                  <em>{current ? `Rookie · ${rookieSourceLabel(chosen)}` : 'Race driver keeps the car'}</em>
                </span>
                <span className="av-change">{isOpen ? 'Close' : 'Change'}</span>
              </button>
              {isOpen && (
                <div className="av-pick" role="radiogroup" aria-label={`FP1 driver for car ${seat + 1}`}>
                  <button type="button" role="radio" aria-checked={!current} className="av-pick-row" onClick={() => change(seat, null)}>
                    <img src={getDriverHeadshotUrl(d)} alt="" loading="lazy" />
                    <span><b>{d.name}</b><em>Race driver</em></span>
                    <strong>{!current ? <Check size={14} strokeWidth={2} /> : null}</strong>
                  </button>
                  {GROUP_ORDER.map((g) => {
                    const list = options.filter((o: any) => o.group === g);
                    return (
                      <div key={g} className="av-pick-group">
                        <p className="av-pick-h">{ROOKIE_GROUPS[g].label}<span>{g === 'loan' ? (partners.length ? partners.join(', ') : 'No other team runs your power unit') : ROOKIE_GROUPS[g].detail}</span></p>
                        {list.length ? list.map((o: any) => {
                          const inOther = otherSeat?.rookie === o.driver.name;
                          const on = current === o.driver.name;
                          return (
                            <button key={o.driver.name} type="button" role="radio" aria-checked={on} disabled={inOther}
                              className="av-pick-row" onClick={() => change(seat, o.driver.name)}>
                              <img src={getDriverHeadshotUrl(o.driver)} alt="" loading="lazy" />
                              <span>
                                <b>{o.driver.name}</b>
                                <em>
                                  {g === 'loan' && <i className="av-team-dot" style={{ background: teamColor(o.from, team.name) }} />}
                                  {inOther ? `In car ${2 - seat}` : rookieSourceLabel(o)}{o.driver.age ? ` · ${o.driver.age}` : ''}
                                </em>
                              </span>
                              <strong>{on ? <Check size={14} strokeWidth={2} /> : o.ovr}</strong>
                            </button>
                          );
                        }) : <p className="av-pick-empty">{g === 'academy' ? 'No academy driver is eligible yet (18+, two Grand Prix starts or fewer).' : 'None eligible.'}</p>}
                      </div>
                    );
                  })}
                </div>
              )}
              {forced.has(seat) && !current && <p className="av-due">Outing due now: {s.owed} still owed with {left} FP1 left.</p>}
            </div>
          );
        })}
      </div>
      {error && <p className="av-due" role="alert">{error}</p>}
    </section>
  );
}
