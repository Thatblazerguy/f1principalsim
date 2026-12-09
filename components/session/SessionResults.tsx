import React, { useState } from 'react';
import { motion } from 'framer-motion';
import { ChevronRight, Trophy, Flag, ArrowUp, ArrowDown, Minus, Wrench } from 'lucide-react';
import { PRACTICE_PROGRAMMES } from '../../game/weekend/practiceSession.js';
import { Panel, TeamStripe, TyreBadge, carCode, teamColor, fmtLap, fmtGap, COMPOUND_COLOR } from './kit.tsx';

/*
 * Results for a finished session, from the compact result saved with it
 * (game/weekend/sessionRunner.js), so they read the same after a reload.
 */

export function SessionResults({ session, result, playerTeam, onContinue, continueLabel, extra = null, skipped = false }: any) {
  if (skipped) {
    return (
      <div className="ses-root">
        <ResultsHead session={session} subtitle="Skipped" />
        <Panel><p className="ses-empty">This session was skipped. No laps were run.</p></Panel>
        <ContinueBar onContinue={onContinue} label={continueLabel} />
      </div>
    );
  }
  if (!result) {
    return (
      <div className="ses-root">
        <ResultsHead session={session} subtitle="Completed" />
        <Panel><p className="ses-empty">This session was completed in an earlier version of the game; its detailed classification wasn't kept.</p></Panel>
        <ContinueBar onContinue={onContinue} label={continueLabel} />
      </div>
    );
  }
  const kind = session.kind;
  return (
    <div className="ses-root">
      {kind === 'practice' && <PracticeResults session={session} r={result} playerTeam={playerTeam} />}
      {kind === 'qualifying' && <QualifyingResults session={session} r={result} playerTeam={playerTeam} />}
      {(kind === 'sprint' || kind === 'race') && <RaceResults session={session} r={result} playerTeam={playerTeam} />}
      {extra}
      <ContinueBar onContinue={onContinue} label={continueLabel} />
    </div>
  );
}

function ResultsHead({ session, subtitle, children }: any) {
  return (
    <div className="ses-hero is-results">
      <div>
        <p className="ses-kicker"><span className={`ses-tag ${session.kind === 'qualifying' ? 'is-quali' : session.kind === 'sprint' ? 'is-sprint' : session.kind === 'race' ? 'is-race' : ''}`}>{session.short}</span>{session.day} · Results</p>
        <h2 className="ses-title">{session.label}</h2>
        {subtitle && <p className="ses-sub">{subtitle}</p>}
      </div>
      {children}
    </div>
  );
}

function ContinueBar({ onContinue, label }: any) {
  if (!onContinue) return null;
  return (
    <div className="ses-endcta">
      <p>Review done? The weekend moves on to the next session.</p>
      <button type="button" className="ses-btn is-primary" onClick={onContinue}>{label || 'Continue to next session'}<ChevronRight size={15} strokeWidth={1.75} /></button>
    </div>
  );
}

const rowAnim = (i: number) => ({ initial: { opacity: 0, y: 4 }, animate: { opacity: 1, y: 0 }, transition: { duration: 0.2, delay: Math.min(i, 22) * 0.015 } });

/* ─── Practice ─────────────────────────────────────────────────────────── */

