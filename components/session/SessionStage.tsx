import React, { useRef, useState } from 'react';
import { Lock, History } from 'lucide-react';
import { syncGame } from '../../lib/supabaseApi.js';
import {
  beginPractice, finishPractice, beginQualifying, runQualiStage, decideQualiRun, confirmQualiStage,
  beginRace, createRaceSim, saveRaceProgress, finishSprint, raceLapsFor, skipPractice, lineupBlock,
} from '../../game/weekend/sessionRunner.js';
import { fp1Teams } from '../../game/rookieFp1.js';
import { sessionDef, sessionsFor, WEEKEND_FORMATS } from '../../game/weekend/regulations.js';
import { PracticeCenter } from './PracticeCenter.tsx';
import { QualifyingCenter } from './QualifyingCenter.tsx';
import { QuickRaceWall } from './QuickRaceWall.tsx';
import { SessionResults } from './SessionResults.tsx';
import { RaceStrategyRoom } from '../strategy/RaceStrategyRoom.tsx';
import { Panel, carCode, fmtLap } from './kit.tsx';

/*
 * The weekend's session view. Shows the session the player picked on the
 * header rail (or the next one): its live screen while it can run, its
 * results once it is complete. All game effects go through
 * game/weekend/sessionRunner.js; this file only routes and saves.
 *
 * Before each race session (Sprint and Grand Prix) the Race Strategy Room
 * opens: both cars' plans, then the start. The sprint starts here; the
 * Grand Prix start goes through `onStartGrandPrix({ objective, strategy })`
 * so the weekend screen records the objective, and `onGrandPrixFinish(sim)`
 * hands the finished race back for the full post-race processing (points,
 * finance, development, history...), exactly once.
 */

const SAVE_EVERY_MS = 8000;

