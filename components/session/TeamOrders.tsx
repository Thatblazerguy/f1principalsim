import React, { useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Radio, X } from 'lucide-react';
import { TEAM_ORDERS, activeOrdersFor, orderPair } from '../../game/strategy/teamOrders.js';
import { Panel, carCode } from './kit.tsx';

/*
 * Team orders for the player's two cars (game/strategy/teamOrders.js).
 * Orders go to the sim as ORDER commands, take effect from the next lap and
 * are logged with the race, so a refreshed page resumes with them in place.
 * The team radio (TEAM_ORDER events) shows as a toast and a short log.
 */

const TEAM_KEYS = ['HOLD', 'SWAP', 'RACE'] as const;
const DRIVER_KEYS = ['DEFEND', 'PUSH', 'MANAGE'] as const;
const TEAM_STATUS: Record<string, string> = { HOLD: 'Holding position', SWAP_YIELD: 'Letting teammate by', SWAP_PASS: 'Passing teammate' };

/** Team radio up to the lap on screen (calls just made always show). */
export function useTeamRadio(sim: any, lap: number) {
  return useMemo(() => sim.events
    .map((e: any, i: number) => ({ ...e, seq: i }))
    .filter((e: any) => e.type === 'TEAM_ORDER' && (e.lap <= lap || e.kind === 'issued')),
  [sim, lap, sim.events.length]);
}

export function TeamOrdersPanel({ sim, lap, send, finished }: any) {
  const pair = orderPair(sim);
  const msgs = useTeamRadio(sim, lap);
  const teamOrder = sim.orders?.team?.kind || null;
  const running = pair.filter((c: any) => !c.retired);
  const lead = pair[0]?.driver.name;
  if (!pair.length) return null;
  return (
    <Panel title="Team orders" code="05" className="ses-orders" aside={<span className="ses-muted">{teamOrder ? TEAM_ORDERS[teamOrder].label : 'Free to race'}</span>}>
      <div className="ses-orders-team">
        <div className="ses-seg" role="group" aria-label="Team order">
          {TEAM_KEYS.map((k) => {
            const on = k === 'RACE' ? !teamOrder && !pair.some((c: any) => c.instruction) : teamOrder === k;
            return (
              <button key={k} type="button" title={TEAM_ORDERS[k].note} aria-pressed={on}
                className={`ses-seg-btn ${on ? 'is-on' : ''}`}
                disabled={finished || running.length < (k === 'RACE' ? 1 : 2)}
                onClick={() => send(lead, 'ORDER', k)}>
                {TEAM_ORDERS[k].label}
              </button>
            );
          })}
        </div>
      </div>
      {pair.map((c: any) => {
        const name = c.driver.name;
        const act = activeOrdersFor(sim, c);
        const out = c.retired && c.lapTimes.length <= lap;
        return (
          <div key={name} className={`ses-orders-row ${out ? 'is-out' : ''}`}>
            <div className="ses-orders-who">
              <strong>{carCode(name)}</strong>
              <em>{out ? 'Out' : [act.team && TEAM_STATUS[act.team], act.instruction && TEAM_ORDERS[act.instruction].label].filter(Boolean).join(' · ') || 'No instruction'}</em>
            </div>
            <div className="ses-seg" role="group" aria-label={`${name} instruction`}>
              {DRIVER_KEYS.map((k) => {
                const on = c.instruction === k;
                return (
                  <button key={k} type="button" title={on ? `Cancel: ${TEAM_ORDERS[k].label}` : TEAM_ORDERS[k].note} aria-pressed={on}
                    className={`ses-seg-btn ${on ? 'is-on' : ''}`} disabled={finished || c.retired}
                    onClick={() => send(name, 'ORDER', on ? 'CLEAR' : k)}>
                    {TEAM_ORDERS[k].short}{on && <X size={11} strokeWidth={2} aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
      {msgs.length > 0 && (
        <ol className="ses-orders-radio" aria-label="Team radio">
          {msgs.slice(-3).reverse().map((m: any) => (
            <li key={m.seq} className={`is-${m.kind}`}><span className="ses-feed-lap">L{Math.max(1, m.lap)}</span><span><b>{m.from === 'Engineer' ? 'Engineer' : carCode(m.from)}:</b> {m.text}</span></li>
          ))}
        </ol>
      )}
      <p className="ses-hint">Orders apply from the next lap. Pit calls, safety cars and the rules still come first.</p>
    </Panel>
  );
}

/** Small team radio toast for each new message. */
export function TeamRadioToast({ sim, lap }: any) {
  const msgs = useTeamRadio(sim, lap);
  const seen = useRef<number>(msgs.length ? msgs[msgs.length - 1].seq : -1);
  const [show, setShow] = useState<any>(null);
  useEffect(() => {
    const last = msgs[msgs.length - 1];
    if (!last || last.seq <= seen.current) return;
    seen.current = last.seq;
    setShow(last);
    const t = setTimeout(() => setShow(null), 4200);
    return () => clearTimeout(t);
  }, [msgs]);
  return (
    <div className="ses-radio-toast-wrap" aria-live="polite">
      <AnimatePresence>
        {show && (
          <motion.div key={show.seq} className={`ses-radio-toast is-${show.kind}`}
            initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 4 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}>
            <Radio size={13} strokeWidth={1.75} aria-hidden="true" />
            <span><b>{show.from === 'Engineer' ? 'Engineer' : carCode(show.from)}</b>{show.text}</span>
            <button type="button" className="ses-textbtn" onClick={() => setShow(null)} aria-label="Dismiss"><X size={12} /></button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