function PracticeResults({ session, r, playerTeam }: any) {
  const rows = r.classification || [];
  const ours = rows.filter((x: any) => x.isPlayer);
  const pole = rows[0];
  const compounds = ['Soft', 'Medium', 'Hard', 'Intermediate'].filter((c) => rows.some((x: any) => x.compoundBests?.[c]));
  const longRuns = rows.filter((x: any) => x.longRun?.avg).sort((a: any, b: any) => a.longRun.avg - b.longRun.avg);
  return (
    <>
      <ResultsHead session={session} subtitle={`Fastest: ${pole?.name ?? '–'} ${fmtLap(pole?.best)}${r.isWet ? ' · wet session' : ''} · track grip ${Math.round((r.gripStart ?? 0) * 100)}% → ${Math.round((r.gripEnd ?? 0) * 100)}%`}>
        <div className="ses-podium">
          {ours.map((x: any) => <div key={x.name}><span>{carCode(x.name)}</span><strong>P{x.pos}</strong><em>{fmtLap(x.best)}</em></div>)}
        </div>
      </ResultsHead>
      <div className="ses-grid2 is-results">
        <Panel title="Classification" code="01" className="ses-tower-panel">
          <table className="ses-tower">
            <thead><tr><th>Pos</th><th>Driver</th><th>Team</th><th className="num">Best</th><th className="num">Gap</th><th>Tyre</th><th className="num">Laps</th><th>Programme</th></tr></thead>
            <tbody>{rows.map((x: any, i: number) => (
              <motion.tr key={x.name} {...rowAnim(i)} className={x.isPlayer ? 'is-player' : ''}>
                <td className="ses-pos">{x.pos}</td>
                <td><span className="ses-drv"><TeamStripe color={teamColor(x.teamName, playerTeam)} /><strong>{x.name}</strong></span></td>
                <td className="ses-muted">{x.teamName}</td>
                <td className="num"><strong className={i === 0 ? 'is-purple' : ''}>{fmtLap(x.best)}</strong></td>
                <td className="num">{i === 0 ? '' : fmtGap(x.gap)}</td>
                <td>{x.bestCompound ? <TyreBadge compound={x.bestCompound} /> : '–'}</td>
                <td className="num">{x.laps}</td>
                <td className="ses-muted">{PRACTICE_PROGRAMMES[x.programme as keyof typeof PRACTICE_PROGRAMMES]?.label || (x.programme === 'mixed' ? 'Quali runs + long run' : x.programme)}</td>
              </motion.tr>
            ))}</tbody>
          </table>
        </Panel>
        <div className="ses-col">
          {ours.length > 0 && (
            <Panel title="Driver comparison" code="02">
              <table className="ses-mini">
                <thead><tr><th />{ours.map((x: any) => <th key={x.name} className="num">{carCode(x.name)}</th>)}</tr></thead>
                <tbody>
                  <tr><td>Position</td>{ours.map((x: any) => <td key={x.name} className="num">P{x.pos}</td>)}</tr>
                  <tr><td>Best lap</td>{ours.map((x: any) => <td key={x.name} className="num">{fmtLap(x.best)}</td>)}</tr>
                  <tr><td>Gap to fastest</td>{ours.map((x: any) => <td key={x.name} className="num">{x.pos === 1 ? '–' : fmtGap(x.gap)}</td>)}</tr>
                  {[0, 1, 2].map((k) => <tr key={k}><td>Best S{k + 1}</td>{ours.map((x: any) => <td key={x.name} className="num">{x.bestSectors?.[k]?.toFixed(3) ?? '–'}</td>)}</tr>)}
                  <tr><td>Long run</td>{ours.map((x: any) => <td key={x.name} className="num">{x.longRun ? `${fmtLap(x.longRun.avg)} (${x.longRun.laps}L)` : '–'}</td>)}</tr>
                  <tr><td>Degradation</td>{ours.map((x: any) => <td key={x.name} className="num">{x.longRun?.deg != null ? `${x.longRun.deg >= 0 ? '+' : ''}${x.longRun.deg.toFixed(3)} s/lap` : '–'}</td>)}</tr>
                  <tr><td>Laps</td>{ours.map((x: any) => <td key={x.name} className="num">{x.laps}</td>)}</tr>
                </tbody>
              </table>
            </Panel>
          )}
          <Panel title="Tyre analysis" code="03">
            <table className="ses-mini">
              <thead><tr><th>Compound</th><th className="num">Field best</th><th className="num">Ours</th></tr></thead>
              <tbody>{compounds.map((c) => {
                const best = Math.min(...rows.map((x: any) => x.compoundBests?.[c] ?? Infinity));
                const mine = Math.min(...ours.map((x: any) => x.compoundBests?.[c] ?? Infinity));
                return <tr key={c}><td><TyreBadge compound={c} /> {c}</td><td className="num">{fmtLap(best)}</td><td className="num">{Number.isFinite(mine) ? `${fmtLap(mine)} (+${(mine - best).toFixed(3)})` : '–'}</td></tr>;
              })}</tbody>
            </table>
            {longRuns.length > 0 && (
              <>
                <p className="ses-label">Long-run pace</p>
                <ol className="ses-rank">{longRuns.slice(0, 6).map((x: any) => <li key={x.name} className={x.isPlayer ? 'is-player' : ''}><span>{carCode(x.name)}</span><TyreBadge compound={x.longRun.compound} /><strong>{fmtLap(x.longRun.avg)}</strong><em>{x.longRun.deg != null ? `${x.longRun.deg >= 0 ? '+' : ''}${x.longRun.deg.toFixed(3)}/lap` : ''}</em></li>)}</ol>
              </>
            )}
          </Panel>
          <Panel title="Setup feedback" code="04" aside={r.carXp ? <span className="ses-muted">+{r.carXp} car XP</span> : null}>
            {(r.setupRuns || []).length === 0 ? <p className="ses-empty">No setup test runs this session.</p> : (
              <ul className="ses-runs">{r.setupRuns.map((run: any) => (
                <li key={run.n}><Wrench size={12} strokeWidth={1.6} /><span>Run {run.n} · {carCode(run.driver)}</span><strong>{run.observed >= 0 ? '+' : ''}{run.observed.toFixed(3)}s</strong><em>{run.feedback?.[0]?.text || ''}</em></li>
              ))}</ul>
            )}
            <p className="ses-note">Each run is a measured lap-time delta for the current setup; the setup model learns from it and its recommendation updates in Setup and strategy.</p>
          </Panel>
        </div>
      </div>
    </>
  );
}