export function SessionStage({ s, ctx: weekendCtx, session, sessions, weather, objectives, defaultObjective, onChanged, onStatus, onShowResults, onStartGrandPrix, onGrandPrixFinish, onPlansSynced, onOpenSetup }: any) {
  const [busy, setBusy] = useState(false);
  const [, bump] = useState(0);
  // FP1 runs with the planned rookies in the cars (game/rookieFp1.js); every
  // other session uses the weekend's lineup. baseTeams: who the rookies replace.
  const ctx = session?.id === 'FP1' && weekendCtx?.round
    ? { ...weekendCtx, teams: fp1Teams(s, weekendCtx.round.round, weekendCtx.teams), baseTeams: weekendCtx.teams }
    : weekendCtx;
  const simRef = useRef<{ key: string; sim: any } | null>(null);
  const lastSave = useRef(0);

  if (!session) {
    return <Panel><p className="ses-empty">No session to run right now.</p></Panel>;
  }
  const rec = ctx.wp.sessions?.[session.id] || null;
  const def = sessionDef(session.id);

  /** Apply a session action, save the game, refresh the screen. */
  const act = async (fn: () => any, message?: string | ((r: any) => string), done?: (r: any) => boolean) => {
    if (busy) return null;
    setBusy(true);
    let out: any = null;
    try {
      out = fn();
      // A finished session opens on its results
      if (done && done(out)) onShowResults?.(session.id);
      if (message) onStatus?.(typeof message === 'function' ? message(out) : message);
      bump((n) => n + 1);
      onChanged?.();
      await syncGame();
    } catch (err: any) {
      console.error('[session]', err);
      onStatus?.(`${session.label} failed: ${err?.message || err}`);
    }
    setBusy(false);
    return out;
  };

  // ── Completed: results ──────────────────────────────────────────────
  // The next session is one click away in the hub's bottom bar, not repeated here.
  if (session.status === 'completed') {
    return (
      <SessionResults
        key={session.id}
        session={session}
        result={rec?.result || null}
        skipped={Boolean(rec?.skipped)}
        playerTeam={s.team?.name}
      />
    );
  }

  if (session.status === 'upcoming') {
    const first = sessions.find((x: any) => x.status === 'available' || x.status === 'in_progress');
    return (
      <Panel>
        <p className="ses-empty"><Lock size={14} strokeWidth={1.6} />{session.label} opens after {first ? first.label : 'the earlier sessions'}. Sessions run in order and each runs once.</p>
      </Panel>
    );
  }

  // ── Practice ────────────────────────────────────────────────────────
  if (def.kind === 'practice') {
    return (
      <PracticeCenter
        key={session.id}
        s={s} ctx={ctx} session={session} weather={weather} busy={busy}
        blocked={lineupBlock(s, ctx, session.id)}
        onLineupChanged={() => { bump((n) => n + 1); onChanged?.(); void syncGame(); }}
        onStart={(progs: Record<string, string>) => act(() => beginPractice(s, ctx, session.id, progs), (r: any) => (r ? `${session.label} under way.` : `${session.label} can't start yet: check the lineup.`))}
        onSkip={() => act(() => skipPractice(s, ctx, session.id), (ok: any) => (ok ? `${session.label} skipped. No car XP or setup running from it.` : `${session.label} can't be skipped: a rookie outing is due.`))}
        onComplete={() => act(() => finishPractice(s, ctx, session.id), (r: any) => {
          const ours = (r?.classification || []).filter((x: any) => x.isPlayer).map((x: any) => `${carCode(x.name)} P${x.pos}`).join(', ');
          return `${session.label} complete${ours ? `: ${ours}` : ''}. +${r?.carXp ?? 0} car XP${r?.setupRuns?.length ? `, ${r.setupRuns.length} setup run${r.setupRuns.length > 1 ? 's' : ''} logged` : ''}.`;
        }, (r: any) => Boolean(r))}
      />
    );
  }

  // ── Qualifying / Sprint Qualifying ──────────────────────────────────
  if (def.kind === 'qualifying') {
    return (
      <QualifyingCenter
        key={session.id}
        s={s} ctx={ctx} session={session} weather={weather} busy={busy}
        onBegin={() => act(() => beginQualifying(s, ctx, session.id), `${session.label} under way. Parc fermé: the setup is locked.`)}
        onRunStage={(plans: any) => act(() => runQualiStage(s, ctx, session.id, plans))}
        onDecide={(name: string, d: any) => act(() => decideQualiRun(s, ctx, session.id, name, d), d?.extra != null ? `${name} sent out for another run.` : d?.choice === 'retry' ? `${name} sent out again.` : d?.choice === 'stay' ? `${name} stays in the garage.` : `${name} sticks to the plan.`)}
        onConfirm={() => act(() => confirmQualiStage(s, ctx, session.id), (r: any) => {
          if (!r?.done) return '';
          const ours = r.grid.map((g: any, i: number) => ({ g, i })).filter(({ g }: any) => g.team?.isPlayerTeam).map(({ g, i }: any) => `${carCode(g.driver.name)} P${i + 1}`).join(', ');
          return `${session.label} complete. ${session.id === 'SQ' ? 'Sprint' : 'Grand Prix'} grid set${ours ? `: ${ours}` : ''}. Pole: ${r.grid[0]?.driver.name} ${fmtLap(r.grid[0]?.lap)}. Next: the ${session.id === 'SQ' ? 'sprint' : 'race'} strategy room.`;
        }, (r: any) => Boolean(r?.done))}
      />
    );
  }

  // ── Sprint and Grand Prix ───────────────────────────────────────────
  const isSprint = session.id === 'SPRINT';
  const live = rec?.status === 'in_progress';
  if (!live) {
    // Race Strategy Room: both cars' plans, then lights out
    const grid = isSprint ? ctx.wp.sprintGrid : ctx.wp.grid;
    if (!grid) return <Panel><p className="ses-empty"><Lock size={14} strokeWidth={1.6} />The grid isn't set yet.</p></Panel>;
    return (
      <RaceStrategyRoom
        key={session.id}
        s={s} ctx={ctx} sessionId={session.id} weather={weather} busy={busy}
        objectives={isSprint ? [] : objectives || []} defaultObjective={defaultObjective}
        onPlansSynced={onPlansSynced} onOpenSetup={onOpenSetup}
        onStart={isSprint
          ? ({ strategy }: any) => act(() => beginRace(s, ctx, 'SPRINT', { strategy }), `Sprint: ${raceLapsFor(ctx, 'SPRINT')} laps from the Sprint Qualifying grid. Plans locked.`)
          : async (pick: any) => { if (busy) return; setBusy(true); try { await onStartGrandPrix?.(pick); } finally { setBusy(false); } }}
      />
    );
  }

  const key = `${session.id}:${rec.seed}:${rec.startedAt}`;
  if (!simRef.current || simRef.current.key !== key) simRef.current = { key, sim: createRaceSim(s, ctx, session.id) };
  const sim = simRef.current.sim;
  if (!sim) return <Panel><p className="ses-empty">This race could not be restored.</p></Panel>;

  const onProgress = (x: any, persistNow: boolean) => {
    saveRaceProgress(ctx.wp, session.id, x);
    const now = Date.now();
    if (persistNow || now - lastSave.current > SAVE_EVERY_MS) { lastSave.current = now; syncGame(); }
  };
  const onFinish = async (x: any) => {
    if (isSprint) {
      await act(() => finishSprint(s, ctx, x), (r: any) => {
        const ours = (r?.result?.classification || []).filter((c: any) => c.isPlayer);
        const pts = ours.reduce((a: number, c: any) => a + (c.points || 0), 0);
        return `Sprint complete. ${ours.map((c: any) => `${carCode(c.name)} ${c.retired ? 'DNF' : `P${c.pos}`}`).join(', ')}: ${pts} point${pts === 1 ? '' : 's'}. Qualifying is next.`;
      }, (r: any) => Boolean(r));
      simRef.current = null;
    } else {
      if (busy) return;
      setBusy(true);
      try { await onGrandPrixFinish(x); } finally { setBusy(false); }
    }
  };

  return <QuickRaceWall key={key} s={s} ctx={ctx} sessionId={session.id} sim={sim} weather={weather} onProgress={onProgress} onFinish={onFinish} busy={busy} />;
}

