import React, { useMemo, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Hash, Lock, Search, Check, X, Crown } from 'lucide-react';
import {
  ensureDriverNumbers, numberBoard, numberStore, assignPlayerNumber, playerNumberCandidates, raceNumberOf, STATUS, RESERVE_SEASONS,
} from '../../game/driverNumbers.js';
import { getDriverHeadshotUrl } from '../../data/drivers.js';
import { teamColor } from '../session/kit.tsx';
import { btn, btnClass } from '../HubLayout.tsx';
import { usePrefersReducedMotion } from '../driverToolsMotion.ts';
import './numbers.css';

/*
 * Race numbers. Every number from 2 to 99 with who holds it, plus #1 for the
 * World Champion. The player's drivers without a number (or with a
 * provisional one) pick one here; everything else is read-only. The rules
 * live in game/driverNumbers.js.
 */

type Filter = 'all' | 'available' | 'assigned' | 'reserved' | 'retired' | 'mine';
const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'available', label: 'Available' },
  { id: 'assigned', label: 'Assigned' },
  { id: 'reserved', label: 'Reserved' },
  { id: 'retired', label: 'Retired' },
  { id: 'mine', label: 'My team' },
];
const EASE = [0.22, 1, 0.36, 1] as const;
const STATUS_LABEL: Record<string, string> = { available: 'Available', assigned: 'Assigned', reserved: 'Reserved', retired: 'Retired' };
const surname = (n: string | null) => (n ? n.split(' ').slice(-1)[0] : '');

