import React, { Suspense, lazy, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Wallet, LayoutGrid, Coins, Star, FileSignature, Handshake, Plus, Eye, BarChart3, AlertTriangle, Check, Rotate3d, Trophy, CalendarClock, Palette } from 'lucide-react';
import { btn, btnClass, pageTitle, pageSubtitle } from '../HubLayout.tsx';
import { AnimatedNumber } from '../ui/motion.tsx';
import { usePrefersReducedMotion } from '../driverToolsMotion.ts';
import { TIERS, TIER_BY_ID, findSponsor } from '../../data/sponsors.js';
import { quoteOffer, releaseContract } from '../../game/sponsorship/registry.js';
import { getPortfolio, getCommercialOverview, getRevenueAnalytics, getSponsorObjectives, getMilestones, tierLabel, describeBonus } from '../../utils/commercialModel.js';
import { resolveLivery, markerColor } from '../../utils/teamBranding.js';
import { Modal, DialogHead, money, EASE } from './commercialUi.tsx';
import { Marketplace, NegotiationPanel } from './Marketplace.tsx';
import { SponsorMark, carNamesFor, PREVIEW_ZONE } from '../myteam/identityParts.tsx';
import { CAR_ZONE_LABELS } from './LiveryStudio.tsx';
import { VIEWS, type CamView } from './studioViews.ts';
import './commercial.css';
import '../myteam/myteam.css';

const LiveryStudio = lazy(() => import('./LiveryStudio.tsx'));
const hasWebGL = () => { try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); } catch { return false; } };
const seasonsText = (n: number) => `${n} season${n === 1 ? '' : 's'}`;