/* ─── Qualifying ───────────────────────────────────────────────────────── */

function QualifyingResults({ session, r, playerTeam }: any) {
  const [tab, setTab] = useState<string>('grid');
  const grid = r.grid || [];
  const pole = grid[0];
  const stages = r.stages || [];
  const ours = grid.filter((g: any) => g.isPlayer);
  return (
    <>
      <ResultsHead session={session} subtitle={`${session.id === 'SQ' ? 'Sprint pole' : 'Pole position'}: ${pole?.name ?? '–'} ${fmtLap(pole?.lap)}${r.isWet ? ' · wet' : ''}`}>
        <div className="ses-podium">
          {ours.map((g: any) => <div key={g.name}><span>{carCode(g.name)}</span><strong>P{g.pos}</strong><em>{g.stage === stages[stages.length - 1]?.stageId ? 'Reached ' + g.stage : `Out in ${g.stage}`}</em></div>)}
        </div>
      </ResultsHead>
      <Panel title={tab === 'grid' ? `${session.id === 'SQ' ? 'Sprint' : 'Grand Prix'} grid` : `${tab} classification`} code="01" className="ses-tower-panel" aside={
        <div className="ses-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === 'grid'} className={`ses-tab ${tab === 'grid' ? 'is-on' : ''}`} onClick={() => setTab('grid')}>Grid</button>
          {stages.map((st: any) => <button key={st.stageId} type="button" role="tab" aria-selected={tab === st.stageId} className={`ses-tab ${tab === st.stageId ? 'is-on' : ''}`} onClick={() => setTab(st.stageId)}>{st.stageId}</button>)}
        </div>
      }>
        {tab === 'grid' ? (
          <div className="ses-gridview">
            {grid.map((g: any, i: number) => (
              <motion.div key={g.name} {...rowAnim(i)} className={`ses-slot ${i % 2 ? 'is-right' : ''} ${g.isPlayer ? 'is-player' : ''}`}>
                <span className="ses-slot-pos">{g.pos}</span>
                <TeamStripe color={teamColor(g.teamName, playerTeam)} />
                <span className="ses-slot-name"><strong>{g.name}</strong><em>{g.teamName}</em></span>
                <span className="ses-slot-time">{fmtLap(g.lap)}<em>{g.penalty ? `+${g.penalty} grid penalty (Q${g.qualiPos})` : g.stage}</em></span>
              </motion.div>
            ))}
          </div>
        ) : (() => {
          const st = stages.find((x: any) => x.stageId === tab);
          if (!st) return null;
          return (
            <table className="ses-tower is-quali">
              <thead><tr><th>Pos</th><th>Driver</th><th className="num">Best</th><th className="num">Gap</th><th className="num">S1</th><th className="num">S2</th><th className="num">S3</th><th>Result</th></tr></thead>
              <tbody>{st.rows.map((x: any, i: number) => (
                <React.Fragment key={x.name}>
                  {st.eliminated.length > 0 && i === st.rows.length - st.eliminated.length && <tr className="ses-cutline"><td colSpan={8}><span>Eliminated</span></td></tr>}
                  <tr className={`${x.isPlayer ? 'is-player' : ''} ${x.eliminated ? 'is-elim' : ''}`}>
                    <td className="ses-pos">{x.pos}</td>
                    <td><span className="ses-drv"><TeamStripe color={teamColor(x.teamName, playerTeam)} /><strong>{x.name}</strong></span></td>
                    <td className="num"><strong className={i === 0 ? 'is-purple' : ''}>{fmtLap(x.best)}</strong></td>
                    <td className="num">{i === 0 ? '' : fmtGap(x.gap)}</td>
                    {[0, 1, 2].map((k) => <td key={k} className="num">{x.bestSectors?.[k]?.toFixed(3) ?? '–'}</td>)}
                    <td><em className={`ses-status ${x.eliminated ? 'is-out' : 'is-flying'}`}>{x.eliminated ? 'Eliminated' : st.eliminated.length ? 'Through' : `P${x.pos}`}</em></td>
                  </tr>
                </React.Fragment>
              ))}</tbody>
            </table>
          );
        })()}
      </Panel>
    </>
  );
}

