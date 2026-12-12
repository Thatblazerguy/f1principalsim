import React, { useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { AlertTriangle, UserCheck, Users, GraduationCap } from 'lucide-react';
import { ABSENCE_REASONS, nominateSubstitute, substituteOptions, substitutionsForRound, eventsForRound } from '../../game/driverAvailability.js';
import { rookieStore } from '../../game/rookieFp1.js';
import { getDriverHeadshotUrl } from '../../data/drivers.js';
import { teamColor } from '../session/kit.tsx';
import { btn, btnClass } from '../HubLayout.tsx';
import { useDialogFocus } from '../useDialogFocus.ts';
import { usePrefersReducedMotion } from '../driverToolsMotion.ts';
import './availability.css';

/*
 * A race driver can't attend the weekend (game/driverAvailability.js). The
 * player must nominate a one-weekend replacement before the first session;
 * the dialog can't be dismissed without one. Nothing about contracts changes.
 */

const EASE = [0.22, 1, 0.36, 1] as const;
const SOURCE: Record<string, { label: string; icon: any }> = {
  reserve: { label: 'Reserve driver', icon: UserCheck },
  academy: { label: 'Academy', icon: GraduationCap },
  free: { label: 'One-weekend call-up', icon: Users },
};

export function EmergencyNomination({ appState, event, round, onNominated }: { appState: any; event: any; round: any; onNominated: (name: string) => void }) {
  const reduced = usePrefersReducedMotion();
  const ref = useRef<HTMLDivElement | null>(null);
  const options = useMemo(() => substituteOptions(appState, event), [appState, event]);
  const [pick, setPick] = useState<string | null>(() => event.suggested && options.some((o: any) => o.driver.name === event.suggested) ? event.suggested : options[0]?.driver.name ?? null);
  const [error, setError] = useState('');
  // Mandatory choice: Escape does not close it
  useDialogFocus(true, ref, () => {});
  const reason = ABSENCE_REASONS[event.reason as keyof typeof ABSENCE_REASONS] || ABSENCE_REASONS.family;
  const teamOptions = options.filter((o: any) => o.source !== 'free');
  const freeOptions = options.filter((o: any) => o.source === 'free').slice(0, 6);

  const confirm = () => {
    if (!pick) return;
    const res = nominateSubstitute(appState, event.id, pick);
    if (!res.ok) { setError(res.error || 'That driver cannot stand in.'); return; }
    onNominated(pick);
  };

  const group = (title: string, list: any[]) => list.length > 0 && (
    <div>
      <p className="av-group">{title}</p>
      <ul className="av-options" role="radiogroup" aria-label={title}>
        {list.map((o: any) => {
          const S = SOURCE[o.source] || SOURCE.free;
          return (
            <li key={o.driver.name}>
              <button type="button" role="radio" aria-checked={pick === o.driver.name} className="av-opt" onClick={() => { setPick(o.driver.name); setError(''); }}>
                <img src={getDriverHeadshotUrl(o.driver)} alt="" loading="lazy" />
                <span style={{ minWidth: 0 }}>
                  <b>{o.driver.name}</b>
                  <em><S.icon size={10} strokeWidth={1.8} style={{ verticalAlign: '-1px', marginRight: 4 }} />{S.label}{o.driver.age ? ` · ${o.driver.age}` : ''}</em>
                </span>
                <span className="av-ovr" title="Overall rating">{o.ovr}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );

  return (
    <div className="av-scrim">
      <motion.div ref={ref} className="av-dialog" role="dialog" aria-modal="true" aria-labelledby="av-title" aria-describedby="av-msg"
        initial={reduced ? false : { opacity: 0, y: 16, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={{ duration: 0.32, ease: EASE }}>
        <div className="av-hero">
          <div className="av-hero-img">
            <img src={getDriverHeadshotUrl(event.driver)} alt="" />
            <span>Unavailable</span>
          </div>
          <div>
            <p className="av-kicker"><AlertTriangle size={12} strokeWidth={1.8} />{reason.label} · {round?.name}</p>
            <h2 id="av-title" className="av-title">{event.driver} will miss this weekend</h2>
            <p id="av-msg" className="av-msg">
              {event.reason === 'family'
                ? `Your driver has had a family emergency and is unable to attend this race weekend. You must nominate a replacement driver.`
                : `${reason.message(event.driver)} You must nominate a replacement driver.`}
            </p>
          </div>
        </div>
        <div className="av-body">
          {group('From your team', teamOptions)}
          {group(teamOptions.length ? 'Or call up a free agent for the weekend' : 'Free agents available for the weekend', freeOptions)}
          {!options.length && <p className="av-msg">No eligible driver is available.</p>}
        </div>
        <div className="av-foot">
          <p>The replacement drives practice, qualifying{round?.sprint ? ', the sprint' : ''} and the race, and scores for themselves and the team. {event.driver.split(' ').slice(-1)[0]}'s contract is unchanged; they return once available.</p>
          {error && <p className="av-err" role="alert">{error}</p>}
          <button type="button" className={btnClass('primary')} style={btn('primary', 'md')} disabled={!pick} onClick={confirm}>
            {pick ? `Nominate ${pick.split(' ').slice(-1)[0]}` : 'Choose a driver'}
          </button>
        </div>
      </motion.div>
    </div>
  );
}

/** Every driver change on the grid this weekend: stand-ins (all sessions) and FP1 rookies. */
export function WeekendLineupChanges({ appState, round, teams }: { appState: any; round: number; teams: any[] }) {
  const subs = substitutionsForRound(appState, round);
  const events = eventsForRound(appState, round);
  const plans = rookieStore(appState).plans?.[round] || {};
  const player = appState.team?.name;
  const chips: { key: string; team: string; text: React.ReactNode; tag: string }[] = [];
  for (const [team, list] of Object.entries(subs) as [string, any[]][]) {
    for (const c of list) {
      const ev = events.find((e: any) => e.id === c.eventId);
      chips.push({ key: `s-${c.eventId}`, team, tag: c.pending ? 'Awaiting nomination' : ev?.reason === 'family' ? 'Family emergency' : 'Personal', text: c.pending ? <><b>{c.out}</b> out</> : <><b>{c.in}</b> for {c.out.split(' ').slice(-1)[0]}</> });
    }
  }
  for (const [team, list] of Object.entries(plans) as [string, any[]][]) {
    const t = teams.find((x: any) => x.name === team);
    for (const p of list) chips.push({ key: `r-${team}-${p.seat}`, team, tag: 'FP1 rookie', text: <><b>{p.rookie}</b> for {(t?.drivers?.[p.seat]?.name || '').split(' ').slice(-1)[0]}</> });
  }
  if (!chips.length) return null;
  chips.sort((a, b) => (b.team === player ? 1 : 0) - (a.team === player ? 1 : 0));
  return (
    <div className="av-strip" role="note" aria-label="Driver changes this weekend">
      <strong><Users size={13} strokeWidth={1.6} />Driver changes</strong>
      {chips.map((c) => (
        <span key={c.key} className={`av-chip ${c.team === player ? 'is-mine' : ''}`} style={{ ['--tc' as any]: teamColor(c.team, player) }} title={c.team}>
          {c.text}<i>{c.tag}</i>
        </span>
      ))}
    </div>
  );
}