// ─── KPIs ───────────────────────────────────────────────────────────────────
function Kpis({ ov, an, open, setOpen }: any) {
  const items = [
    { id: 'cash', icon: Wallet, label: 'Cash reserve', value: ov.cash, fmt: (v: number) => money(v), trend: ov.cashTrend, trendLabel: 'net last race' },
    { id: 'annual', icon: Coins, label: 'Sponsor value a season', value: ov.annual, fmt: (v: number) => money(v) },
    { id: 'slots', icon: LayoutGrid, label: 'Partners signed', value: ov.filled, fmt: (v: number) => `${Math.round(v)}/${ov.slots}` },
    { id: 'standing', icon: Star, label: 'Commercial standing', value: ov.standing.score, fmt: (v: number) => String(Math.round(v)) },
    { id: 'value', icon: FileSignature, label: 'Remaining contract value', value: ov.contractValue, fmt: (v: number) => money(v) },
    { id: 'bonus', icon: Trophy, label: 'Bonuses earned this season', value: ov.bonusesPaid, fmt: (v: number) => money(v) },
  ];
  const st = ov.standing;
  const detail: Record<string, React.ReactNode> = {
    cash: <p>Team budget now. Sponsor payments arrive every race, performance clauses as they are met. {ov.cashTrend != null ? `Last race net: ${ov.cashTrend >= 0 ? '+' : ''}${money(ov.cashTrend)}.` : 'No race finances yet this season.'}</p>,
    annual: <p>Total value of every active contract for this season, {money(ov.perRace, 2)} paid each race. Bonus clauses come on top.</p>,
    slots: <p>{TIERS.map(t => `${t.label}: ${t.slots} slot${t.slots > 1 ? 's' : ''}`).join(' · ')}. A team holds one sponsor per category, and each brand can back only one team.</p>,
    standing: <p>What brands judge you on: reputation {st.reputation}, constructors' position P{st.position}{st.prevPosition ? ` (last season P${st.prevPosition})` : ''}, driver popularity {st.popularity}. Higher standing opens bigger brands and raises every quote.</p>,
    value: <p>Value still owed across all contract years, {money(ov.contractValue)}. Ending a deal early costs a quarter of what is left on it.</p>,
    bonus: <p>Win and podium clauses pay after each race; constructors' position, points and drivers' title clauses pay at the end of the season. Each is paid once.</p>,
  };
  return (
    <div className="cm-kpis-wrap">
      <div className="cm-kpis" role="tablist" aria-label="Commercial overview">
        {items.map(k => {
          const on = open === k.id; const Icon = k.icon;
          return (
            <button key={k.id} type="button" role="tab" aria-selected={on} aria-controls="cm-kpi-detail" className={`cm-kpi ${on ? 'is-on' : ''}`} onClick={() => setOpen(on ? null : k.id)}>
              <span className="cm-kpi-k"><Icon size={14} strokeWidth={1.5} />{k.label}</span>
              <strong><AnimatedNumber value={k.value} formatter={k.fmt} /></strong>
              {k.trend != null && <em className={k.trend > 0 ? 'is-up' : k.trend < 0 ? 'is-down' : ''}>{k.trend > 0 ? '▲' : k.trend < 0 ? '▼' : '–'} {money(Math.abs(k.trend))} {k.trendLabel}</em>}
            </button>
          );
        })}
      </div>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div id="cm-kpi-detail" className="cm-kpi-detail" key={open} initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} transition={{ duration: 0.25, ease: EASE }}>
            <div>{detail[open]}{open === 'annual' && an.byTier.some((t: any) => t.annual) ? <p className="cm-muted">{an.byTier.filter((t: any) => t.annual).map((t: any) => `${t.label} ${money(t.annual)}`).join(' · ')}</p> : null}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

// ─── Portfolio ──────────────────────────────────────────────────────────────
function Portfolio({ port, selected, onSelect }: any) {
  return (
    <section className="cm-panel cm-portfolio" aria-labelledby="cm-port-title">
      <div className="cm-panel-head"><h2 id="cm-port-title" className="cm-panel-title"><span className="cm-code">01</span>Portfolio</h2></div>
      {TIERS.map(t => (
        <div key={t.id} className="cm-tier-group">
          <p className="cm-kicker">{t.label}<em> · {t.visibility}</em></p>
          <ul className="cm-slots">
            {port.filter((p: any) => p.tier === t.id).map((p: any) => {
              const c = p.contract; const on = selected === p.key;
              return (
                <li key={p.key}>
                  <button type="button" className={`cm-slot ${c ? '' : 'is-vacant'} ${on ? 'is-on' : ''}`} onClick={() => onSelect(p.key)} aria-pressed={on}>
                    {c ? (
                      <>
                        <span className="cm-slot-top"><span className="cm-slot-name">{p.label}</span><span className={`cm-status is-${p.status === 'Active' ? 'ok' : 'warn'}`}>{p.status}</span></span>
                        <span className="cm-slot-sponsor"><SponsorMark sponsor={c} size={32} /><span><strong>{c.name}</strong><em>{money(c.annualValue ?? c.monthlyIncome * 24)} a season · to season {c.endYear}</em></span></span>
                      </>
                    ) : (
                      <span className="cm-slot-empty"><Plus size={14} strokeWidth={1.5} />{p.label}: find a partner</span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </section>
  );
}

// ─── Contract dialog ────────────────────────────────────────────────────────
function ContractDialog({ appState, slotKey, onClose, onChanged, onFind }: any) {
  const [mode, setMode] = useState<'view' | 'renew' | 'terminate'>('view');
  const p = slotKey ? getPortfolio(appState).find((x: any) => x.key === slotKey) : null;
  if (!p) return null;
  const c = p.contract;
  const close = () => { setMode('view'); onClose(); };
  const year = appState.season?.year || 1;
  const terminate = () => {
    const r = releaseContract(appState, appState.team, slotKey, { reason: 'terminated' });
    onChanged(`${c.name} released${r?.fee ? ` for a ${money(r.fee)} buy-out` : ''}. The brand is back in the sponsor pool.`);
    close();
  };
  const sponsor: any = c ? (findSponsor(c.sponsorId) || { id: c.sponsorId, name: c.name, prestige: c.brandPrestige }) : null;
  const renewQuote = c && sponsor ? quoteOffer(appState, appState.team, sponsor, c.tier, 2) : null;
  return (
    <Modal open={!!slotKey} onClose={close} labelId="cm-pl-title" wide>
      <DialogHead id="cm-pl-title" kicker={`${p.label} · ${TIER_BY_ID[p.tier].visibility}`} title={c ? c.name : 'Vacant slot'} onClose={close}>
        {c && <SponsorMark sponsor={c} size={44} />}
      </DialogHead>
      {!c ? (
        <>
          <p className="cm-dialog-body">No partner here, so this slot earns nothing. {TIER_BY_ID[p.tier].requirements}.</p>
          <div className="cm-dialog-foot"><button type="button" className={btnClass('primary')} style={btn('primary', 'md')} onClick={() => { close(); onFind(p.tier); }}>Browse {tierLabel(p.tier).toLowerCase()} sponsors</button></div>
        </>
      ) : mode === 'renew' && renewQuote ? (
        <NegotiationPanel appState={appState} sponsor={sponsor} tier={c.tier} slotKey={slotKey} mode="renew"
          base={{ annualValue: renewQuote.annualValue, signingBonus: 0, seasons: 2 }} onDone={(m) => { onChanged(m); close(); }} onCancel={() => setMode('view')} />
      ) : mode === 'terminate' ? (
        <>
          <p className="cm-dialog-body">End the deal with {c.name}? You pay a {money(p.terminationFee)} buy-out (a quarter of the {money(p.remainingValue)} still owed), payments stop from the next race and sponsor relationship drops. {c.name} returns to the pool, where a rival team can sign it.</p>
          <div className="cm-dialog-foot">
            <button type="button" className={btnClass('secondary')} style={btn('secondary', 'md')} onClick={() => setMode('view')}>Back</button>
            <button type="button" className={btnClass('danger')} style={btn('danger', 'md')} onClick={terminate}>Terminate for {money(p.terminationFee)}</button>
          </div>
        </>
      ) : (
        <>
          <dl className="cm-details">
            {[
              ['Value per season', money(c.annualValue ?? 0)], ['Per race', money(c.monthlyIncome, 2)],
              ['Term', `Season ${c.startYear ?? year} to ${c.endYear ?? year} · ${p.seasonsLeft ? `${seasonsText(p.seasonsLeft)} after this` : 'final season'}`],
              ['Signing bonus', money(c.signingBonus || 0)], ['Industry', `${c.industry || sponsor?.industry || '—'} · exclusive category`],
              ['Remaining value', money(p.remainingValue)], ['Early termination', money(p.terminationFee)],
              ['Bonuses paid this season', money(p.bonusesPaid)],
            ].map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
          </dl>
          {c.legacyPayout && <p className="cm-muted" style={{ marginTop: 10 }}>Signed under the old rules: pays a season-end performance payout instead of bonus clauses.</p>}
          {(c.bonuses || []).length > 0 && (<><p className="cm-kicker" style={{ marginTop: 14 }}>Performance bonuses</p><ul className="cm-bonuses">{c.bonuses.map((b: any) => <li key={b.id}>{describeBonus(b)} · {money(b.amount, 2)}</li>)}</ul></>)}
          {(c.objectives || []).length > 0 && (
            <>
              <p className="cm-kicker" style={{ marginTop: 14 }}>Obligations</p>
              <ul className="cm-objs">
                {c.objectives.map((o: any, i: number) => {
                  const st = o.complete ? 'Achieved' : o.lastResult === 'Missed' || (appState.season?.round || 1) > o.deadline ? 'Missed' : 'Open';
                  return <li key={i} className={`is-${st.toLowerCase()}`}><strong>{o.label}</strong><span>By round {o.deadline} · {o.difficulty}</span><em>+{money(o.reward)} / −{money(o.penalty)}</em><b>{st}</b></li>;
                })}
              </ul>
            </>
          )}
          <div className="cm-dialog-foot">
            <button type="button" className={btnClass('danger')} style={btn('danger', 'md')} onClick={() => setMode('terminate')}>Terminate</button>
            <span style={{ flex: 1 }} />
            <button type="button" className={btnClass('primary')} style={btn('primary', 'md')} onClick={() => setMode('renew')}><Handshake size={16} strokeWidth={1.5} />Extend contract</button>
          </div>
        </>
      )}
    </Modal>
  );
}

// ─── Studio ─────────────────────────────────────────────────────────────────
function Studio({ appState, preview, onClearPreview, reduced, onOpenMyTeam }: any) {
  const [view, setView] = useState<CamView>('three');
  const [zone, setZone] = useState<string | null>(null);
  const [webgl] = useState(hasWebGL);
  const mobile = useMemo(() => window.matchMedia('(max-width: 768px)').matches, []);
  const team = appState.team;
  const livery = resolveLivery(team.branding);
  const names = carNamesFor(team, preview);
  return (
    <section className="cm-panel cm-studio" aria-labelledby="cm-studio-title">
      <div className="cm-studio-head">
        <h2 id="cm-studio-title" className="cm-panel-title"><span className="cm-code">02</span>Car placements</h2>
        <div className="cm-views" role="group" aria-label="Camera">
          {(Object.keys(VIEWS) as CamView[]).map(v => <button key={v} type="button" className={`cm-view ${view === v ? 'is-on' : ''}`} aria-pressed={view === v} onClick={() => setView(v)}>{VIEWS[v].label}</button>)}
        </div>
      </div>
      <div className="cm-stage">
        {webgl ? (
          <Suspense fallback={<div className="cm-stage-msg">Loading car</div>}>
            <LiveryStudio livery={livery as any} names={names} selectedZone={zone} onSelectZone={setZone} view={view} reduced={reduced} mobile={mobile} accent={markerColor(team.branding)} />
          </Suspense>
        ) : <div className="cm-stage-msg">The 3D car needs WebGL. Placements are listed in the portfolio.</div>}
        <div className="cm-stage-hint"><Rotate3d size={14} strokeWidth={1.5} />Drag to rotate · scroll to zoom · click a zone</div>
        {preview && (
          <div className="cm-preview-banner" role="status">
            <Eye size={14} strokeWidth={1.5} /><span>Previewing <strong>{preview.name}</strong> on the {CAR_ZONE_LABELS[PREVIEW_ZONE[preview.tier]]?.toLowerCase() || 'car'} ({tierLabel(preview.tier).toLowerCase()}). Not signed.</span>
            <button type="button" className="cm-link" onClick={onClearPreview}>Clear</button>
          </div>
        )}
        <ul className="cm-legend">
          {Object.entries(names).map(([z, n]) => (
            <li key={z}><button type="button" onClick={() => setZone(z)}><span className={`cm-dot ${n ? 'is-on' : ''}`} />{CAR_ZONE_LABELS[z] || z}<em>{n ? `${n.text}${n.preview ? ' (preview)' : ''}` : 'Open'}</em></button></li>
          ))}
        </ul>
        {onOpenMyTeam && <button type="button" className={`${btnClass('ghost')} cm-stage-cta`} style={btn('ghost', 'sm')} onClick={onOpenMyTeam}><Palette size={14} strokeWidth={1.5} />Colours and placements in My Team</button>}
      </div>
    </section>
  );
}

// ─── Standing and milestones ────────────────────────────────────────────────
function Standing({ ov, milestones }: any) {
  const r = 46; const c = 2 * Math.PI * r; const st = ov.standing;
  return (
    <section className="cm-panel cm-rep" aria-labelledby="cm-rep-title">
      <div className="cm-panel-head"><h2 id="cm-rep-title" className="cm-panel-title"><span className="cm-code">03</span>Commercial standing</h2></div>
      <div className="cm-rep-top">
        <svg viewBox="0 0 120 120" className="cm-ring" role="img" aria-label={`Commercial standing ${st.score} of 100`}>
          <circle cx="60" cy="60" r={r} className="cm-ring-track" />
          <circle cx="60" cy="60" r={r} stroke="var(--team-marker, #E10600)" className="cm-ring-val" strokeDasharray={c} strokeDashoffset={c * (1 - st.score / 100)} />
          <text x="60" y="58" textAnchor="middle" className="cm-ring-num">{st.score}</text>
          <text x="60" y="74" textAnchor="middle" className="cm-ring-lbl">standing</text>
        </svg>
        <dl className="cm-rep-stats">
          <div><dt>Reputation</dt><dd>{st.reputation}</dd></div>
          <div><dt>Constructors</dt><dd>P{st.position}{st.prevPosition ? ` · last P${st.prevPosition}` : ''}</dd></div>
          <div><dt>Driver popularity</dt><dd>{st.popularity}</dd></div>
          <div><dt>Sponsor relationship</dt><dd>{ov.happiness}%</dd></div>
        </dl>
      </div>
      <p className="cm-muted">Standing decides which brands will talk to you and what they pay. Results, reputation and star drivers raise it.</p>
      <p className="cm-kicker" style={{ marginTop: 14 }}>Portfolio milestones</p>
      <ul className="cm-miles">
        {milestones.map((m: any) => (
          <li key={m.id} className={m.done ? 'is-done' : ''}>
            <span className="cm-mile-top"><strong>{m.label}</strong>{m.done ? <Check size={14} strokeWidth={2} /> : <em>{Math.round(m.progress * 100)}%</em>}</span>
            <span className="cm-mile-bar"><span style={{ transform: `scaleX(${m.progress})` }} /></span>
            <em>{m.detail}</em>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ObjectivesBoard({ objectives }: any) {
  return (
    <section className="cm-panel cm-objectives" aria-labelledby="cm-obj-title">
      <div className="cm-panel-head"><h2 id="cm-obj-title" className="cm-panel-title"><span className="cm-code">04</span>Sponsor obligations</h2><span className="cm-muted">Judged after each race · reward when met, penalty when the deadline passes</span></div>
      {objectives.length ? (
        <div className="cm-missions">
          {objectives.map((o: any, i: number) => (
            <article key={i} className={`cm-mission is-${o.state.toLowerCase()}`}>
              <span className="cm-mission-top"><em>{o.sponsor} · {o.slot}</em><b>{o.state}</b></span>
              <strong>{o.label}</strong>
              <span className="cm-mission-figs">
                <span><em>Reward</em><b className="is-pos">+{money(o.reward)}</b></span>
                <span><em>Penalty</em><b className="is-neg">−{money(o.penalty)}</b></span>
                <span><em>Deadline</em><b>R{o.deadline}</b></span>
                <span><em>Difficulty</em><b>{o.difficulty}</b></span>
              </span>
            </article>
          ))}
        </div>
      ) : <p className="cm-empty">No open obligations. Each new sponsor sets two when the deal starts.</p>}
    </section>
  );
}

// ─── Finance ────────────────────────────────────────────────────────────────
function Analytics({ an, ov }: any) {
  const maxT = Math.max(1, ...an.timeline.map((t: any) => t.sponsor + t.other));
  const maxC = Math.max(1, ...an.byContract.map((p: any) => p.annual));
  const maxY = Math.max(1, ...an.projection.map((p: any) => p.total));
  return (
    <section className="cm-panel cm-analytics" aria-labelledby="cm-an-title">
      <div className="cm-panel-head"><h2 id="cm-an-title" className="cm-panel-title"><span className="cm-code">06</span>Sponsor finance</h2></div>
      <div className="cm-an-grid">
        <div className="cm-an-figs">
          <div><span>Contracted this season</span><strong><AnimatedNumber value={ov.annual} formatter={(v) => money(v)} /></strong><em>{money(ov.perRace, 2)} a race</em></div>
          <div><span>Received so far</span><strong><AnimatedNumber value={an.seasonSponsor} formatter={(v) => money(v)} /></strong><em>payments and race bonuses</em></div>
          <div><span>Signing bonuses</span><strong>{money(an.bonuses)}</strong><em>{an.signedCount} brands, paid once each</em></div>
          <div><span>Bonus clauses paid</span><strong>{money(ov.bonusesPaid)}</strong><em>this season</em></div>
        </div>
        <div className="cm-an-chart">
          <p className="cm-kicker">Income by race</p>
          {an.timeline.length ? (
            <div className="cm-bars" role="img" aria-label={`Sponsor income by race: ${an.timeline.map((t: any) => `round ${t.round} ${t.sponsor}`).join(', ')}`}>
              {an.timeline.map((t: any) => (
                <span key={t.round} className="cm-bar" title={`Round ${t.round} · sponsors ${money(t.sponsor)} · other ${money(t.other)}`}>
                  <span className="cm-bar-other" style={{ height: `${(t.other / maxT) * 100}%` }} />
                  <span className="cm-bar-sp" style={{ height: `${(t.sponsor / maxT) * 100}%` }} />
                  <em>R{t.round}</em>
                </span>
              ))}
            </div>
          ) : <p className="cm-empty">Race income appears here after the first race of the season.</p>}
          <p className="cm-legend-row"><span className="k-sp" />Sponsors<span className="k-ot" />Prize money and merchandise</p>
          <p className="cm-kicker" style={{ marginTop: 14 }}><BarChart3 size={13} strokeWidth={1.5} /> Contracted revenue ahead</p>
          <ul className="cm-hbars">
            {an.projection.map((y: any) => <li key={y.year}><span>Season {y.year}<em>{y.lines.length} contract{y.lines.length === 1 ? '' : 's'}</em></span><span className="cm-hbar"><span style={{ transform: `scaleX(${y.total / maxY})` }} /></span><b>{money(y.total)}</b></li>)}
          </ul>
        </div>
        <div>
          <p className="cm-kicker">Revenue by sponsor</p>
          {an.byContract.length ? (
            <ul className="cm-hbars">
              {an.byContract.map((p: any) => (
                <li key={p.key}><span>{p.name}<em>{p.label} · to {p.endYear}</em></span><span className="cm-hbar"><span style={{ transform: `scaleX(${p.annual / maxC})` }} /></span><b>{money(p.annual)}</b></li>
              ))}
            </ul>
          ) : <p className="cm-empty">No sponsors signed.</p>}
          <p className="cm-kicker" style={{ marginTop: 14 }}><CalendarClock size={13} strokeWidth={1.5} /> Expiring this season</p>
          {an.expiring.length ? (
            <ul className="cm-expiring">{an.expiring.map((p: any) => <li key={p.key}><AlertTriangle size={14} strokeWidth={1.5} />{p.contract.name} · {p.label}<b>{money(p.contract.annualValue)}</b></li>)}</ul>
          ) : <p className="cm-empty">No contract ends this season.</p>}
        </div>
      </div>
    </section>
  );
}

// ─── Page ───────────────────────────────────────────────────────────────────
export function CommercialHQ({ appState, initialMessage, onPersist, onOpenMyTeam }: { appState: any; initialMessage: string; onPersist: () => Promise<void>; onOpenMyTeam?: () => void }) {
  const reduced = usePrefersReducedMotion();
  const [version, bump] = useState(0);
  const [msg, setMsg] = useState(initialMessage);
  const [kpi, setKpi] = useState<string | null>(null);
  const [slot, setSlot] = useState<string | null>(null);
  const [tierFilter, setTierFilter] = useState('');
  const [preview, setPreview] = useState<any>(null);

  const port = getPortfolio(appState);
  const ov = getCommercialOverview(appState);
  const an = getRevenueAnalytics(appState);
  const objectives = getSponsorObjectives(appState);
  const milestones = getMilestones(appState);

  const changed = async (m: string) => { setMsg(m); setPreview(null); bump(x => x + 1); await onPersist(); };
  const findFor = (tier: string) => { setTierFilter(tier); requestAnimationFrame(() => document.getElementById('cm-market-title')?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' })); };
  const onPreview = (o: any) => {
    setPreview(o);
    if (o) requestAnimationFrame(() => document.getElementById('cm-studio-title')?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' }));
  };
  const partners = port.filter((p: any) => p.contract).map((p: any) => p.contract.name);

  return (
    <div className="cm-root">
      <div className="cm-head">
        <div>{pageTitle('Sponsors')}{pageSubtitle(`Season ${appState.season?.year || 1} commercial partners, what they pay and who else is signing`)}</div>
        {partners.length > 0 && (
          <div className="cm-marquee" aria-label={`Partners: ${partners.join(', ')}`}>
            <div className={`cm-marquee-track ${reduced ? 'is-still' : ''}`}>{[...partners, ...partners].map((n, i) => <span key={i}>{n}</span>)}</div>
          </div>
        )}
      </div>
      {msg && <div className="cm-flash" role="status">{msg}</div>}

      <Kpis ov={ov} an={an} open={kpi} setOpen={setKpi} />

      <div className="cm-main">
        <Portfolio port={port} selected={slot} onSelect={setSlot} />
        <Studio appState={appState} preview={preview} onClearPreview={() => setPreview(null)} reduced={reduced} onOpenMyTeam={onOpenMyTeam} key={version} />
        <Standing ov={ov} milestones={milestones} />
      </div>

      <ObjectivesBoard objectives={objectives} />
      <Marketplace appState={appState} tierFilter={tierFilter} setTierFilter={setTierFilter} previewId={preview?.id} onPreview={onPreview} onChanged={changed} reduced={reduced} version={version} />
      <Analytics an={an} ov={ov} />

      <ContractDialog appState={appState} slotKey={slot} onClose={() => setSlot(null)} onChanged={changed} onFind={findFor} />
    </div>
  );
}