/* ─── Sprint and Grand Prix ────────────────────────────────────────────── */

function standingsTable(map: any) {
  return Object.entries(map || {}).sort((a: any, b: any) => b[1] - a[1]).map(([name, pts]: any, i) => ({ name, pts, pos: i + 1 }));
}

function RaceResults({ session, r, playerTeam }: any) {
  const rows = r.classification || [];
  const winner = rows[0];
  const ours = rows.filter((x: any) => x.isPlayer);
  const ourPts = ours.reduce((a: number, x: any) => a + (x.points || 0), 0);
  const isSprint = r.kind === 'sprint';
  const before = r.standingsBefore; const after = r.standingsAfter;
  const champ = (key: 'drivers' | 'teams') => {
    if (!after) return [];
    const a = standingsTable(after[key]); const b = new Map(standingsTable(before?.[key]).map((x: any) => [x.name, x]));
    return a.map((x: any) => ({ ...x, delta: (b.get(x.name)?.pos ?? x.pos) - x.pos, gained: x.pts - (b.get(x.name)?.pts ?? 0) }));
  };
  const drivers = champ('drivers'); const teams = champ('teams');
  return (
    <>
      <ResultsHead session={session} subtitle={`${winner?.name ?? '–'} wins${r.fastestLap ? ` · fastest lap ${carCode(r.fastestLap.name)} ${fmtLap(r.fastestLap.time)} (lap ${r.fastestLap.lap})` : ''}${r.scLaps?.length ? ' · safety car' : ''} · ${r.laps} laps`}>
        <div className="ses-podium is-race">
          {rows.slice(0, 3).map((x: any, i: number) => <div key={x.name} className={`is-p${i + 1}`}><span>{i === 0 ? <Trophy size={13} strokeWidth={1.6} /> : null}P{i + 1}</span><strong>{carCode(x.name)}</strong><em>{x.teamName}</em></div>)}
          <div className="is-ours"><span>Our points</span><strong>{ourPts}</strong><em>{ours.map((x: any) => `${carCode(x.name)} ${x.retired ? 'DNF' : `P${x.pos}`}`).join(' · ')}</em></div>
        </div>
      </ResultsHead>
      <div className="ses-grid2 is-results">
        <Panel title="Final classification" code="01" className="ses-tower-panel">
          <table className="ses-tower is-race">
            <thead><tr><th>Pos</th><th>Driver</th><th className="num">Grid</th><th className="num">±</th><th className="num">Gap</th><th className="num">Best lap</th><th>Strategy</th><th className="num">Pts</th></tr></thead>
            <tbody>{rows.map((x: any, i: number) => {
              const ch = x.grid != null && !x.retired ? x.grid - x.pos : null;
              return (
                <motion.tr key={x.name} {...rowAnim(i)} className={`${x.isPlayer ? 'is-player' : ''} ${x.retired ? 'is-out' : ''}`}>
                  <td className="ses-pos">{x.retired && !x.classified ? 'DNF' : x.pos}</td>
                  <td><span className="ses-drv"><TeamStripe color={teamColor(x.teamName, playerTeam)} /><strong>{x.name}</strong></span></td>
                  <td className="num">{x.grid ?? '–'}</td>
                  <td className={`num ${ch > 0 ? 'is-up' : ch < 0 ? 'is-down' : ''}`}>{ch == null ? '' : ch > 0 ? <><ArrowUp size={10} />{ch}</> : ch < 0 ? <><ArrowDown size={10} />{-ch}</> : <Minus size={10} />}</td>
                  <td className="num">{x.retired ? <em className="ses-muted" title={x.dnfReason || ''}>{x.dnfReason?.startsWith('Disqualified') ? 'DSQ' : 'DNF'}</em> : i === 0 ? <em className="ses-muted">Winner</em> : `+${x.gap.toFixed(3)}`}{x.penalty && <em className="ses-pen" title="Post-race time penalty">PEN</em>}</td>
                  <td className={`num ${r.fastestLap?.name === x.name ? 'is-purple' : ''}`}>{fmtLap(x.bestLap)}</td>
                  <td><span className="ses-stintmini">{(x.stints || []).map((st: any, k: number) => <i key={k} style={{ background: COMPOUND_COLOR[st.c], flexGrow: Math.max(1, (st.b ?? st.a) - st.a + 1) }} title={`${st.c}: laps ${st.a}–${st.b}`} />)}</span><em className="ses-muted"> {x.stops} stop{x.stops === 1 ? '' : 's'}</em></td>
                  <td className="num"><strong>{x.points || ''}</strong></td>
                </motion.tr>
              );
            })}</tbody>
          </table>
        </Panel>
        <div className="ses-col">
          <Panel title="Drivers' championship" code="02" aside={<span className="ses-muted">{isSprint ? 'After the sprint' : 'After the Grand Prix'}</span>}>
            <ChampTable rows={drivers.slice(0, 10)} highlight={(n: string) => ours.some((o: any) => o.name === n)} />
          </Panel>
          <Panel title="Constructors' championship" code="03">
            <ChampTable rows={teams.slice(0, 11)} highlight={(n: string) => n === playerTeam} color={(n: string) => teamColor(n, playerTeam)} />
          </Panel>
          {!isSprint && (
            <Panel title="Pit strategy summary" code="04">
              <ul className="ses-runs">
                {ours.map((x: any) => <li key={x.name}><Flag size={12} strokeWidth={1.6} /><span>{carCode(x.name)}</span><strong>{(x.stints || []).map((st: any) => st.c[0]).join('–')}</strong><em>{(x.stints || []).slice(1).map((st: any) => `pit L${st.a - 1}`).join(', ') || 'No stop'}</em></li>)}
                {winner && !winner.isPlayer && <li><Trophy size={12} strokeWidth={1.6} /><span>{carCode(winner.name)}</span><strong>{(winner.stints || []).map((st: any) => st.c[0]).join('–')}</strong><em>Winner's strategy</em></li>}
              </ul>
            </Panel>
          )}
        </div>
      </div>
    </>
  );
}

function ChampTable({ rows, highlight, color }: any) {
  if (!rows.length) return <p className="ses-empty">Standings unavailable.</p>;
  return (
    <table className="ses-mini">
      <tbody>{rows.map((x: any) => (
        <tr key={x.name} className={highlight(x.name) ? 'is-player' : ''}>
          <td className="ses-pos">{x.pos}</td>
          <td>{color && <TeamStripe color={color(x.name)} />} {x.name}</td>
          <td className={`num ${x.delta > 0 ? 'is-up' : x.delta < 0 ? 'is-down' : ''}`}>{x.delta > 0 ? <><ArrowUp size={10} />{x.delta}</> : x.delta < 0 ? <><ArrowDown size={10} />{-x.delta}</> : ''}</td>
          <td className="num ses-muted">{x.gained ? `+${x.gained}` : ''}</td>
          <td className="num"><strong>{x.pts}</strong></td>
        </tr>
      ))}</tbody>
    </table>
  );
}

