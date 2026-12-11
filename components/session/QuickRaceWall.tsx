import React, { useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Play, Pause, FastForward, SkipForward, Flag, ChevronRight, ArrowUp, ArrowDown, Minus, Wrench, AlertTriangle, Radio, CloudRain, Sun, Thermometer, Zap, X } from 'lucide-react';
import { getTrackPath } from '../../data/realTrackLayouts.js';
import { buildTrackGeometry } from '../drivers/trackGeometry.ts';
import { towerAt, positionsAtTime, raceIntel } from '../../game/weekend/raceIntel.js';
import { QUICK_RACE_MODES } from '../../game/raceSimulator.js';
import { DRY_COMPOUNDS } from '../../game/paceModel.js';
import { SC_POLICIES } from '../../game/strategy/raceStrategy.js';
import { Panel, TeamStripe, Meter, TyreBadge, carCode, teamColor } from './kit.tsx';
import { RaceAnalytics } from './RaceAnalytics.tsx';
import { TeamOrdersPanel, TeamRadioToast } from './TeamOrders.tsx';

/*
 * Quick race pit wall. The race is a QuickRaceSim (game/raceSimulator.js) run
 * one lap at a time: the next lap is simulated, then animated over the lap's
 * real duration. Car markers sit where each car's own cumulative race time
 * puts it at that moment, so the map shows the simulation, not an
 * approximation. Timing updates when the leader crosses the line. Player
 * calls (pace, tyres, box, stop lap, next compound) are sent to the sim and
 * take effect from the next lap; they are logged so a refresh resumes the race.
 */

const SEC_PER_LAP = { 1: 2.6, 2: 1.3, 4: 0.65, 8: 0.3 } as Record<number, number>;
const fmtGapCell = (g: any) => (!g ? '' : g.laps ? `+${g.laps} lap${g.laps > 1 ? 's' : ''}` : `+${g.sec.toFixed(g.sec >= 100 ? 1 : 3)}`);

