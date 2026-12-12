import React, { useMemo, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
  AlertCircle, ArrowRight, Award, Check, ChevronDown, Crown, Film, Search, Sparkles, Star, Trophy, Users, X,
} from 'lucide-react';
import { getDriverHeadshotUrl } from '../../data/drivers.js';
import { seasonAwards, awardDef } from '../../game/awards/index.js';
import { brandingFor, markerColor } from '../../utils/teamBranding.js';
import { buildSeasonFinale } from '../season/seasonFinaleModel.ts';
import { DriverCard } from '../cards/DriverCard.tsx';
import { cardModel } from '../cards/driverCardModel.ts';
import './offseason.css';

const EASE = [0.22, 1, 0.36, 1] as const;
const P = (n: any) => (n ? `P${n}` : '–');
const money = (n: number) => `$${(Math.round((n || 0) * 10) / 10).toFixed(1)}M`;
const ovrOf = (d: any) => Math.round(((d.pace || 0) + (d.quali || 0) + (d.racecraft || 0) + (d.consistency || 0)) / 4);

export type MarketQuote = { team: any | null; cost: number; chance: number | null };
type Tab = 'review' | 'lineup' | 'market';

export type OffseasonHubProps = {
  appState: any;
  report: any;
  roster: any[];
  activeNames: string[];
  candidates: any[];
  quote: (d: any) => MarketQuote;
  scoutNotes: (d: any) => string[];
  advisorNotes: string[];
  keepSponsors: boolean | null;
  onSponsors: (keep: boolean) => void;
  onRelease: (name: string) => void;
  onSign: (d: any) => void;
  onSetup: () => void;
  onReplayFinale: () => void;
  onReplayAwards: () => void;
  initialTab?: Tab;
};

function teamColour(s: any, team: string | null | undefined) {
  const b = team ? brandingFor(s, team) : null;
  return b ? markerColor(b) : '#85858b';
}

function Headshot({ d, size = 40 }: { d: any; size?: number }) {
  const [ok, setOk] = useState(true);
  const initials = String(d?.name || '').split(' ').map((p: string) => p[0]).slice(0, 2).join('');
  return ok
    ? <img className="os-face" src={getDriverHeadshotUrl(d)} alt="" width={size} height={size} loading="lazy" onError={() => setOk(false)} />
    : <span className="os-face os-face-fallback" style={{ width: size, height: size }}>{initials}</span>;
}

// ─── Review ─────────────────────────────────────────────────────────────────

