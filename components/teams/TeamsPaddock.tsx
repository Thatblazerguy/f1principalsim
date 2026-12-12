import React, { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Swords, Trophy, Medal, Flag, CircleSlash } from 'lucide-react';
import { TeamCrest, PaletteBar } from '../myteam/identityParts.tsx';
import { PILLARS, THREAT_LABEL, gridAverage, headToHead, scoutingNotes, type TeamView, type FormChip } from './teamsModel.ts';
import './teams.css';

type Props = {
  appState: any;
  teams: TeamView[];
  started: boolean;
  selected: string;
  onSelect: (name: string) => void;
};

const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] || "th"}`;
const toneOf = (c: FormChip) => (c.pos == null || c.retired ? 'dnf' : c.pos <= 3 ? 'podium' : c.points > 0 ? 'points' : 'none');

function FormStrip({ form, slots = 5 }: { form: FormChip[]; slots?: number }) {
  const pad = Array.from({ length: Math.max(0, slots - form.length) });
  return (
    <span className="tp-form" aria-label={form.length ? `Last ${form.length} races: ${form.map((f) => (f.pos == null || f.retired ? 'DNF' : `P${f.pos}`)).join(', ')}` : 'No races yet'}>
      {pad.map((_, i) => <i key={`p${i}`} className="is-empty" />)}
      {form.map((f) => (
        <i key={f.round} className={`is-${toneOf(f)}`} title={`R${f.round} ${f.name}: ${f.pos == null || f.retired ? 'DNF' : `P${f.pos}`}, ${f.points} pts`}>
          {f.pos == null || f.retired ? '×' : f.pos}
        </i>
      ))}
    </span>
  );
}

function teamVars(t: TeamView): React.CSSProperties {
  const b = t.branding || {};
  return { ['--tp' as string]: b.primary, ['--ts' as string]: b.secondary, ['--tm' as string]: t.color };
}

function GapLabel({ gap }: { gap: number | null }) {
  if (gap == null) return <span className="tp-gap is-none">—</span>;
  if (gap === 0) return <span className="tp-gap">Level</span>;
  return <span className={`tp-gap ${gap > 0 ? 'is-ahead' : 'is-behind'}`}>{gap > 0 ? '+' : '−'}{Math.abs(gap)}</span>;
}

// ─── Left: constructor list ───────────────────────────────────────────────────
function TeamList({ teams, started, selected, onSelect }: { teams: TeamView[]; started: boolean; selected: string; onSelect: (n: string) => void }) {
  const [sort, setSort] = useState<'standings' | 'rating'>('standings');
  const rows = sort === 'rating' ? [...teams].sort((a, b) => a.ovrRank - b.ovrRank) : teams;
  return (
    <section className={`tp-panel tp-list ${started ? '' : 'is-pre'}`} aria-label="Constructors">
      <header className="tp-list-head">
        <h3 className="tp-h3">{started ? 'Constructors' : 'Pre-season grid'}</h3>
        <div className="tp-seg" role="group" aria-label="Sort teams">
          <button type="button" className={sort === 'standings' ? 'is-on' : ''} aria-pressed={sort === 'standings'} onClick={() => setSort('standings')}>{started ? 'Points' : 'Grid'}</button>
          <button type="button" className={sort === 'rating' ? 'is-on' : ''} aria-pressed={sort === 'rating'} onClick={() => setSort('rating')}>Rating</button>
        </div>
      </header>
      <div className="tp-cols" aria-hidden>
        <span>#</span><span>Team</span>{started && <span className="tp-col-form">Form</span>}<span className="r">{started ? 'Pts' : 'OVR'}</span><span className="r">{started ? 'vs you' : ''}</span>
      </div>
      <ol className="tp-rows">
        {rows.map((t, i) => (
          <li key={t.name}>
            <button
              type="button"
              className={`tp-row ${t.isPlayer ? 'is-player' : ''} ${selected === t.name ? 'is-sel' : ''}`}
              style={teamVars(t)}
              aria-pressed={selected === t.name}
              onClick={() => onSelect(t.name)}
            >
              <span className="tp-pos">{sort === 'rating' ? t.ovrRank : (t.pos ?? i + 1)}</span>
              <span className="tp-who">
                <TeamCrest branding={t.branding} size={28} />
                <span className="tp-who-txt">
                  <strong>{t.name}</strong>
                  <em>{t.lineup.filter((d) => !d.reserve).map((d) => d.surname).join(' · ') || 'No drivers'}</em>
                </span>
              </span>
              {started && <FormStrip form={t.form} />}
              <span className="tp-num r">{started && sort === 'standings' ? t.points : t.breakdown.overall}</span>
              <span className="r">{t.isPlayer ? <span className="tp-you">You</span> : started ? <GapLabel gap={t.gapToPlayer} /> : null}</span>
            </button>
          </li>
        ))}
      </ol>
      {started && <p className="tp-legend">
        <span><i className="is-podium" />Podium</span><span><i className="is-points" />Points</span><span><i className="is-none" />No points</span><span><i className="is-dnf" />Retired</span>
      </p>}
    </section>
  );
}

// ─── Right: scouting report ───────────────────────────────────────────────────
function PillarBars({ t, base, refLabel }: { t: TeamView; base: Record<string, number>; refLabel: string }) {
  const lo = 55, hi = 99;
  const pct = (v: number) => `${Math.max(0, Math.min(100, ((v - lo) / (hi - lo)) * 100))}%`;
  return (
    <ul className="tp-pillars">
      {PILLARS.map((p) => {
        const a = t.breakdown[p.key] || 0;
        const b = base[p.key] || 0;
        const d = a - b;
        // From the player's view: a rival's edge is a threat (red), their deficit an opening (green).
        const good = t.isPlayer ? d > 0 : d < 0;
        return (
          <li key={p.key} title={p.hint}>
            <div className="tp-pillar-top">
              <span>{p.label}</span>
              <span className="tp-num">{a}<em className={d === 0 ? '' : good ? 'is-pos' : 'is-neg'}>{d === 0 ? '±0' : `${d > 0 ? '+' : '−'}${Math.abs(d)}`}</em></span>
            </div>
            <div className="tp-track">
              <span className="tp-fill" style={{ width: pct(a) }} />
              <span className="tp-ref" style={{ left: pct(b) }} title={`${refLabel}: ${b}`} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function ScoutPanel({ appState, t, all, started, player }: { appState: any; t: TeamView; all: TeamView[]; started: boolean; player: TeamView | null }) {
  const base = t.isPlayer || !player ? gridAverage(all) : player.breakdown;
  const refLabel = t.isPlayer || !player ? 'Grid average' : player.name;
  const notes = useMemo(() => scoutingNotes(appState, t, player, all, started), [appState, t, player, all, started]);
  const h2h = useMemo(() => (player ? headToHead(appState, t, player.name) : null), [appState, t, player]);
  const lineup = t.lineup;

  return (
    <section className="tp-scout" style={teamVars(t)} aria-label={`${t.name} scouting report`}>
      <header className="tp-hero">
        <div className="tp-hero-id">
          <TeamCrest branding={t.branding} size={76} />
          <div>
            <span className={`tp-threat is-${t.threat}`}>{THREAT_LABEL[t.threat]}</span>
            <h2 className="tp-name">{t.name}</h2>
            <p className="tp-sub">{t.powerUnit} power unit · {t.ovrRank === 1 ? "Top-rated car" : `${ordinal(t.ovrRank)}-rated car`}</p>
            {t.branding && <PaletteBar b={t.branding} height={4} />}
          </div>
        </div>
        <dl className="tp-hero-stats">
          <div><dt>Position</dt><dd>{t.pos ? `P${t.pos}` : '—'}{t.posChange ? <em className={t.posChange > 0 ? 'is-pos' : 'is-neg'}>{t.posChange > 0 ? <ArrowUp size={12} /> : <ArrowDown size={12} />}{Math.abs(t.posChange)}</em> : null}</dd></div>
          <div><dt>Points</dt><dd>{t.points}</dd></div>
          <div><dt>Overall</dt><dd>{t.breakdown.overall}</dd></div>
          <div><dt>{t.isPlayer ? 'Status' : 'Gap to you'}</dt><dd>{t.isPlayer ? 'You' : t.gapToPlayer == null ? '—' : t.gapToPlayer === 0 ? 'Level' : `${t.gapToPlayer > 0 ? '+' : '−'}${Math.abs(t.gapToPlayer)}`}</dd></div>
        </dl>
      </header>

      <div className="tp-tally">
        <span><Trophy size={14} />{t.wins} {t.wins === 1 ? 'win' : 'wins'}</span>
        <span><Medal size={14} />{t.podiums} {t.podiums === 1 ? 'podium' : 'podiums'}</span>
        <span><Flag size={14} />{t.poles} {t.poles === 1 ? 'pole' : 'poles'}</span>
        <span><CircleSlash size={14} />{t.dnfs} {t.dnfs === 1 ? 'retirement' : 'retirements'}</span>
        {started && <span className="tp-tally-form">Form <FormStrip form={t.form} /></span>}
      </div>

      <div className="tp-grid">
        <div className="tp-panel">
          <div className="tp-panel-head">
            <h3 className="tp-h3">{t.isPlayer ? 'Car vs grid average' : 'Car vs yours'}</h3>
            <span className="tp-key"><i className="tp-key-bar" />{t.isPlayer ? 'Us' : 'Them'}<i className="tp-key-ref" />{t.isPlayer ? 'Grid avg' : 'You'}</span>
          </div>
          <PillarBars t={t} base={base} refLabel={refLabel} />
        </div>

        <div className="tp-col">
          <div className="tp-panel">
            <h3 className="tp-h3">Lineup</h3>
            <ul className="tp-lineup">
              {lineup.map((d) => (
                <li key={d.name} className={d.reserve ? 'is-res' : ''}>
                  <img src={d.headshot} alt="" loading="lazy" />
                  <span className="tp-drv">
                    <strong>{d.name}</strong>
                    <em>{d.reserve ? 'Reserve' : d.pos ? `P${d.pos} in drivers · ${d.points} pts` : 'Race seat'}</em>
                  </span>
                  <span className="tp-ovr"><b>{d.ovr}</b><small>OVR</small></span>
                </li>
              ))}
              {!lineup.length && <li className="tp-empty">No drivers signed</li>}
            </ul>
          </div>

          <div className="tp-panel">
            <h3 className="tp-h3">{t.isPlayer ? 'Team read' : 'Scouting notes'}</h3>
            <ul className="tp-notes">
              {notes.map((n, i) => <li key={i} className={`is-${n.tone}`}>{n.text}</li>)}
            </ul>
          </div>
        </div>
      </div>

      {!t.isPlayer && (
        <div className="tp-panel">
          <div className="tp-panel-head">
            <h3 className="tp-h3"><Swords size={14} /> Head to head this season</h3>
            {h2h && <span className="tp-h2h-score">You <b className="is-pos">{h2h.behindUs}</b><span>–</span><b className="is-neg">{h2h.aheadOfUs}</b> {t.name}</span>}
          </div>
          {h2h ? (
            <>
              <div className="tp-h2h-bar" aria-hidden>
                <span className="is-us" style={{ flex: h2h.behindUs || 0.0001 }} />
                <span className="is-them" style={{ flex: h2h.aheadOfUs || 0.0001 }} />
              </div>
              <ol className="tp-races">
                {h2h.recent.map((r) => (
                  <li key={r.round} className={r.aheadOfUs == null ? '' : r.aheadOfUs ? 'is-lost' : 'is-won'}>
                    <span className="tp-race-r">R{r.round}</span>
                    <span className="tp-race-n">{r.name}</span>
                    <span className="tp-race-p"><em>Them</em> P{r.best}</span>
                    <span className="tp-race-p"><em>You</em> {r.ourBest != null ? `P${r.ourBest}` : '—'}</span>
                  </li>
                ))}
              </ol>
              <p className="tp-foot">Best-placed car for each team in every Grand Prix. {h2h.gainedPerRace != null ? `They ${h2h.gainedPerRace >= 0 ? 'gain' : 'lose'} ${Math.abs(h2h.gainedPerRace)} places from the grid on average` : ''}{h2h.avgStops != null ? ` and make ${h2h.avgStops} stops per car.` : '.'}</p>
            </>
          ) : (
            <p className="tp-empty">The head-to-head record starts after the first Grand Prix.</p>
          )}
        </div>
      )}
    </section>
  );
}

export function TeamsPaddock({ appState, teams, started, selected, onSelect }: Props) {
  const player = teams.find((t) => t.isPlayer) || null;
  const current = teams.find((t) => t.name === selected) || player || teams[0];
  const scoutRef = React.useRef<HTMLDivElement>(null);
  const pick = (name: string) => {
    onSelect(name);
    const el = scoutRef.current;
    const list = el?.previousElementSibling as HTMLElement | null;
    // Stacked when the report starts below the list (depends on available width, not the window).
    if (el && list && el.offsetTop > list.offsetTop + 8) {
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      requestAnimationFrame(() => el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' }));
    }
  };
  return (
    <div className="tp-wrap">
    <div className="tp-root">
      <TeamList teams={teams} started={started} selected={current?.name} onSelect={pick} />
      <div ref={scoutRef} style={{ scrollMarginTop: 84, minWidth: 0 }}>
      {current && <ScoutPanel key={current.name} appState={appState} t={current} all={teams} started={started} player={player} />}
      </div>
    </div>
    </div>
  );
}