/** Results of the weekend just finished, kept after the round moves on (state.previousWeekend). */
export function PreviousWeekend({ s }: any) {
  const prev = s.previousWeekend;
  const sessions = sessionsFor((WEEKEND_FORMATS as any)[prev?.format] || WEEKEND_FORMATS.standard);
  const ids = sessions.map((x: any) => x.id).filter((id: string) => prev?.sessions?.[id]);
  const [sel, setSel] = useState<string>(() => ids.includes('RACE') ? 'RACE' : ids[ids.length - 1]);
  if (!prev || !ids.length) return null;
  const session = sessions.find((x: any) => x.id === sel) || sessions[0];
  const r = prev.sessions[sel] || {};
  return (
    <div className="ses-root">
      <div className="ses-sessionbar">
        <div className="ses-sessionbar-id"><History size={15} strokeWidth={1.6} /><div><strong>{prev.name}</strong><em>Round {prev.round} · last weekend</em></div></div>
        <div className="ses-tabs" role="tablist">
          {ids.map((id: string) => <button key={id} type="button" role="tab" aria-selected={sel === id} className={`ses-tab ${sel === id ? 'is-on' : ''}`} onClick={() => setSel(id)}>{sessions.find((x: any) => x.id === id)?.short || id}</button>)}
        </div>
      </div>
      <SessionResults key={sel} session={{ ...session, status: 'completed' }} result={r.result} skipped={Boolean(r.skipped)} playerTeam={s.team?.name} />
    </div>
  );
}
