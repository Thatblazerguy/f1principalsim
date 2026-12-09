import React from 'react';
import { motion } from 'framer-motion';
import { Activity, Timer, Zap, Flag, Check, Lock, CalendarClock, CloudRain, Sun, LayoutGrid, SlidersHorizontal, ListOrdered, Headphones, Radio, ChevronRight } from 'lucide-react';
import { btn, btnClass } from '../HubLayout.tsx';
import { CircuitThumb } from './CircuitMap.tsx';

export type WeekendView = 'overview' | 'prep' | 'engineer' | 'session' | 'results';

const STEP_ICON: Record<string, any> = { practice: Activity, qualifying: Timer, sprint: Zap, race: Flag };

export function WeekendHeader({
  round, intel, year, totalRounds, raceDateLabel, daysUntilRace, weather, session, view, setView, hasResults,
  loading, canAdvanceDay, onOpenSession, activeSessionId = null, onQuickSim, onRaceControl, onAdvanceDay, statusMessage,
}: any) {
  // The next session to run (available or in progress); the Grand Prix starts from the briefing
  const nextSession = session.nextSession || null;
  const raceNext = nextSession?.id === 'RACE' && nextSession.status !== 'in_progress';
  const views: { id: WeekendView; label: string; icon: any; hidden?: boolean }[] = [
    { id: 'overview', label: 'Overview', icon: LayoutGrid },
    { id: 'prep', label: 'Setup and strategy', icon: SlidersHorizontal, hidden: session.raceDone },
    { id: 'engineer', label: 'Race engineer', icon: Headphones, hidden: session.raceDone },
    { id: 'session', label: 'Sessions', icon: Radio, hidden: !session.live },
    { id: 'results', label: 'Results', icon: ListOrdered, hidden: !hasResults },
  ];

  return (
    <header className="wk-head" aria-label="Race weekend">
      <div className="wk-head-main">
        <div className="wk-head-id">
          <CircuitThumb grandPrix={round.name} corners={intel?.corners ?? null} className="wk-head-thumb" />
          <div className="wk-head-copy">
            <p className="wk-kicker">
              <span className="wk-roundtag">R{String(round.round).padStart(2, '0')}</span>
              Round {round.round} of {totalRounds} · Season {year}{round.sprint ? ' · Sprint weekend' : ''}
            </p>
            <h1 className="wk-title">{round.name}</h1>
            <p className="wk-sub">{round.circuit} · {intel?.country || round.country}{intel?.region ? `, ${intel.region}` : ''}</p>
          </div>
        </div>

        <dl className="wk-head-facts">
          <div>
            <dt><CalendarClock size={14} strokeWidth={1.5} />Race</dt>
            <dd>{session.raceDone ? 'Complete' : daysUntilRace > 0 ? `In ${daysUntilRace} day${daysUntilRace === 1 ? '' : 's'}` : 'Today'}<em>{raceDateLabel}</em></dd>
          </div>
          <div>
            <dt>{weather?.isWet ? <CloudRain size={14} strokeWidth={1.5} /> : <Sun size={14} strokeWidth={1.5} />}Forecast</dt>
            <dd>{weather ? `${weather.isWet ? 'Wet' : 'Dry'} · ${weather.trackTemperature}°C` : '–'}<em>{weather ? `${weather.rainProbability}% chance of rain` : ''}</em></dd>
          </div>
          <div>
            <dt><span className={`wk-light ${session.live ? 'is-live' : session.raceDone ? 'is-done' : ''}`} />Session</dt>
            <dd>{session.current}<em>{session.next}</em></dd>
          </div>
        </dl>
      </div>

      <div className="wk-head-bar">
        <nav className="wk-views" aria-label="Weekend views">
          {views.filter(v => !v.hidden).map(v => {
            const Icon = v.icon; const on = view === v.id;
            return (
              <button key={v.id} type="button" className={`wk-view ${on ? 'is-on' : ''}`} aria-current={on ? 'page' : undefined} onClick={() => setView(v.id)}>
                {on && <motion.span layoutId="wk-view-active" className="wk-view-active" transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }} />}
                <Icon size={16} strokeWidth={1.5} /><span>{v.label}</span>
              </button>
            );
          })}
        </nav>

        <ol className="wk-rail" aria-label="Sessions">
          {session.steps.map((st: any, i: number) => {
            const Icon = STEP_ICON[st.kind] || Flag;
            const running = st.sessionStatus === 'in_progress';
            const canOpen = session.live && st.status !== 'locked';
            const on = activeSessionId === st.sessionId;
            const prevDay = i > 0 ? session.steps[i - 1].day : null;
            const statusText = st.sessionStatus === 'completed' ? 'completed' : running ? 'in progress' : st.sessionStatus === 'available' ? 'available' : 'upcoming';
            return (
              <li key={st.id} className={`wk-step is-${st.status} ${running ? 'is-live' : ''} ${on ? 'is-current' : ''}`}>
                {st.day !== prevDay && <span className="wk-step-day">{String(st.day || '').slice(0, 3)}</span>}
                <button type="button" className="wk-step-btn" disabled={!canOpen} onClick={() => onOpenSession?.(st.sessionId)}
                  aria-current={on ? 'step' : undefined} aria-label={`${st.label}, ${st.day}, ${statusText}`} title={`${st.label} · ${st.day} · ${statusText}`}>
                  <span className="wk-step-dot">{st.status === 'done' ? <Check size={12} strokeWidth={2} /> : st.status === 'locked' ? <Lock size={11} strokeWidth={1.75} /> : <Icon size={12} strokeWidth={1.75} />}</span>
                  <span>{st.label}</span>
                </button>
                {i < session.steps.length - 1 && <span className="wk-step-link" aria-hidden="true" />}
              </li>
            );
          })}
        </ol>

        <div className="wk-actions">
          {!session.live && !session.raceDone ? (
            <button type="button" className={btnClass('primary')} style={btn('primary', 'md')} onClick={onAdvanceDay} disabled={!canAdvanceDay || loading}>
              <CalendarClock size={16} strokeWidth={1.5} />Simulate 1 day
            </button>
          ) : session.raceDone || !nextSession || (view === 'session' && activeSessionId === nextSession.id) ? null : raceNext ? (
            <>
              <button type="button" className={btnClass('primary')} style={btn('primary', 'md')} onClick={onQuickSim} disabled={loading}>
                <Zap size={16} strokeWidth={1.5} />Quick race
              </button>
              <button type="button" className={btnClass('secondary')} style={btn('secondary', 'md')} onClick={onRaceControl} disabled={loading}>
                <Flag size={16} strokeWidth={1.5} />Race control
              </button>
            </>
          ) : (
            <button type="button" className={btnClass('primary')} style={btn('primary', 'md')} onClick={() => onOpenSession?.(null)} disabled={loading}>
              {nextSession.status === 'in_progress' ? <Radio size={16} strokeWidth={1.5} /> : <ChevronRight size={16} strokeWidth={1.5} />}
              {nextSession.status === 'in_progress' ? `Resume ${nextSession.short}` : `Go to ${nextSession.short}`}
            </button>
          )}
        </div>
      </div>

      {(statusMessage || loading) && (
        <p className="wk-status" role="status">{loading ? <span className="wk-spinner" aria-hidden="true" /> : null}{loading ? 'Running session…' : statusMessage}</p>
      )}
    </header>
  );
}
