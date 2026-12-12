import React, { useState } from 'react';
import { GraduationCap, CalendarClock, ShieldAlert, Users, CheckCircle2, AlertTriangle } from 'lucide-react';
import {
  complianceFor, rookieStore, planFor, setPlayerRookie, eligibleRookies, forcedSeats, fp1SessionsLeft, fp1Locked, enginePartners, rookieSourceLabel,
  REQUIRED_PER_SEAT, MISSED_OUTING_FINE, ROOKIE_GROUPS,
} from '../../game/rookieFp1.js';
import { raceSeatDrivers, ABSENCE_REASONS } from '../../game/driverAvailability.js';
import { teamColor } from '../session/kit.tsx';
import '../availability/availability.css';

/*
 * My Team → Rookie FP1. The season's mandatory rookie running per race seat:
 * done, planned and still owed, a planner for the coming rounds, how the rest
 * of the grid is doing, and this season's driver absences.
 */

const PLAN_AHEAD = 8;
const short = (n?: string | null) => (n ? n.split(' ').slice(-1)[0] : '');

/** Outings still owed by the player's team, for the tab badge. */
export function rookieOutstanding(appState: any) {
  if (!appState?.team) return 0;
  return complianceFor(appState, appState.team.name).owed;
}

export function RookieTracker({ appState, onPersist }: { appState: any; onPersist: () => Promise<void> }) {
  const [, bump] = useState(0);
  const [error, setError] = useState('');
  const team = appState.team;
  const year = appState.season?.year || 1;
  const cal: any[] = appState.season?.calendar || [];
  const current = appState.season?.round || 1;
  const comp = complianceFor(appState, team.name);
  const seats = raceSeatDrivers(appState, team);
  const left = fp1SessionsLeft(appState, current);
  const forced = new Set(forcedSeats(appState, team.name, current));
  const y = rookieStore(appState);
  const plannedAhead = (seat: number) => cal.filter((r) => r.round >= current && planFor(appState, r.round, team.name).some((p: any) => p.seat === seat));
  const pct = comp.done / comp.required;
  const status = comp.complete ? 'ok' : forced.size ? 'late' : 'due';
  const upcoming = cal.filter((r) => r.round >= current && !fp1Locked(appState, r.round)).slice(0, PLAN_AHEAD);
  const lastFines = (appState.rookieFp1?.seasons?.[year - 1]?.fines || []).filter((f: any) => f.isPlayer);
  const absences = (appState.driverAvailability?.events || []).filter((e: any) => e.season === year).slice().reverse();
  const allTeams = [team, ...(appState.aiTeams || [])];
  const partners = enginePartners(appState, team).map((t: any) => t.name);
  const pool = eligibleRookies(appState, team, { exclude: new Set(seats.map((d: any) => d.name)) });

  const change = async (round: number, seat: number, name: string) => {
    const res = setPlayerRookie(appState, round, seat, name || null, seats);
    setError(res.ok ? '' : res.error || 'That rookie cannot run.');
    if (res.ok) { bump((n) => n + 1); await onPersist(); }
  };

  return (
    <div className="rk-grid">
      <div className="mt-col">
        <section className="mt-panel">
          <div className="rk-sum">
            <div className="rk-ring" aria-label={`${comp.done} of ${comp.required} rookie outings done`}>
              <svg width="96" height="96" viewBox="0 0 96 96" aria-hidden>
                <circle cx="48" cy="48" r="40" fill="none" stroke="rgba(var(--ink),0.1)" strokeWidth="8" />
                <circle cx="48" cy="48" r="40" fill="none" stroke={comp.complete ? 'var(--hub-pos)' : status === 'late' ? 'var(--hub-neg)' : 'var(--tm, var(--hub-warn))'} strokeWidth="8" strokeLinecap="round"
                  strokeDasharray={`${2 * Math.PI * 40}`} strokeDashoffset={`${2 * Math.PI * 40 * (1 - pct)}`} style={{ transition: 'stroke-dashoffset 600ms cubic-bezier(0.22,1,0.36,1)' }} />
              </svg>
              <b>{comp.done}/{comp.required}</b>
            </div>
            <div>
              <p className="mt-kicker">Season {year} · FIA requirement</p>
              <h3 className="mt-h3" style={{ marginBottom: 6, display: 'flex', alignItems: 'center', gap: 8 }}><GraduationCap size={15} strokeWidth={1.6} />Rookie FP1 running</h3>
              <span className={`rk-status is-${status}`}>
                {comp.complete ? <><CheckCircle2 size={12} strokeWidth={2} />Requirement met</> : status === 'late' ? <><AlertTriangle size={12} strokeWidth={2} />Outing due at the next FP1</> : <><CalendarClock size={12} strokeWidth={2} />{comp.owed} outing{comp.owed === 1 ? '' : 's'} outstanding</>}
              </span>
              <p className="mt-muted">Each race seat must be handed to a rookie (no more than two Grand Prix starts) in at least {REQUIRED_PER_SEAT} FP1 sessions. {left} FP1 session{left === 1 ? '' : 's'} left this season. Outings still owed at the end of the season cost ${MISSED_OUTING_FINE}M each.</p>
            </div>
          </div>

          <div className="rk-seats">
            {[0, 1].map((seat) => {
              const s = comp.seats[seat];
              const planned = plannedAhead(seat);
              const slots = Array.from({ length: Math.max(REQUIRED_PER_SEAT, s.done) }, (_, k) => {
                const done = s.outings[k];
                if (done) return { kind: 'done', a: done };
                const p = planned[k - s.done];
                return p ? { kind: 'planned', round: p, rookie: planFor(appState, p.round, team.name).find((x: any) => x.seat === seat)?.rookie } : { kind: 'owed' };
              });
              return (
                <article key={seat} className={`rk-seat ${s.owed && !planned.length ? 'is-owed' : ''}`}>
                  <header><b>Car {seat + 1} · {seats[seat]?.name || 'Vacant'}</b><span className="mt-muted" style={{ margin: 0 }}>{Math.min(s.done, s.required)}/{s.required}</span></header>
                  <div className="rk-slots">
                    {slots.map((sl: any, k) => sl.kind === 'done'
                      ? <div key={k} className="rk-slot is-done"><b>{sl.a.rookie}</b>R{sl.a.round} · {cal.find((r) => r.round === sl.a.round)?.name?.replace(' Grand Prix', '') || ''}</div>
                      : sl.kind === 'planned'
                        ? <div key={k} className="rk-slot is-planned"><b>{sl.rookie}</b>Planned · R{sl.round.round}</div>
                        : <div key={k} className="rk-slot">Outstanding</div>)}
                  </div>
                  {forced.has(seat) && <p className="av-due">Can't be put off: a rookie must drive this car at the next FP1.</p>}
                </article>
              );
            })}
          </div>
        </section>

        <section className="mt-panel">
          <h3 className="mt-h3" style={{ display: 'flex', alignItems: 'center', gap: 8 }}><CalendarClock size={14} strokeWidth={1.6} />Plan outings</h3>
          {upcoming.length ? (
            <ul className="rk-plan">
              <li className="is-head"><span>Round</span><span>Car 1 · {short(seats[0]?.name)}</span><span>Car 2 · {short(seats[1]?.name)}</span></li>
              {upcoming.map((r) => {
                const plan = planFor(appState, r.round, team.name);
                return (
                  <li key={r.round}>
                    <span title={r.name}>R{r.round} {r.name.replace(' Grand Prix', '')}{r.sprint && appState.season?.rules?.sprints !== false ? <em>Sprint</em> : null}</span>
                    {[0, 1].map((seat) => {
                      const cur = plan.find((p: any) => p.seat === seat)?.rookie || '';
                      const other = plan.filter((p: any) => p.seat !== seat).map((p: any) => p.rookie);
                      const options = eligibleRookies(appState, team, { exclude: new Set([...seats.map((d: any) => d.name), ...other]), round: r.round });
                      return (
                        <select key={seat} className={`av-select ${cur ? 'is-set' : ''}`} value={cur} onChange={(e) => change(r.round, seat, e.target.value)} aria-label={`Round ${r.round}, car ${seat + 1} FP1 driver`}>
                          <option value="">Race driver</option>
                          {(['contracted', 'academy', 'loan'] as const).map((g) => {
                            const list = options.filter((o: any) => o.group === g);
                            return list.length ? (
                              <optgroup key={g} label={ROOKIE_GROUPS[g].label}>
                                {list.map((o: any) => <option key={o.driver.name} value={o.driver.name}>{o.driver.name} · {rookieSourceLabel(o)} · {o.ovr}</option>)}
                              </optgroup>
                            ) : null;
                          })}
                        </select>
                      );
                    })}
                  </li>
                );
              })}
            </ul>
          ) : <p className="mt-empty">No FP1 sessions left to plan this season.</p>}
          {error && <p className="mt-err" role="alert">{error}</p>}
          <p className="mt-muted">Both cars can run a rookie at the same FP1. Rookies must be under contract to {team.name}, signed from your youth academy, or loaned from a team with the same power unit{partners.length ? ` (${partners.join(', ')})` : ''}. {pool.length} eligible now: {(['contracted', 'academy', 'loan'] as const).map((g) => `${pool.filter((o: any) => o.group === g).length} ${ROOKIE_GROUPS[g].label.toLowerCase()}`).join(', ')}.</p>
          {!pool.length && <p className="mt-err">No eligible rookie: sign an 18+ junior to the academy or reserve seat, or these outings will be fined.</p>}
        </section>
      </div>

      <div className="mt-col">
        <section className="mt-panel">
          <h3 className="mt-h3" style={{ display: 'flex', alignItems: 'center', gap: 8 }}><ShieldAlert size={14} strokeWidth={1.6} />Grid compliance</h3>
          <table className="rk-table">
            <tbody>
              {allTeams.map((t: any) => {
                const c = complianceFor(appState, t.name);
                return (
                  <tr key={t.name}>
                    <td style={{ width: '42%' }}><span style={{ display: 'inline-block', width: 3, height: 10, borderRadius: 2, background: teamColor(t.name, team.name), marginRight: 8 }} />{t.name}</td>
                    <td><span className="rk-bar" aria-hidden>{c.seats.flatMap((s: any) => Array.from({ length: REQUIRED_PER_SEAT }, (_, k) => <i key={`${s.seat}-${k}`} className={k < s.done ? 'is-done' : ''} />))}</span></td>
                    <td>{c.done}/{c.required}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>

        <section className="mt-panel">
          <h3 className="mt-h3" style={{ display: 'flex', alignItems: 'center', gap: 8 }}><Users size={14} strokeWidth={1.6} />Driver absences · Season {year}</h3>
          {absences.length ? (
            <ul className="rk-log">
              {absences.map((e: any) => (
                <li key={e.id}>
                  <span><b>{e.substitute || '–'}</b> for {e.driver} <span style={{ color: 'var(--t3)' }}>· {e.team}</span></span>
                  <span style={{ color: 'var(--t3)', whiteSpace: 'nowrap' }}>R{e.round} · {(ABSENCE_REASONS as any)[e.reason]?.label || e.reason}</span>
                </li>
              ))}
            </ul>
          ) : <p className="mt-empty">Every driver has been available this season.</p>}
        </section>

        {lastFines.length > 0 && (
          <section className="mt-panel">
            <h3 className="mt-h3">Season {year - 1} penalty</h3>
            <p className="mt-muted" style={{ marginTop: 0 }}>{lastFines[0].owed} rookie outing{lastFines[0].owed === 1 ? '' : 's'} missed: ${lastFines[0].fine}M fine.</p>
          </section>
        )}
        {y.fines?.some((f: any) => f.isPlayer) && (
          <section className="mt-panel"><p className="mt-muted" style={{ marginTop: 0 }}>Season {year} assessed: ${y.fines.find((f: any) => f.isPlayer).fine}M fine for outings missed.</p></section>
        )}
      </div>
    </div>
  );
}