function Payouts({ report }: { report: any }) {
  const parts = [
    { key: 'tv', label: 'F1 TV rights share', sub: 'Shared by every team on presence and standings', v: report.tvRights || 0, tone: 'a' },
    { key: 'prize', label: 'Constructor prize money', sub: `For finishing ${P(report.position)} in the constructors’ championship`, v: report.prize || 0, tone: 'b' },
    { key: 'spons', label: 'Sponsor payouts', sub: 'Loyalty bonuses and targets met', v: report.sponsorTotal || 0, tone: 'c' },
  ];
  const total = parts.reduce((a, p) => a + p.v, 0);
  const [open, setOpen] = useState(false);
  return (
    <section className="os-panel os-payouts">
      <header className="os-panel-head">
        <h3>Season payouts</h3>
        <b className="os-pos-num">+{money(total)}</b>
      </header>
      <div className="os-stack" aria-hidden>
        {parts.map((p) => p.v > 0 && <span key={p.key} className={`tone-${p.tone}`} style={{ flexGrow: p.v }} />)}
      </div>
      <ul className="os-rows">
        {parts.map((p) => (
          <li key={p.key}>
            <i className={`os-dot tone-${p.tone}`} />
            <span><strong>{p.label}</strong><em>{p.sub}</em></span>
            <b>+{money(p.v)}</b>
          </li>
        ))}
      </ul>
      {report.sponsorDetails?.length > 0 && (
        <>
          <button type="button" className="os-disclose" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            {open ? 'Hide' : 'Show'} sponsor breakdown <ChevronDown size={14} style={{ transform: open ? 'rotate(180deg)' : undefined }} />
          </button>
          {open && (
            <ul className="os-sub-rows">
              {report.sponsorDetails.map((sp: any, i: number) => (
                <li key={i}><span>{sp.slot}: {sp.name}</span><b>+{money(sp.payout)}</b></li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

/** Where the team finished against where the car's pace said it should. */
function CarVsResult({ pos, expected, teams, atr }: { pos: number | null; expected: number | null; teams: number; atr: number }) {
  const n = Math.max(teams, pos || 0, expected || 0, 2);
  const at = (p: number) => `${((p - 1) / (n - 1)) * 100}%`;
  const delta = pos && expected ? expected - pos : null;
  const atrPct = Math.round(atr * 100);
  return (
    <section className="os-panel">
      <header className="os-panel-head"><h3>Result against the car</h3></header>
      <div className="os-track" role="img" aria-label={`Finished ${P(pos)}, car ranked ${P(expected)}`}>
        <div className="os-track-line" />
        {Array.from({ length: n }, (_, i) => <span key={i} className="os-track-tick" style={{ left: at(i + 1) }} />)}
        {expected && <span className="os-track-mark is-car" style={{ left: at(expected) }}><em>Car {P(expected)}</em></span>}
        {pos && <span className={`os-track-mark is-you ${delta != null && delta > 0 ? 'is-up' : delta != null && delta < 0 ? 'is-down' : ''}`} style={{ left: at(pos) }}><em>You {P(pos)}</em></span>}
      </div>
      <p className="os-note">
        {delta == null ? 'No classified result this season.'
          : delta > 0 ? `Finished ${delta} place${delta > 1 ? 's' : ''} above the car’s pace.`
            : delta < 0 ? `Finished ${-delta} place${delta < -1 ? 's' : ''} below the car’s pace.`
              : 'Finished exactly where the car’s pace put you.'}
      </p>
      <div className="os-atr">
        <div className="os-atr-top">
          <span>Aero testing allocation next season</span>
          <b className={atr > 1 ? 'is-pos' : atr < 1 ? 'is-neg' : ''}>{atrPct}%</b>
        </div>
        <div className="os-meter"><span style={{ width: `${Math.min(100, (atrPct / 150) * 100)}%` }} /><i style={{ left: `${(100 / 150) * 100}%` }} /></div>
        <p className="os-note">Lower-placed teams get more wind tunnel and CFD time, so the field converges. 100% is the baseline.</p>
      </div>
    </section>
  );
}

function Honours({ s, data, season }: { s: any; data: any; season: number }) {
  const awards = seasonAwards(s, season);
  const champ = data.driverChampion;
  const cons = data.constructorChampion;
  const mine = s.team?.name;
  return (
    <section className="os-panel">
      <header className="os-panel-head"><h3>Season {season} honours</h3></header>
      <ul className="os-honours">
        {champ && (
          <li>
            <Crown size={15} className="os-gold" />
            <span><em>Drivers’ champion</em><strong>{champ.name}</strong></span>
            <i style={{ background: teamColour(s, champ.team) }} title={champ.team} />
          </li>
        )}
        {cons && (
          <li>
            <Trophy size={15} className="os-gold" />
            <span><em>Constructors’ champion</em><strong>{cons.name}{cons.name === mine ? ' (you)' : ''}</strong></span>
            <i style={{ background: teamColour(s, cons.name) }} />
          </li>
        )}
        {awards.filter((a: any) => a.type !== 'wdc').map((a: any) => (
          <li key={a.id}>
            {a.type === 'futurestar' ? <Sparkles size={15} /> : <Star size={15} />}
            <span><em>{awardDef(a.type)?.name}</em><strong>{a.driver}{a.team === mine ? ' (your driver)' : ''}</strong></span>
            <i style={{ background: teamColour(s, a.team) }} />
          </li>
        ))}
      </ul>
    </section>
  );
}

// ─── Lineup ─────────────────────────────────────────────────────────────────

function Lineup({ s, roster, activeNames, onRelease }: { s: any; roster: any[]; activeNames: string[]; onRelease: (n: string) => void }) {
  const [confirm, setConfirm] = useState<string | null>(null);
  const reduce = !!useReducedMotion();
  const seats = [...roster, ...Array.from({ length: Math.max(0, 2 - roster.length) }, () => null)];
  return (
    <div className="os-lineup">
      {seats.map((d: any, i: number) => {
        if (!d) {
          return (
            <div key={`empty-${i}`} className="os-seat is-empty">
              <Users size={22} />
              <strong>Empty race seat</strong>
              <span>Sign a driver in the Driver market. Two are needed to race.</span>
            </div>
          );
        }
        const model = cardModel(d, { appState: s, teamName: s.team?.name, role: activeNames.includes(d.name) ? 'RACE' : 'RES' });
        return (
          <motion.div key={d.name} className="os-seat" layout={!reduce} initial={reduce ? false : { opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease: EASE, delay: i * 0.06 }}>
            <div className="os-seat-card"><DriverCard model={model} headshot={getDriverHeadshotUrl(d)} maxTilt={8} /></div>
            <div className="os-seat-info">
              <span className="os-chip">{activeNames.includes(d.name) ? 'Race driver' : 'Reserve'}</span>
              <dl className="os-facts">
                <div><dt>Age</dt><dd>{d.age}</dd></div>
                <div><dt>Salary</dt><dd>{money(d.salary)}</dd></div>
                <div><dt>Market value</dt><dd>{money(d.market)}</dd></div>
              </dl>
              {confirm === d.name ? (
                <div className="os-confirm" role="group" aria-label={`Release ${d.name}?`}>
                  <span>Release {d.name.split(' ').slice(-1)[0]}?</span>
                  <button type="button" className="os-btn is-danger is-sm" onClick={() => { setConfirm(null); onRelease(d.name); }}>Release</button>
                  <button type="button" className="os-btn is-sm" onClick={() => setConfirm(null)}>Keep</button>
                </div>
              ) : (
                <button type="button" className="os-btn is-ghost is-sm" onClick={() => setConfirm(d.name)}>Release driver</button>
              )}
            </div>
          </motion.div>
        );
      })}
    </div>
  );
}

// ─── Market ─────────────────────────────────────────────────────────────────

type Filter = 'all' | 'free' | 'grid';
type Sort = 'ovr' | 'fee' | 'age';
const PAGE = 18;

function Market({ s, candidates, roster, quote, scoutNotes, onSign }: { s: any; candidates: any[]; roster: any[]; quote: (d: any) => MarketQuote; scoutNotes: (d: any) => string[]; onSign: (d: any) => void }) {
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [sort, setSort] = useState<Sort>('ovr');
  const [affordable, setAffordable] = useState(false);
  const [shown, setShown] = useState(PAGE);
  const [open, setOpen] = useState<string | null>(null);
  const budget = s.team?.budget || 0;
  const full = roster.length >= 3;

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return candidates
      .map((d) => ({ d, ovr: ovrOf(d), ...quote(d) }))
      .filter((r) => (filter === 'free' ? !r.team : filter === 'grid' ? !!r.team : true))
      .filter((r) => !affordable || r.cost <= budget)
      .filter((r) => !needle || r.d.name.toLowerCase().includes(needle) || (r.team?.name || '').toLowerCase().includes(needle))
      .sort((a, b) => (sort === 'fee' ? a.cost - b.cost : sort === 'age' ? a.d.age - b.d.age : b.ovr - a.ovr));
  }, [candidates, quote, filter, sort, affordable, q, budget]);

  const stars = (ovr: number) => (ovr >= 88 ? 5 : ovr >= 82 ? 4 : ovr >= 75 ? 3 : ovr >= 65 ? 2 : 1);

  return (
    <div className="os-market">
      <div className="os-market-bar">
        <label className="os-search">
          <Search size={15} />
          <input value={q} onChange={(e) => { setQ(e.target.value); setShown(PAGE); }} placeholder="Search drivers or teams" aria-label="Search drivers or teams" />
          {q && <button type="button" onClick={() => setQ('')} aria-label="Clear search"><X size={14} /></button>}
        </label>
        <div className="os-seg" role="radiogroup" aria-label="Show">
          {([['all', 'All'], ['free', 'Free agents'], ['grid', 'On the grid']] as [Filter, string][]).map(([k, l]) => (
            <button key={k} type="button" role="radio" aria-checked={filter === k} className={filter === k ? 'is-on' : ''} onClick={() => { setFilter(k); setShown(PAGE); }}>{l}</button>
          ))}
        </div>
        <label className="os-check">
          <input type="checkbox" checked={affordable} onChange={(e) => setAffordable(e.target.checked)} /> Affordable only
        </label>
        <label className="os-select">
          Sort
          <select value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
            <option value="ovr">Overall</option>
            <option value="fee">Lowest fee</option>
            <option value="age">Youngest</option>
          </select>
        </label>
      </div>

      {full && <p className="os-banner"><AlertCircle size={15} /> Your roster is full (3 drivers). Release a driver to sign someone new.</p>}

      <div className="os-table" role="table" aria-label="Driver market">
        <div className="os-tr os-th" role="row">
          <span role="columnheader">Driver</span>
          <span role="columnheader">Overall</span>
          <span role="columnheader">Fee</span>
          <span role="columnheader">Chance</span>
          <span role="columnheader" className="sr-only">Action</span>
        </div>
        {rows.slice(0, shown).map(({ d, ovr, team, cost, chance }) => {
          const can = budget >= cost;
          const isOpen = open === d.name;
          return (
            <div key={d.name} className={`os-tr-wrap ${isOpen ? 'is-open' : ''}`}>
              <div className="os-tr" role="row">
                <button type="button" className="os-who" role="cell" onClick={() => setOpen(isOpen ? null : d.name)} aria-expanded={isOpen}>
                  <Headshot d={d} />
                  <span>
                    <strong>{d.name}</strong>
                    <em>{team ? <><i style={{ background: teamColour(s, team.name) }} />{team.name}</> : 'Free agent'} · {d.age}</em>
                  </span>
                  <ChevronDown size={14} className="os-who-caret" />
                </button>
                <span role="cell" className="os-ovr">
                  <b>{ovr}</b>
                  <span className="os-stars" aria-label={`${stars(ovr)} of 5 stars`}>
                    {Array.from({ length: 5 }, (_, i) => <i key={i} className={i < stars(ovr) ? 'is-on' : ''} />)}
                  </span>
                </span>
                <span role="cell" className={`os-fee ${can ? '' : 'is-neg'}`}>{money(cost)}<em>{team ? 'Buy-out' : 'Salary'}</em></span>
                <span role="cell" className="os-chance">{chance == null ? <em>Signs</em> : `${Math.round(chance * 100)}%`}</span>
                <span role="cell">
                  <button type="button" className="os-btn is-sm" disabled={full || !can} onClick={() => onSign(d)}>
                    {full ? 'Roster full' : !can ? 'Too costly' : team ? 'Approach' : 'Sign'}
                  </button>
                </span>
              </div>
              {isOpen && (
                <div className="os-scout">
                  <div className="os-scout-stats">
                    {[['Pace', d.pace], ['Quali', d.quali], ['Racecraft', d.racecraft], ['Consistency', d.consistency], ['Tyres', d.tyre], ['Wet', d.wet]].map(([l, v]) => (
                      <div key={l as string}><span>{l}</span><div className="os-meter is-thin"><span style={{ width: `${Math.min(100, Number(v) || 0)}%` }} /></div><b>{v == null ? '–' : Math.round(Number(v))}</b></div>
                    ))}
                  </div>
                  <ul>{scoutNotes(d).map((n) => <li key={n}>{n}</li>)}</ul>
                </div>
              )}
            </div>
          );
        })}
        {rows.length === 0 && <p className="os-empty">No drivers match. Try another filter.</p>}
      </div>
      {rows.length > shown && (
        <button type="button" className="os-btn os-more" onClick={() => setShown((n) => n + PAGE)}>Show more ({rows.length - shown} left)</button>
      )}
    </div>
  );
}

// ─── Checklist rail ─────────────────────────────────────────────────────────

function Checklist({ s, roster, keepSponsors, onSponsors, onSetup, advisorNotes, goLineup }: {
  s: any; roster: any[]; keepSponsors: boolean | null; onSponsors: (k: boolean) => void; onSetup: () => void; advisorNotes: string[]; goLineup: () => void;
}) {
  const next = (s.season.year || 1) + 1;
  const budget = s.team?.budget || 0;
  const salaries = roster.reduce((a, d) => a + (d.salary || 0), 0);
  const items = [
    { ok: roster.length >= 2, label: 'Driver lineup', detail: `${Math.min(roster.length, 2)} of 2 race seats filled`, action: roster.length < 2 ? goLineup : null },
    { ok: keepSponsors !== null, label: 'Sponsors', detail: keepSponsors === null ? 'Choose below' : keepSponsors ? 'Keeping current partners' : 'Seeking new partners' },
    { ok: budget >= 0, label: 'Budget', detail: budget >= 0 ? `${money(budget)} available` : 'The team can’t start in debt' },
  ];
  const ready = items.every((i) => i.ok);
  const done = items.filter((i) => i.ok).length;
  return (
    <aside className="os-rail">
      <section className="os-panel os-checklist">
        <p className="os-eyebrow">Road to season {next}</p>
        <div className="os-progress"><span style={{ width: `${(done / items.length) * 100}%` }} /></div>
        <ol>
          {items.map((i) => (
            <li key={i.label} className={i.ok ? 'is-ok' : ''}>
              <span className="os-tick">{i.ok ? <Check size={13} strokeWidth={2.5} /> : null}</span>
              <span><strong>{i.label}</strong><em>{i.detail}</em></span>
              {i.action && <button type="button" className="os-link" onClick={i.action}>Fix</button>}
            </li>
          ))}
        </ol>
        <div className="os-seg is-full" role="radiogroup" aria-label="Sponsors for next season">
          <button type="button" role="radio" aria-checked={keepSponsors === true} className={keepSponsors === true ? 'is-on' : ''} onClick={() => onSponsors(true)}>Keep current</button>
          <button type="button" role="radio" aria-checked={keepSponsors === false} className={keepSponsors === false ? 'is-on' : ''} onClick={() => onSponsors(false)}>Seek new</button>
        </div>
        <dl className="os-budget">
          <div><dt>Budget</dt><dd className={budget < 0 ? 'is-neg' : ''}>{money(budget)}</dd></div>
          <div><dt>Driver salaries</dt><dd>{money(salaries)}</dd></div>
        </dl>
        <button type="button" className="os-btn is-primary is-block" disabled={!ready} onClick={onSetup}>
          Continue to season setup <ArrowRight size={16} />
        </button>
        {!ready && <p className="os-note os-center">Finish the checklist to continue.</p>}
      </section>
      {advisorNotes.length > 0 && (
        <section className="os-panel">
          <p className="os-eyebrow">Board advisor</p>
          <ul className="os-advice">{advisorNotes.map((n) => <li key={n}>{n}</li>)}</ul>
        </section>
      )}
    </aside>
  );
}

// ─── Page ───────────────────────────────────────────────────────────────────

/**
 * The offseason hub: how the season went, the driver lineup and market, and
 * the checklist that leads into next season's setup.
 */
export function OffseasonHub(p: OffseasonHubProps) {
  const { appState: s, report } = p;
  const reduce = !!useReducedMotion();
  const season = s.season.year || 1;
  const data = useMemo(() => buildSeasonFinale(s, season), [s, season]);
  const me: any = data.player || { pos: null, points: 0, grade: "–", headline: "No classified results this season" };
  const accent = teamColour(s, s.team?.name);
  const [tab, setTab] = useState<Tab>(p.initialTab || 'review');
  const awards = seasonAwards(s, season);
  const teamsCount = (s.aiTeams?.length || 0) + 1;

  const tabs: { id: Tab; label: string; badge?: string }[] = [
    { id: 'review', label: 'Season review' },
    { id: 'lineup', label: 'Lineup', badge: p.roster.length < 2 ? '!' : `${p.roster.length}` },
    { id: 'market', label: 'Driver market' },
  ];

  return (
    <div className="os-page" style={{ ['--os-team' as any]: accent }}>
      <motion.header className="os-hero" initial={reduce ? false : { opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, ease: EASE }}>
        <div className="os-hero-main">
          <p className="os-eyebrow">Offseason · Season {season} complete</p>
          <h1>{s.team?.name}</h1>
          <p className="os-headline">
            <span className={`os-grade g-${String(me.grade || '').replace(/[^A-D]/g, '').toLowerCase() || 'x'}`}>{me.grade}</span>
            {me.headline}
          </p>
          <div className="os-hero-actions">
            <button type="button" className="os-btn" onClick={p.onReplayFinale}><Film size={15} /> Replay the finale</button>
            {awards.length > 0 && <button type="button" className="os-btn" onClick={p.onReplayAwards}><Award size={15} /> Awards night</button>}
          </div>
        </div>
        <dl className="os-hero-stats">
          <div className="is-big"><dt>Constructors</dt><dd>{P(me.pos)}<em>of {teamsCount}</em></dd></div>
          <div><dt>Points</dt><dd>{Math.round(me.points || 0)}</dd></div>
          <div><dt>Wins</dt><dd>{me.wins || 0}</dd></div>
          <div><dt>Podiums</dt><dd>{me.podiums || 0}</dd></div>
          <div><dt>Poles</dt><dd>{me.poles || 0}</dd></div>
          <div><dt>Car pace rank</dt><dd>{P(me.expectedPos ?? report?.carRank)}</dd></div>
        </dl>
      </motion.header>

      <div className="os-body">
        <div className="os-main">
          <nav className="os-tabs" role="tablist" aria-label="Offseason">
            {tabs.map((t) => (
              <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'is-on' : ''} onClick={() => setTab(t.id)}>
                {t.label}{t.badge && <span className={`os-badge ${t.badge === '!' ? 'is-warn' : ''}`}>{t.badge}</span>}
                {tab === t.id && <motion.span layoutId="os-tab-ink" className="os-tab-ink" transition={{ duration: reduce ? 0 : 0.3, ease: EASE }} />}
              </button>
            ))}
          </nav>
          <AnimatePresence mode="wait">
            <motion.div key={tab} role="tabpanel" initial={reduce ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={reduce ? undefined : { opacity: 0, y: -4 }} transition={{ duration: 0.25, ease: EASE }}>
              {tab === 'review' && (
                <div className="os-review">
                  {report ? <Payouts report={report} /> : <section className="os-panel"><p className="os-note">Working out the season’s payouts…</p></section>}
                  <CarVsResult pos={me.pos} expected={me.expectedPos ?? report?.carRank ?? null} teams={teamsCount} atr={report?.atrMultiplier ?? 1} />
                  <Honours s={s} data={data} season={season} />
                </div>
              )}
              {tab === 'lineup' && <Lineup s={s} roster={p.roster} activeNames={p.activeNames} onRelease={p.onRelease} />}
              {tab === 'market' && <Market s={s} candidates={p.candidates} roster={p.roster} quote={p.quote} scoutNotes={p.scoutNotes} onSign={p.onSign} />}
            </motion.div>
          </AnimatePresence>
        </div>
        <Checklist s={s} roster={p.roster} keepSponsors={p.keepSponsors} onSponsors={p.onSponsors} onSetup={p.onSetup} advisorNotes={p.advisorNotes} goLineup={() => setTab('market')} />
      </div>
    </div>
  );
}