export function QuickRaceWall({ s, ctx, sessionId, sim, weather, onProgress, onFinish, busy }: any) {
  const { round } = ctx;
  const isSprint = sessionId === 'SPRINT';
  const playerTeam = s.team?.name;
  const [displayLap, setDisplayLap] = useState<number>(sim.lap);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [, setTick] = useState(0);
  const [focus, setFocus] = useState<string | null>(sim.cars.find((c: any) => c.isPlayer)?.driver.name || null);
  const anim = useRef({ frac: sim.lap > 0 ? 1 : 0, animLap: sim.lap });
  const finished = sim.finished && displayLap >= sim.laps;

  // Lap loop: simulate the next lap, animate it, then publish its timing
  useEffect(() => {
    if (!playing || finished) return;
    let raf = 0; let last = performance.now();
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const dt = Math.min(0.1, (now - last) / 1000); last = now;
      if (sim.lap === displayLap && !sim.finished) { sim.step(); anim.current = { frac: 0, animLap: sim.lap }; }
      anim.current.frac += dt / SEC_PER_LAP[speed];
      if (anim.current.frac >= 1) {
        anim.current.frac = 1;
        cancelAnimationFrame(raf);
        setDisplayLap(sim.lap);
        onProgress?.(sim, sim.lap % 3 === 0 || sim.finished);
      }
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [playing, speed, displayLap, finished]);

  useEffect(() => { if (finished) setPlaying(false); }, [finished]);

  const simToEnd = () => {
    setPlaying(false);
    while (!sim.finished) sim.step();
    anim.current = { frac: 1, animLap: sim.lap };
    setDisplayLap(sim.laps);
    onProgress?.(sim, true);
  };
  const nextLap = () => {
    if (sim.finished && displayLap >= sim.laps) return;
    if (sim.lap === displayLap) sim.step();
    anim.current = { frac: 1, animLap: sim.lap };
    setDisplayLap(sim.lap);
    onProgress?.(sim, sim.lap % 3 === 0);
  };
  const send = (driver: string, cmd: string, value?: any) => {
    if (sim.command(driver, cmd, value)) { setTick((t) => t + 1); onProgress?.(sim, true); }
  };

  const rows = useMemo(() => towerAt(sim, displayLap), [displayLap, sim]);
  const intel = useMemo(() => raceIntel(sim, displayLap), [displayLap, sim, sim.commandLog.length]);
  const flag = intel.flag;
  const ours = rows.filter((r: any) => r.isPlayer);
  // At the flag: the official order after post-race penalties (finish() is idempotent)
  const official = finished ? sim.finish().finishers : null;
  const officialPos = (name: string) => (official ? official.findIndex((f: any) => f.driver.name === name) + 1 : null);
  const penalised = official ? official.filter((f: any) => f.penalty || f.disqualified) : [];
  // Conditions as of the lap on screen (the sim may already be a lap ahead)
  const wetShown = displayLap > 0 ? sim.snapshots[displayLap - 1]?.wetness : undefined;
  const condWet = wetShown != null ? wetShown >= 0.36 : (displayLap > 0 ? sim.wetNow : sim.isWet);
  const condLabel = wetShown == null ? (condWet ? 'Wet' : 'Dry') : wetShown < 0.05 ? 'Dry' : wetShown < 0.36 ? 'Damp' : wetShown < 1.1 ? 'Wet' : 'Heavy rain';

  return (
    <div className={`ses-root ses-race ${flag !== 'GREEN' ? `is-${flag.toLowerCase()}` : ''}`}>
      {/* Race overview */}
      <div className="ses-racebar">
        <div className="ses-sessionbar-id">
          <span className={`ses-tag ${isSprint ? 'is-sprint' : 'is-race'}`}>{isSprint ? 'Sprint' : 'GP'}</span>
          <div><strong>{round.name}{isSprint ? ' Sprint' : ''}</strong><em>{round.circuit}</em></div>
        </div>
        <div className="ses-lapcount">
          <span>Lap</span><strong>{Math.min(sim.laps, Math.max(1, displayLap + (finished ? 0 : 1)))}</strong><em>/ {sim.laps}</em>
          <span className="ses-progress is-race">
            <i style={{ width: `${(displayLap / sim.laps) * 100}%` }} />
            {[sim.scRange, sim.vscRange].map((r: any, k: number) => r && r[0] <= displayLap ? <b key={k} className={k ? 'is-vsc' : 'is-sc'} style={{ left: `${((r[0] - 1) / sim.laps) * 100}%`, width: `${((Math.min(r[1], displayLap) - r[0] + 1) / sim.laps) * 100}%` }} /> : null)}
          </span>
        </div>
        <div className={`ses-flag is-${flag.toLowerCase()}`} role="status">{flag === 'SC' ? 'Safety car' : flag === 'VSC' ? 'Virtual safety car' : finished ? 'Chequered flag' : 'Green flag'}</div>
        <div className="ses-ourpos">
          {ours.map((r: any) => (
            <span key={r.id} className="ses-ourchip"><strong>P{r.retired ? '–' : r.pos}</strong>{carCode(r.name)}{r.gained ? <em className={r.gained > 0 ? 'is-up' : 'is-down'}>{r.gained > 0 ? `+${r.gained}` : r.gained}</em> : null}</span>
          ))}
        </div>
        <dl className="ses-cond is-compact">
          <div><dt>{condWet ? <CloudRain size={13} strokeWidth={1.6} /> : <Sun size={13} strokeWidth={1.6} />}</dt><dd>{condLabel}</dd></div>
          <div><dt><Thermometer size={13} strokeWidth={1.6} /></dt><dd>{weather?.airTemperature ?? '–'}° / {weather?.trackTemperature ?? '–'}°C</dd></div>
        </dl>
        <div className="ses-play">
          <button type="button" className="ses-iconbtn" onClick={() => setPlaying((p) => !p)} disabled={finished} aria-label={playing ? 'Pause' : 'Play'}>{playing ? <Pause size={15} strokeWidth={1.75} /> : <Play size={15} strokeWidth={1.75} />}</button>
          <div className="ses-seg" role="radiogroup" aria-label="Speed">
            {[1, 2, 4, 8].map((v) => <button key={v} type="button" role="radio" aria-checked={speed === v} className={`ses-seg-btn ${speed === v ? 'is-on' : ''}`} onClick={() => setSpeed(v)}>{v === 8 && <FastForward size={12} strokeWidth={1.75} />}{v}×</button>)}
          </div>
          <button type="button" className="ses-textbtn" onClick={nextLap} disabled={finished || playing}>+1 lap</button>
          <button type="button" className="ses-textbtn" onClick={simToEnd} disabled={finished}><SkipForward size={14} strokeWidth={1.75} />Sim to flag</button>
        </div>
      </div>

      {displayLap === 0 && !playing && (
        <div className="ses-startnote"><Flag size={14} strokeWidth={1.6} />Cars on the grid. Press play for lights out{!isSprint ? '; your locked strategy runs unless you change it from the pit wall' : ' — the sprint runs without a mandatory stop'}.</div>
      )}

      <div className="ses-wall">
        {/* Timing tower */}
        <Panel title="Timing" code="01" className="ses-tower-panel">
          <table className="ses-tower is-race">
            <thead><tr><th>Pos</th><th>Driver</th><th className="num">Leader</th><th className="num">Int</th><th>Tyre</th><th>Wear</th><th className="num">Pit</th><th className="num">±</th></tr></thead>
            <tbody>
              {rows.map((r: any) => (
                <motion.tr key={r.id} layout="position" transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
                  className={`${r.isPlayer ? 'is-player' : ''} ${focus === r.id ? 'is-sel' : ''} ${r.retired ? 'is-out' : ''} ${r.moved > 0 ? 'is-gain' : r.moved < 0 ? 'is-loss' : ''}`}
                  onClick={() => setFocus(r.id)}>
                  <td className="ses-pos">{r.retired ? 'OUT' : r.pos}</td>
                  <td><span className="ses-drv"><TeamStripe color={teamColor(r.teamName, playerTeam)} /><strong>{carCode(r.name)}</strong>{r.pitThisLap && <em className="ses-status is-in">PIT</em>}</span></td>
                  <td className="num">{r.retired ? <em className="ses-muted" title={r.dnfReason || ''}>DNF</em> : r.pos === 1 ? <em className="ses-muted">Leader</em> : fmtGapCell(r.toLeader)}</td>
                  <td className="num">{r.retired || r.pos === 1 ? '' : <span className={r.interval?.sec != null && r.interval.sec < 1 ? 'is-drs' : ''}>{fmtGapCell(r.interval)}</span>}</td>
                  <td><TyreBadge compound={r.compound} age={r.tyreAge} /></td>
                  <td><Meter value={100 - r.wear} tone={r.wear > 80 ? 'is-bad' : r.wear > 60 ? 'is-warn' : ''} label="Tyre life left" /></td>
                  <td className="num">{r.stops}</td>
                  <td className={`num ${r.gained > 0 ? 'is-up' : r.gained < 0 ? 'is-down' : ''}`}>{r.retired ? '' : r.gained > 0 ? <><ArrowUp size={10} />{r.gained}</> : r.gained < 0 ? <><ArrowDown size={10} />{-r.gained}</> : <Minus size={10} />}</td>
                </motion.tr>
              ))}
            </tbody>
          </table>
        </Panel>

        {/* Circuit + driver controls */}
        <div className="ses-col">
          <Panel title="Circuit" code="02" aside={<span className="ses-legend"><i className="is-player" />Ours <i className="is-flying" />Rivals</span>}>
            <LiveRaceTrack round={round} sim={sim} anim={anim} displayLap={displayLap} playerTeam={playerTeam} focus={focus} onFocus={setFocus} flag={flag} />
          </Panel>
          <TeamOrdersPanel sim={sim} lap={displayLap} send={send} finished={finished} />
          <div className="ses-controls">
            {sim.cars.filter((c: any) => c.isPlayer).map((c: any) => {
              const info = intel.cars.find((x: any) => x.id === c.driver.name);
              return <DriverControls key={c.driver.name} car={c} info={info} row={rows.find((r: any) => r.id === c.driver.name)} sim={sim} lap={displayLap} send={send} finished={finished} isSprint={isSprint} />;
            })}
          </div>
        </div>

        {/* Strategy intelligence + race feed */}
        <div className="ses-col">
          <StrategyIntel intel={intel} sim={sim} send={send} finished={finished} />
          <RaceFeed sim={sim} lap={displayLap} playerTeam={playerTeam} />
        </div>
      </div>

      <RaceAnalytics sim={sim} lap={displayLap} playerTeam={playerTeam} focus={focus} />
      <TeamRadioToast sim={sim} lap={displayLap} />

      <AnimatePresence>
        {finished && (
          <motion.div className="ses-endcta is-sticky" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}>
            <p>
              <Flag size={15} strokeWidth={1.6} /> {carCode(official?.[0]?.driver.name || rows[0]?.name)} wins the {isSprint ? 'sprint' : 'Grand Prix'}. {ours.map((r: any) => {
                const p = officialPos(r.name);
                return `${carCode(r.name)} ${r.retired ? 'DNF' : `P${p || r.pos}`}${p && !r.retired && p !== r.pos ? ` (crossed the line P${r.pos})` : ''}`;
              }).join(' · ')}
              {penalised.length > 0 && <><br />Post-race: {penalised.map((f: any) => `${carCode(f.driver.name)} ${f.disqualified ? 'disqualified' : 'time penalty (+35s)'}`).join(', ')}.</>}
            </p>
            <button type="button" className="ses-btn is-primary" disabled={busy} onClick={() => onFinish(sim)}>Confirm results<ChevronRight size={15} strokeWidth={1.75} /></button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/* ─── Driver strategy controls ─────────────────────────────────────────── */

function DriverControls({ car, info, row, sim, lap, send, finished, isSprint }: any) {
  const name = car.driver.name;
  const out = car.retired && car.lapTimes.length <= lap;
  const compounds = sim.wetNow ? ['Intermediate', 'Wet'] : sim.weather ? [...DRY_COMPOUNDS, 'Intermediate'] : DRY_COMPOUNDS;
  const planned = car.plannedSnapshot;
  const win = info?.nextStop && car.windows ? car.windows.find((w: any) => info.nextStop >= w.earliest - 2 && info.nextStop <= w.latest + 2) : null;
  const [boxTyre, setBoxTyre] = useState<string>(info?.nextCompound || compounds[1]);
  const disabled = finished || out;
  return (
    <section className={`ses-ctl ${out ? 'is-out' : ''}`} aria-label={`${name} strategy`}>
      <header>
        <span className="ses-ctl-pos">{out ? 'OUT' : `P${row?.pos ?? '–'}`}</span>
        <div><strong>{name}</strong><em>Stint {car.stints.length}{info?.nextStop && !isSprint ? ` · next stop lap ${info.nextStop}` : ''}</em></div>
        {row && <TyreBadge compound={row.compound} age={row.tyreAge} />}
      </header>
      {out ? <p className="ses-empty">{car.dnfReason || 'Retired'}.</p> : (
        <>
          <div className="ses-ctl-wear">
            <span>Tyre life</span><Meter value={100 - (row?.wear ?? 0)} tone={(row?.wear ?? 0) > 80 ? 'is-bad' : (row?.wear ?? 0) > 60 ? 'is-warn' : ''} label="Tyre life left" />
            <em>{info ? (info.canReachFlag ? 'Makes the flag' : `~${Math.max(0, Math.round(info.lifeLeft))} laps left`) : ''}</em>
          </div>
          <div className="ses-field">
            <span className="ses-label">Pace</span>
            <div className="ses-seg">{Object.keys(QUICK_RACE_MODES.pace).map((m) => <button key={m} type="button" disabled={disabled} className={`ses-seg-btn ${car.paceMode === m ? 'is-on' : ''}`} onClick={() => send(name, 'PACE', m)}>{m}</button>)}</div>
          </div>
          <div className="ses-field">
            <span className="ses-label">Tyres</span>
            <div className="ses-seg">{Object.keys(QUICK_RACE_MODES.tyres).map((m) => <button key={m} type="button" disabled={disabled} className={`ses-seg-btn ${car.tyreMode === m ? 'is-on' : ''}`} onClick={() => send(name, 'TYRES', m)}>{m}</button>)}</div>
          </div>
          <div className="ses-field">
            <span className="ses-label">Pit stop</span>
            {car.boxRequest ? (
              <div className="ses-boxing"><Wrench size={13} strokeWidth={1.75} />Boxing for {car.boxRequest}s at the end of the lap<button type="button" className="ses-textbtn" onClick={() => send(name, 'CANCEL_BOX')} disabled={disabled}><X size={12} />Cancel</button></div>
            ) : (
              <div className="ses-boxrow">
                <div className="ses-seg">{compounds.map((c) => <button key={c} type="button" disabled={disabled} className={`ses-seg-btn ${boxTyre === c ? 'is-on' : ''}`} onClick={() => setBoxTyre(c)}><TyreBadge compound={c} /></button>)}</div>
                <button type="button" className="ses-btn is-small is-primary" disabled={disabled || sim.laps - sim.lap <= 1} onClick={() => send(name, 'BOX', boxTyre)}>Box</button>
              </div>
            )}
          </div>
          {!isSprint && info?.nextStop && (
            <div className="ses-field">
              <span className="ses-label">Planned stop</span>
              <div className="ses-stepper">
                <button type="button" className="ses-iconbtn" disabled={disabled || info.nextStop <= sim.lap + 1} onClick={() => send(name, 'PIT_LAP', info.nextStop - 1)} aria-label="Stop a lap earlier">−</button>
                <strong>Lap {info.nextStop}</strong>
                <button type="button" className="ses-iconbtn" disabled={disabled || info.nextStop >= sim.laps - 2} onClick={() => send(name, 'PIT_LAP', info.nextStop + 1)} aria-label="Stop a lap later">+</button>
                <select className="ses-select" value={car.plan[car.planIdx + 1] || ''} disabled={disabled} onChange={(e) => send(name, 'NEXT_COMPOUND', e.target.value)} aria-label="Next compound">
                  {!car.plan[car.planIdx + 1] && <option value="">Auto</option>}
                  {compounds.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
            </div>
          )}
          {planned && !isSprint && (
            <p className="ses-hint ses-planline">
              Plan: {planned.compounds.map((x: string) => (x === 'Intermediate' ? 'I' : x[0])).join('→')}{planned.pitLaps.length ? ` · L${planned.pitLaps.join(', L')}` : ' · no stop'}
              {win ? ` · window ${win.earliest}–${win.latest}` : ''} · SC: {SC_POLICIES[car.scPolicy]?.short || car.scPolicy}
            </p>
          )}
          {info?.needsCompound && <p className="ses-warnline"><AlertTriangle size={12} strokeWidth={1.75} />Must still use a second dry compound.</p>}
          <p className="ses-hint">Changes apply from the next lap.</p>
        </>
      )}
    </section>
  );
}

/* ─── Strategy intelligence ────────────────────────────────────────────── */

function StrategyIntel({ intel, sim, send, finished }: any) {
  return (
    <Panel title="Race engineer" code="03" className="ses-intel" aside={<span className="ses-muted">{intel.lapsLeft} laps left</span>}>
      <div className="ses-intel-actions">
        {intel.actions.length === 0 && <p className="ses-empty"><Radio size={13} strokeWidth={1.6} /> Nothing to call. Keep it steady.</p>}
        {intel.actions.map((a: any, i: number) => (
          <div key={i} className={`ses-action is-l${a.level}`}>
            <p>{a.text}</p>
            {a.cmd && !finished && <button type="button" className="ses-textbtn" onClick={() => send(a.driver, a.cmd, a.value)}>{a.cmd === 'BOX' ? `Box (${a.value})` : a.cmd === 'PACE' ? `Pace: ${a.value}` : `Tyres: ${a.value}`}</button>}
          </div>
        ))}
      </div>
      {intel.cars.map((c: any) => (
        <div key={c.id} className="ses-intel-car">
          <p className="ses-label">{carCode(c.name)} · P{c.pos}</p>
          <dl className="ses-kv">
            <div><dt>Pit window</dt><dd>{sim.options.sprint ? 'No stop planned' : c.canReachFlag ? 'Can reach the flag' : `Laps ${c.window[0]}–${c.window[1]}`}</dd></div>
            <div><dt>Degradation</dt><dd>+{c.degNow.toFixed(3)} s/lap</dd></div>
            <div><dt>Pit loss</dt><dd>{c.pitLoss.toFixed(1)}s{c.pitLoss < c.greenPitLoss ? <em className="is-up"> (−{(c.greenPitLoss - c.pitLoss).toFixed(1)})</em> : null}</dd></div>
            <div><dt>Fresh-tyre gain</dt><dd>{c.freshGain > 0 ? `${c.freshGain.toFixed(2)} s/lap on ${c.nextCompound.toLowerCase()}` : '–'}</dd></div>
            {c.undercut && <div><dt>Undercut on {carCode(c.undercut.target)}</dt><dd className={c.undercut.viable ? 'is-up' : ''}>{c.undercut.viable ? 'On' : 'Off'} · gap {c.undercut.gap.toFixed(1)}s vs {c.undercut.swing.toFixed(1)}s</dd></div>}
            {c.threat && <div><dt>Threat from {carCode(c.threat.from)}</dt><dd className={c.threat.live ? 'is-down' : ''}>{c.threat.live ? 'Live' : 'Covered'} · {c.threat.gap.toFixed(1)}s behind</dd></div>}
          </dl>
        </div>
      ))}
      <p className="ses-label">Rival pit stops</p>
      <ul className="ses-stops">
        {intel.rivalStops.length === 0 && <li className="ses-muted">None yet.</li>}
        {intel.rivalStops.map((e: any, i: number) => (
          <li key={i}><span>L{e.lap}</span><strong>{e.code}</strong><em>{e.strategy}</em><b className={e.newPos < e.oldPos ? 'is-up' : e.newPos > e.oldPos ? 'is-down' : ''}>P{e.oldPos}→P{e.newPos}</b></li>
        ))}
      </ul>
      {intel.flag !== 'GREEN' && <p className="ses-warnline"><Zap size={12} strokeWidth={1.75} />{intel.flag === 'SC' ? 'Safety car' : 'VSC'}: stops cost less right now.</p>}
    </Panel>
  );
}

/* ─── Race feed ────────────────────────────────────────────────────────── */

const DECISION: Record<string, string> = { undercut: 'goes for the undercut', cover: 'covers the stop ahead', overcut: 'stays out for the overcut', worn: 'pits early, tyres gone', sc: 'pits under the safety car', vsc: 'pits under the VSC', weather: 'changes tyres for the conditions' };

function feedLine(e: any) {
  const who = carCode(e.driver);
  switch (e.type) {
    case 'OVERTAKE': return e.teamOrder
      ? { icon: 'call', text: `${carCode(e.victim)} lets ${who} through for P${e.pos} (team orders)` }
      : { icon: 'up', text: `${who} passes ${carCode(e.victim)} for P${e.pos}` };
    case 'TEAM_ORDER': return { icon: e.kind === 'failed' ? 'warn' : 'call', text: `${e.from === 'Engineer' ? 'Team radio' : carCode(e.from)}: ${e.text}` };
    case 'PIT_STOP': return { icon: 'pit', text: `${who} pits, ${e.strategy} · ${e.time}s · P${e.oldPos}→P${e.newPos}${e.reason && e.reason !== 'planned' ? ` (${e.reason})` : ''}` };
    case 'SAFETY_CAR': return { icon: 'flag', text: e.phase === 'deployed' ? `${e.kind === 'SC' ? 'Safety car' : 'Virtual safety car'} deployed` : `${e.kind === 'SC' ? 'Safety car' : 'VSC'} in, racing resumes` };
    case 'DNF': return { icon: 'out', text: `${who} retires from P${e.pos}: ${e.reason}` };
    case 'PENALTY': return { icon: 'out', text: `${who}: ${e.reason || 'penalty'}` };
    case 'MISTAKE': return { icon: 'warn', text: `${who} makes a mistake, loses ${e.loss}s` };
    case 'INCIDENT': return { icon: 'warn', text: `${who} caught up in a first-lap incident (${e.loss}s)` };
    case 'WEATHER': return { icon: 'rain', text: e.kind === 'rain' ? 'Rain starts to fall' : e.kind === 'drying' ? 'The rain stops, the track starts drying' : e.to === 'wet' ? 'Crossover: intermediates are now faster' : 'Crossover: slicks are now faster' };
    case 'STRATEGY': return { icon: 'call', text: `${who} ${DECISION[e.kind] || e.kind}` };
    default: return null;
  }
}

function RaceFeed({ sim, lap, playerTeam }: any) {
  const items = useMemo(() => sim.events
    .filter((e: any) => e.lap <= lap)
    .map((e: any, i: number) => ({ e, i, line: feedLine(e) }))
    .filter((x: any) => x.line)
    .reverse()
    .slice(0, 60), [sim, lap, sim.events.length]);
  const icons: Record<string, any> = { up: ArrowUp, pit: Wrench, flag: Flag, out: X, warn: AlertTriangle, rain: CloudRain, call: Radio };
  return (
    <Panel title="Race feed" code="04" className="ses-feed-panel" aside={<span className="ses-muted">{items.length ? `${items.length} events` : ''}</span>}>
      {items.length === 0 ? <p className="ses-empty">Lights out to start the feed.</p> : (
        <ol className="ses-feed" aria-live="polite">
          {items.map(({ e, i, line }: any) => {
            const Icon = icons[line.icon] || Radio;
            const ours = e.team === playerTeam || e.victimTeam === playerTeam;
            return (
              <li key={i} className={`is-${line.icon} ${ours ? 'is-ours' : ''}`}>
                <span className="ses-feed-lap">L{e.lap}</span><Icon size={12} strokeWidth={1.75} aria-hidden="true" /><span>{line.text}</span>
              </li>
            );
          })}
        </ol>
      )}
    </Panel>
  );
}

/* ─── Live circuit ─────────────────────────────────────────────────────── */

function LiveRaceTrack({ round, sim, anim, displayLap, playerTeam, focus, onFocus, flag }: any) {
  const geo = useMemo(() => buildTrackGeometry(getTrackPath(round.name)), [round.name]);
  const refs = useRef<Record<string, SVGGElement | null>>({});
  const scale = geo ? Math.max(geo.bbox.w, geo.bbox.h) / 420 : 1;
  const pitPos = useMemo(() => {
    if (!geo) return null;
    const a = geo.sample(0); const b = geo.sample(0.01);
    const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
    return { a, nx: -Math.sin(ang) * 15 * scale, ny: Math.cos(ang) * 15 * scale };
  }, [geo]);

  useEffect(() => {
    if (!geo) return;
    let raf = 0;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const lapNo = anim.current.animLap; // lap being animated (or the last one shown)
      const f = Math.max(0, Math.min(1, anim.current.frac));
      const leader = [...sim.cars].filter((c: any) => c.cumulativeTimes.length >= lapNo).sort((a: any, b: any) => a.cumulativeTimes[lapNo - 1] - b.cumulativeTimes[lapNo - 1])[0];
      if (!leader || lapNo < 1) {
        sim.cars.forEach((c: any) => {
          const g = refs.current[c.driver.name]; if (!g) return;
          const p = geo.sample(1 - (c.gridPos * 0.0035) - 0.002);
          g.setAttribute('transform', `translate(${p[0].toFixed(1)} ${p[1].toFixed(1)})`);
        });
        return;
      }
      const t0 = lapNo > 1 ? leader.cumulativeTimes[lapNo - 2] : leader.gridPos * 0.25;
      const t1 = leader.cumulativeTimes[lapNo - 1];
      const tau = t0 + f * (t1 - t0);
      positionsAtTime(sim, tau, lapNo).forEach((p: any) => {
        const g = refs.current[p.id]; if (!g) return;
        if (p.retired) { g.style.display = 'none'; return; }
        g.style.display = '';
        let pt = geo.sample(p.frac);
        if (p.inPit && pitPos) pt = [pt[0] + pitPos.nx, pt[1] + pitPos.ny];
        g.setAttribute('transform', `translate(${pt[0].toFixed(1)} ${pt[1].toFixed(1)})`);
        g.classList.toggle('is-pit', Boolean(p.inPit));
      });
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [geo, sim]);

  if (!geo) return <div className="ses-track-empty">No layout for this circuit.</div>;
  const pad = 36; const r = 6.5 * scale;
  const vb = `${geo.bbox.x - pad} ${geo.bbox.y - pad} ${geo.bbox.w + pad * 2} ${geo.bbox.h + pad * 2}`;
  const order = [...sim.cars].sort((a: any, b: any) => Number(a.isPlayer) - Number(b.isPlayer));
  const start = geo.sample(0);
  return (
    <svg className={`ses-track ${flag !== 'GREEN' ? `is-${flag.toLowerCase()}` : ''}`} viewBox={vb} style={{ height: 300 }} role="img" aria-label={`${round.circuit}: car positions from the simulation`}>
      <path d={geo.d} className="ses-track-base" strokeWidth={10 * scale} />
      {geo.sectors.map((sct, i) => <path key={sct.id} d={sct.d} className={`ses-track-sector s${i + 1}`} strokeWidth={3.2 * scale} />)}
      {geo.drs && <path d={geo.drs.d} className="ses-track-drs" strokeWidth={1.5 * scale} />}
      <circle cx={start[0]} cy={start[1]} r={3 * scale} className="ses-track-startdot" />
      {geo.sectors.map((sct, i) => <text key={`l${i}`} x={sct.mid[0]} y={sct.mid[1]} dy={-14 * scale} className="ses-track-slabel" fontSize={10 * scale}>S{i + 1}</text>)}
      {order.map((c: any) => {
        const on = focus === c.driver.name;
        return (
          <g key={c.driver.name} ref={(el) => { refs.current[c.driver.name] = el; }} className={`ses-car ${c.isPlayer ? 'is-player' : ''} ${on ? 'is-sel' : ''}`} onClick={() => onFocus(c.driver.name)} style={{ cursor: 'pointer' }}>
            <title>{c.driver.name}</title>
            <circle r={(c.isPlayer || on ? 1.3 : 1) * r} fill={teamColor(c.team.name, playerTeam)} stroke={c.isPlayer ? 'var(--hub-t1)' : 'rgba(0,0,0,0.6)'} strokeWidth={(c.isPlayer ? 1.6 : 0.8) * scale} />
            {(c.isPlayer || on) && <text y={-r * 1.9} className="ses-car-label" fontSize={9.5 * scale}>{carCode(c.driver.name)}</text>}
          </g>
        );
      })}
      {flag !== 'GREEN' && <text x={geo.bbox.x + geo.bbox.w / 2} y={geo.bbox.y - pad / 2} className="ses-track-flag" fontSize={12 * scale} textAnchor="middle">{flag === 'SC' ? 'SAFETY CAR' : 'VIRTUAL SAFETY CAR'}</text>}
      <text x={geo.bbox.x - pad + 6} y={geo.bbox.y + geo.bbox.h + pad - 8} className="ses-track-slabel" fontSize={9 * scale} textAnchor="start">Lap {Math.min(sim.laps, displayLap + 1)}</text>
    </svg>
  );
}