export function DriverNumbersBoard({ appState, onPersist }: { appState: any; onPersist: () => Promise<void> }) {
  const reduced = usePrefersReducedMotion();
  const [, bump] = useState(0);
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [picking, setPicking] = useState<string | null>(null);
  const [pickNumber, setPickNumber] = useState<number | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [flash, setFlash] = useState<{ text: string; err?: boolean } | null>(null);

  ensureDriverNumbers(appState);
  const store = numberStore(appState);
  const year = appState.season?.year || 1;
  const playerTeam = appState.team?.name;
  const board = numberBoard(appState);
  const counts = useMemo(() => {
    const c: Record<string, number> = { all: board.length, available: 0, assigned: 0, reserved: 0, retired: 0, mine: 0 };
    board.forEach((b: any) => { c[b.status] += 1; if (b.team === playerTeam && b.driver) c.mine += 1; });
    return c;
  }, [board, playerTeam]);

  const mine = playerNumberCandidates(appState).map((d: any) => {
    const a = store.assignments[d.name];
    const role = appState.team.drivers.some((x: any) => x.name === d.name) ? 'Race driver' : appState.team.reserveDriver?.name === d.name ? 'Reserve' : 'Academy';
    return { driver: d, role, number: a?.number ?? null, provisional: Boolean(a?.provisional), canPick: !a || a.provisional, race: raceNumberOf(appState, d.name) };
  });
  const pickingRow = mine.find((m) => m.driver.name === picking) || null;

  const q = query.trim().toLowerCase();
  const visible = board.filter((b: any) => {
    if (filter === 'mine' && !(b.team === playerTeam && b.driver)) return false;
    if (filter !== 'all' && filter !== 'mine' && b.status !== filter) return false;
    if (!q) return true;
    return String(b.number) === q || (b.driver || '').toLowerCase().includes(q) || (b.team || '').toLowerCase().includes(q) || (b.previous?.driver || '').toLowerCase().includes(q);
  });

  const inspect = board.find((b: any) => b.number === (pickNumber ?? selected)) || null;
  const history = inspect ? (store.history[inspect.number] || []).slice().reverse() : [];
  const one = store.numberOne && store.numberOne.season === year ? store.numberOne : null;
  const lastChamp = store.champion;

  const startPick = (name: string) => {
    setFlash(null);
    setPickNumber(null);
    setPicking((p) => (p === name ? null : name));
    setFilter('available');
  };
  const confirm = async () => {
    if (!picking || pickNumber == null) return;
    const res = assignPlayerNumber(appState, picking, pickNumber);
    if (!res.ok) { setFlash({ text: res.error || 'That number cannot be chosen.', err: true }); return; }
    setFlash({ text: `${picking} will race as #${pickNumber}. Permanent numbers stay with the driver for the rest of their career.` });
    setSelected(pickNumber);
    setPicking(null);
    setPickNumber(null);
    setFilter('all');
    bump((n) => n + 1);
    await onPersist();
  };

  const onTile = (b: any) => {
    if (picking) {
      if (b.status === STATUS.AVAILABLE) setPickNumber(b.number);
      else setFlash({ text: b.status === STATUS.RETIRED ? `#${b.number} is retired and can't be used.` : b.status === STATUS.RESERVED ? `#${b.number} is reserved for ${b.driver}.` : `#${b.number} belongs to ${b.driver}.`, err: true });
      return;
    }
    setSelected(b.number);
  };

  return (
    <div className="dn-root">
      <header className="dn-head">
        <div>
          <p className="dn-kicker">Team · Drivers</p>
          <h1 className="dn-title">Race numbers</h1>
          <p className="dn-sub">Every driver on the grid carries a permanent number from 2 to 99. Numbers stay with a driver from season to season; a driver who leaves keeps a claim on theirs for {RESERVE_SEASONS} seasons. Number 1 is the World Champion's.</p>
        </div>
      </header>

      <AnimatePresence>
        {flash && (
          <motion.p key={flash.text} className={`dn-flash ${flash.err ? 'is-err' : ''}`} role={flash.err ? 'alert' : 'status'}
            initial={reduced ? false : { opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.2, ease: EASE }}>
            {flash.text}
          </motion.p>
        )}
      </AnimatePresence>

      <section className="dn-top">
        <div className="dn-one" aria-label="Number 1">
          <span className="dn-one-num" aria-hidden>1</span>
          <p className="dn-kicker"><Crown size={12} strokeWidth={1.6} style={{ verticalAlign: '-2px', marginRight: 6 }} />World Champion's number · Season {year}</p>
          {one ? (
            <>
              <strong>{one.driver}</strong>
              <p>{one.team ? `${one.team}. ` : ''}Racing as #1 as reigning champion{store.assignments[one.driver] ? `; #${store.assignments[one.driver].number} is kept for them.` : '.'}</p>
            </>
          ) : (
            <>
              <strong>Unused</strong>
              <p>{lastChamp?.decision === 'keep' && lastChamp.season === year - 1 ? `${lastChamp.driver} chose to keep their own number.` : 'No champion is running #1 this season.'}</p>
            </>
          )}
        </div>

        <div className="dn-panel">
          <h2 className="dn-h3"><Hash size={14} strokeWidth={1.6} />Your drivers</h2>
          <div className="dn-mine">
            {mine.map((m) => {
              const on = picking === m.driver.name;
              return (
                <button key={m.driver.name} type="button" className={`dn-driver ${on ? 'is-on' : ''} ${m.canPick ? '' : 'is-locked'}`}
                  onClick={() => (m.canPick ? startPick(m.driver.name) : setSelected(m.number))}
                  aria-pressed={m.canPick ? on : undefined}
                  title={m.canPick ? (m.provisional ? 'Provisional number: choose a permanent one' : 'Choose a race number') : `#${m.number} is ${m.driver.name}'s permanent number`}>
                  <img src={getDriverHeadshotUrl(m.driver)} alt="" loading="lazy" />
                  <span style={{ minWidth: 0 }}>
                    <b>{m.driver.name}</b>
                    <em>{m.role}{m.race === 1 ? ' · racing as #1' : ''}</em>
                  </span>
                  {m.number == null
                    ? <span className="dn-driver-num is-none">{on ? 'Pick below' : 'Choose number'}</span>
                    : <span className={`dn-driver-num ${m.provisional ? 'is-prov' : ''}`} title={m.provisional ? 'Provisional' : undefined}>{m.number}</span>}
                </button>
              );
            })}
            {!mine.length && <p className="dn-empty">Sign drivers to give them numbers.</p>}
          </div>
        </div>
      </section>

      <div className="dn-tools">
        <nav className="dn-filters" aria-label="Filter numbers">
          {FILTERS.map((f) => (
            <button key={f.id} type="button" className={filter === f.id ? 'is-on' : ''} aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>
              {filter === f.id && <motion.span layoutId="dn-filter" className="dn-ind" transition={{ duration: reduced ? 0 : 0.22, ease: EASE }} />}
              <span>{f.label}<i>{counts[f.id]}</i></span>
            </button>
          ))}
        </nav>
        <label style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}>
          <Search size={14} strokeWidth={1.6} style={{ position: 'absolute', left: 10, color: 'var(--hub-t3)' }} aria-hidden />
          <input className="dn-search" style={{ paddingLeft: 30 }} type="search" placeholder="Number, driver or team" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search numbers" />
        </label>
      </div>

      <div className="dn-body">
        <ul className="dn-grid" aria-label="Race numbers 2 to 99">
          {visible.map((b: any, i: number) => {
            const isMine = b.team === playerTeam && b.driver;
            const pickable = Boolean(picking) && b.status === STATUS.AVAILABLE;
            const dim = Boolean(picking) && !pickable;
            const color = b.status === STATUS.ASSIGNED || b.championHold ? teamColor(b.team, playerTeam) : undefined;
            const sel = (pickNumber ?? selected) === b.number;
            return (
              <motion.li key={b.number} layout={!reduced} initial={reduced ? false : { opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }}
                transition={{ duration: 0.22, ease: EASE, delay: reduced ? 0 : Math.min(i, 40) * 0.006 }}>
                <button type="button" onClick={() => onTile(b)}
                  className={`dn-tile is-${b.status} ${isMine ? 'is-mine' : ''} ${pickable ? 'is-pickable' : ''} ${dim ? 'is-dim' : ''} ${sel ? 'is-sel' : ''} ${b.provisional ? 'is-prov' : ''}`}
                  style={color ? ({ ['--tc' as any]: color }) : undefined}
                  aria-label={`#${b.number}: ${STATUS_LABEL[b.status]}${b.driver ? `, ${b.driver}` : ''}${b.team ? `, ${b.team}` : ''}`}
                  aria-pressed={sel}>
                  <span className={`dn-tile-n ${b.number >= 10 ? 'is-2d' : ''}`}>{b.number}</span>
                  <span>
                    <span className="dn-tile-who">{b.driver ? surname(b.driver) : pickable ? 'Choose' : ' '}</span>
                    <span className="dn-tile-st">
                      {(b.status === STATUS.RETIRED || b.status === STATUS.RESERVED) && <Lock size={9} strokeWidth={2} aria-hidden />}
                      {b.status === STATUS.ASSIGNED ? (b.team || 'Assigned') : b.status === STATUS.RESERVED ? (b.championHold ? 'Champion' : `Until S${b.until}`) : STATUS_LABEL[b.status]}
                    </span>
                  </span>
                </button>
              </motion.li>
            );
          })}
          {!visible.length && <li className="dn-empty">No numbers match.</li>}
        </ul>

        <aside className="dn-insp dn-panel" aria-live="polite">
          {inspect ? (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                <span className="dn-insp-n" style={{ color: inspect.status === STATUS.ASSIGNED ? teamColor(inspect.team, playerTeam) : undefined }}>{inspect.number}</span>
                <span className={`dn-chip is-${inspect.status}`}>{inspect.status === STATUS.RESERVED || inspect.status === STATUS.RETIRED ? <Lock size={10} strokeWidth={2} /> : null}{STATUS_LABEL[inspect.status]}</span>
              </div>
              <dl>
                <div><dt>Driver</dt><dd>{inspect.driver || '–'}</dd></div>
                <div><dt>Team</dt><dd>{inspect.team || '–'}</dd></div>
                <div><dt>Previous driver</dt><dd>{inspect.previous ? `${inspect.previous.driver} (S${inspect.previous.from}–S${inspect.previous.to})` : '–'}</dd></div>
                {inspect.until && <div><dt>Free again</dt><dd>Season {inspect.until + 1}</dd></div>}
              </dl>
              {inspect.reason && <p className="dn-note">{inspect.reason}</p>}
              {inspect.provisional && <p className="dn-note">Given automatically so the car could run. {inspect.team === playerTeam ? 'You can still choose a permanent number.' : ''}</p>}
              {history.length > 0 && (
                <div>
                  <p className="dn-kicker">Carried by</p>
                  <ul className="dn-history">
                    {history.map((h: any, k: number) => <li key={k}><span>{h.driver}</span><span>S{h.from}{h.to == null ? '–now' : h.to !== h.from ? `–S${h.to}` : ''}</span></li>)}
                  </ul>
                </div>
              )}
            </>
          ) : (
            <p className="dn-note">Select a number to see who carries it, who carried it before and when a reserved number is free again.</p>
          )}
        </aside>
      </div>

      <AnimatePresence>
        {pickingRow && (
          <motion.div className="dn-pickbar" role="region" aria-label="Choose a race number"
            initial={reduced ? false : { y: 40, opacity: 0, x: '-50%' }} animate={{ y: 0, opacity: 1, x: '-50%' }} exit={reduced ? undefined : { y: 40, opacity: 0, x: '-50%' }}
            transition={{ duration: 0.25, ease: EASE }}>
            <span className="dn-pickbar-n">{pickNumber ?? '–'}</span>
            <p>{pickNumber == null
              ? <>Pick an available number for <b>{pickingRow.driver.name}</b>.</>
              : <>Give <b>#{pickNumber}</b> to <b>{pickingRow.driver.name}</b>? It becomes their permanent number.</>}</p>
            <button type="button" className={btnClass('ghost')} style={btn('ghost', 'md')} onClick={() => { setPicking(null); setPickNumber(null); setFilter('all'); }}><X size={15} strokeWidth={1.6} />Cancel</button>
            <button type="button" className={btnClass('primary')} style={btn('primary', 'md')} disabled={pickNumber == null} onClick={confirm}><Check size={15} strokeWidth={1.6} />Confirm #{pickNumber ?? ''}</button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
