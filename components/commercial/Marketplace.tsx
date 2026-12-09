import React, { useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Search, Eye, GitCompare, Handshake, Check, X, PenLine, ArrowUpDown, Lock, Ban } from 'lucide-react';
import { btn, btnClass } from '../HubLayout.tsx';
import { TIERS, TIER_BY_ID, SPONSOR_SLOTS, INDUSTRIES } from '../../data/sponsors.js';
import { getSponsorMarket, quoteOffer, declineSponsor, sponsorInterest, terminationFee } from '../../game/sponsorship/registry.js';
import { describeBonus } from '../../game/sponsorship/bonuses.js';
import { negotiationOdds, runNegotiation, acceptTerms, tierLabel } from '../../utils/commercialModel.js';
import { Modal, DialogHead, OddsMeter, money, EASE } from './commercialUi.tsx';
import { SponsorMark } from '../myteam/identityParts.tsx';

const SORTS = [
  { id: 'value', label: 'Highest value', fn: (a: any, b: any) => (b.best?.quote.annualValue ?? -1) - (a.best?.quote.annualValue ?? -1) },
  { id: 'prestige', label: 'Highest prestige', fn: (a: any, b: any) => b.sponsor.prestige - a.sponsor.prestige },
  { id: 'name', label: 'Name', fn: (a: any, b: any) => a.sponsor.name.localeCompare(b.sponsor.name) },
];
const STATUS = [
  { id: 'available', label: 'Available' }, { id: 'all', label: 'Whole registry' }, { id: 'reserved', label: 'Signed by rivals' }, { id: 'locked', label: 'Not interested' },
];
const fmtBonus = (b: any) => `${describeBonus(b)} · ${money(b.amount, b.id === 'win' || b.id === 'podium' ? 2 : 1)}`;

// ─── Negotiation ────────────────────────────────────────────────────────────
export function NegotiationPanel({ appState, sponsor, tier, slotKey, mode, base, onDone, onCancel }: {
  appState: any; sponsor: any; tier: string; slotKey: string | null; mode: 'new' | 'renew'; base: { annualValue: number; signingBonus: number; seasons: number };
  onDone: (msg: string) => void; onCancel: () => void;
}) {
  const [terms, setTerms] = useState({ ...base });
  const [result, setResult] = useState<any>(null);
  const quote = quoteOffer(appState, appState.team, sponsor, tier, terms.seasons);
  const odds = negotiationOdds(appState, sponsor, quote, terms, mode);
  const set = (k: 'annualValue' | 'signingBonus' | 'seasons', v: number) => {
    setResult(null);
    setTerms(t => {
      if (k !== 'seasons') return { ...t, [k]: Math.round(v * 10) / 10 };
      const q = quoteOffer(appState, appState.team, sponsor, tier, v);
      return { seasons: v, annualValue: q.annualValue, signingBonus: mode === 'new' ? q.signingBonus : 0 };
    });
  };
  const propose = () => {
    const r = runNegotiation(appState, { sponsorId: sponsor.id, tier, slotKey, terms, mode });
    setResult(r);
    if (r.outcome === 'accepted') onDone(r.message);
  };
  const acceptCounter = () => {
    const r = acceptTerms(appState, { sponsor, tier, slotKey, terms: result.counter, mode });
    if (r.outcome === 'accepted') onDone(`${r.message} (their counter-offer)`); else setResult(r);
  };
  const slider = (k: 'annualValue' | 'signingBonus', label: string) => (
    <div className="cm-neg-field">
      <div className="cm-neg-head"><label htmlFor={`cm-n-${k}`}>{label}</label><strong>{money(terms[k])}</strong></div>
      <input id={`cm-n-${k}`} type="range" min={Math.round(quote[k] * 0.6 * 10) / 10} max={Math.round(quote[k] * 1.5 * 10) / 10} step={0.1} value={terms[k]}
        onChange={e => set(k, Number(e.target.value))} disabled={odds.suspended} />
      <div className="cm-neg-ticks"><span>{money(quote[k] * 0.6)}</span><span>Quote {money(quote[k])}</span><span>{money(quote[k] * 1.5)}</span></div>
    </div>
  );
  return (
    <div className="cm-neg">
      <p className="cm-pill-note"><PenLine size={14} strokeWidth={1.5} />Agreed terms are written to the contract finance pays from.</p>
      <div className="cm-neg-grid">
        <div>
          <div className="cm-neg-field">
            <div className="cm-neg-head"><label htmlFor="cm-n-len">Contract length</label><strong>{terms.seasons} season{terms.seasons > 1 ? 's' : ''}</strong></div>
            <input id="cm-n-len" type="range" min={1} max={4} step={1} value={terms.seasons} onChange={e => set('seasons', Number(e.target.value))} disabled={odds.suspended} />
            <div className="cm-neg-ticks"><span>1</span><span>They prefer {quote.preferredSeasons}</span><span>4</span></div>
          </div>
          {slider('annualValue', 'Value per season')}
          {mode === 'new' && slider('signingBonus', 'Signing bonus')}
          <p className="cm-muted">{money(terms.annualValue / (appState.season?.totalRounds || 24), 2)} paid each race. Performance clauses scale with the value you agree.</p>
        </div>
        <div>
          <OddsMeter odds={odds.odds} />
          <ul className="cm-factors">{odds.factors.map((f: any, i: number) => <li key={i} className={`is-${f.effect}`}>{f.text}{f.value ? <em>{f.value > 0 ? '+' : ''}{f.value}</em> : null}</li>)}</ul>
          <p className="cm-muted">A near miss brings a counter-offer; two rejections suspend talks for the rest of the round.</p>
        </div>
      </div>
      <AnimatePresence>
        {result && result.outcome !== 'accepted' && (
          <motion.div className={`cm-outcome is-${result.outcome}`} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.25, ease: EASE }} role="status">
            <strong>{result.outcome === 'counter' ? 'Counter-offer' : result.outcome === 'rejected' ? 'Offer rejected' : result.outcome === 'error' ? 'Could not sign' : 'Negotiations suspended'}</strong>
            <span>{result.message}</span>
            {result.outcome === 'counter' && (
              <div className="cm-outcome-terms">
                <span>Per season <b>{money(result.counter.annualValue)}</b></span>
                {mode === 'new' && <span>Bonus <b>{money(result.counter.signingBonus)}</b></span>}
                <span>Length <b>{result.counter.seasons} seasons</b></span>
                <div className="cm-outcome-actions">
                  <button type="button" className={btnClass('primary')} style={btn('primary', 'sm')} onClick={acceptCounter}><Check size={14} strokeWidth={1.5} />Accept counter</button>
                  <button type="button" className={btnClass('secondary')} style={btn('secondary', 'sm')} onClick={() => { setTerms(result.counter); setResult(null); }}>Keep negotiating</button>
                </div>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
      <div className="cm-dialog-foot">
        <button type="button" className={btnClass('secondary')} style={btn('secondary', 'md')} onClick={onCancel}>Back</button>
        <button type="button" className={btnClass('primary')} style={btn('primary', 'md')} onClick={propose} disabled={odds.suspended || result?.outcome === 'counter'}><Handshake size={16} strokeWidth={1.5} />Propose terms</button>
      </div>
    </div>
  );
}

// ─── Offer dialog ───────────────────────────────────────────────────────────
function OfferDialog({ appState, entry, onClose, onPreview, previewing, onChanged }: any) {
  const [mode, setMode] = useState<'profile' | 'negotiate'>('profile');
  const openTiers = entry ? entry.tiers.filter((t: any) => t.interest.ok) : [];
  const [tier, setTier] = useState<string>(openTiers[0]?.tier || entry?.tiers[0]?.tier);
  const [seasons, setSeasons] = useState<number>(openTiers[0]?.quote.preferredSeasons || 2);
  const [replace, setReplace] = useState<string>('');
  React.useEffect(() => { const t = entry?.tiers.find((x: any) => x.interest.ok) || entry?.tiers[0]; setTier(t?.tier); setSeasons(t?.quote.preferredSeasons || 2); setMode('profile'); setReplace(''); }, [entry?.sponsor?.id]);
  if (!entry) return null;
  const sp = entry.sponsor;
  const team = appState.team;
  const slots = SPONSOR_SLOTS.filter(s => s.tier === tier);
  const free = slots.find(s => !team.sponsorSlots?.[s.key]);
  const slotKey = free?.key || replace || null;
  const interest = tier ? sponsorInterest(appState, team, sp, tier, { ignoreSlot: slotKey }) : { ok: false, reason: '' };
  const q = tier ? quoteOffer(appState, team, sp, tier, seasons) : null;
  const paidBefore = !!appState.signedSponsors?.[sp.id];
  const replacing = !free && replace ? team.sponsorSlots[replace] : null;
  const canSign = interest.ok && !!slotKey && entry.status !== 'reserved';
  const close = () => { setMode('profile'); onClose(); };
  const sign = () => {
    const r = acceptTerms(appState, { sponsor: sp, tier, slotKey, terms: { annualValue: q!.annualValue, signingBonus: q!.signingBonus, seasons } });
    onChanged(r.message);
    if (r.outcome === 'accepted') close();
  };
  const decline = () => { declineSponsor(appState, sp.id); onChanged(`You turned down ${sp.name} for this season.`); close(); };
  return (
    <Modal open={!!entry} onClose={close} labelId="cm-offer-title" wide>
      <DialogHead id="cm-offer-title" kicker={`${sp.industry} · ${sp.region} · prestige ${sp.prestige}${sp.fictional ? '' : ' · real company, wordmark only'}`} title={sp.name} onClose={close}><SponsorMark sponsor={sp} size={44} /></DialogHead>
      {entry.status === 'reserved' ? (
        <p className="cm-dialog-body"><Lock size={14} strokeWidth={1.5} /> {sp.name} is contracted to <strong>{entry.heldBy}</strong> until the end of season {entry.heldUntil}. A sponsor can back only one team in the championship; it returns to the pool when that deal ends.</p>
      ) : mode === 'negotiate' && q ? (
        <NegotiationPanel appState={appState} sponsor={sp} tier={tier} slotKey={slotKey} mode="new" base={{ annualValue: q.annualValue, signingBonus: q.signingBonus, seasons }}
          onDone={(m) => { onChanged(m); close(); }} onCancel={() => setMode('profile')} />
      ) : (
        <>
          <div className="cm-chips" role="radiogroup" aria-label="Sponsorship tier" style={{ marginBottom: 12 }}>
            {entry.tiers.map((t: any) => (
              <button key={t.tier} type="button" role="radio" aria-checked={tier === t.tier} className={`cm-chip ${tier === t.tier ? 'is-on' : ''} ${t.interest.ok ? '' : 'is-off'}`} onClick={() => { setTier(t.tier); setSeasons(t.quote.preferredSeasons); setReplace(''); }}>
                {TIER_BY_ID[t.tier].short}{!t.interest.ok && <Lock size={11} strokeWidth={1.5} />}
              </button>
            ))}
          </div>
          {q && (
            <>
              <dl className="cm-details">
                {[
                  ['Tier', `${tierLabel(tier)} · ${TIER_BY_ID[tier].visibility}`],
                  ['Value per season', money(q.annualValue)], ['Per race', money(q.perRace, 2)],
                  ['Signing bonus', paidBefore ? `${money(q.signingBonus)} (already received from this brand once)` : money(q.signingBonus)],
                  ['Length', `${seasons} season${seasons > 1 ? 's' : ''} (they prefer ${q.preferredSeasons})`],
                  ['Total value', money(q.totalValue)],
                  ['Exclusivity', `One ${sp.industry.toLowerCase()} partner of this kind per team`],
                  ['Requirement', `Commercial standing ${q.requiredStanding}+ · ${TIER_BY_ID[tier].requirements}`],
                ].map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
              </dl>
              <div className="cm-neg-field" style={{ marginTop: 12 }}>
                <div className="cm-neg-head"><label htmlFor="cm-len">Contract length</label><strong>{seasons} season{seasons > 1 ? 's' : ''}</strong></div>
                <input id="cm-len" type="range" min={1} max={4} step={1} value={seasons} onChange={e => setSeasons(Number(e.target.value))} />
              </div>
              <p className="cm-kicker" style={{ marginTop: 12 }}>Performance bonuses</p>
              <ul className="cm-bonuses">{q.bonuses.map((b: any) => <li key={b.id}>{fmtBonus(b)}</li>)}</ul>
              {!free && (
                <label className="cm-replace">Every {tierLabel(tier).toLowerCase()} slot is taken. Replace:
                  <select value={replace} onChange={e => setReplace(e.target.value)}>
                    <option value="">Choose a contract to end</option>
                    {slots.map(s => team.sponsorSlots[s.key] && <option key={s.key} value={s.key}>{team.sponsorSlots[s.key].name} (buy-out {money(terminationFee(appState, team.sponsorSlots[s.key]))})</option>)}
                  </select>
                </label>
              )}
              {replacing && <p className="cm-muted">Ending {replacing.name} early costs a {money(terminationFee(appState, replacing))} buy-out.</p>}
              {!interest.ok && <p className="cm-warn-note"><Lock size={14} strokeWidth={1.5} />{interest.reason}</p>}
            </>
          )}
          <div className="cm-dialog-foot">
            <button type="button" className={btnClass('ghost')} style={btn('ghost', 'md')} onClick={() => onPreview(previewing ? null : { id: sp.id, name: sp.name, tier })}><Eye size={16} strokeWidth={1.5} />{previewing ? 'Clear preview' : 'Preview on car'}</button>
            <button type="button" className={btnClass('ghost')} style={btn('ghost', 'md')} onClick={decline}><Ban size={16} strokeWidth={1.5} />Turn down</button>
            <span style={{ flex: 1 }} />
            <button type="button" className={btnClass('secondary')} style={btn('secondary', 'md')} disabled={!canSign} onClick={() => setMode('negotiate')}><Handshake size={16} strokeWidth={1.5} />Negotiate</button>
            <button type="button" className={btnClass('primary')} style={btn('primary', 'md')} disabled={!canSign} onClick={sign}><Check size={16} strokeWidth={1.5} />Accept quote</button>
          </div>
        </>
      )}
    </Modal>
  );
}

// ─── Marketplace ────────────────────────────────────────────────────────────
export function Marketplace({ appState, tierFilter, setTierFilter, previewId, onPreview, onChanged, reduced, version }: any) {
  const market = useMemo(() => getSponsorMarket(appState), [appState, version]);
  const industries = useMemo(() => Object.keys(INDUSTRIES).filter(i => market.some((m: any) => m.sponsor.industry === i)).sort(), [market]);
  const [q, setQ] = useState('');
  const [industry, setIndustry] = useState('');
  const [status, setStatus] = useState('available');
  const [kind, setKind] = useState('');
  const [sort, setSort] = useState('value');
  const [compare, setCompare] = useState<string[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const open = openId ? market.find((m: any) => m.sponsor.id === openId) : null;

  const list = market
    .filter((m: any) => m.status !== 'signed')
    // A search looks across the whole registry, so a brand held by a rival still turns up with its holder.
    .filter((m: any) => status === 'all' || m.status === status || (q.trim() && status === 'available'))
    .filter((m: any) => !industry || m.sponsor.industry === industry)
    .filter((m: any) => !kind || (kind === 'fictional' ? m.sponsor.fictional : !m.sponsor.fictional))
    .filter((m: any) => !tierFilter || m.tiers.some((t: any) => t.tier === tierFilter && (status !== 'available' || t.interest.ok)))
    .filter((m: any) => !q || `${m.sponsor.name} ${m.sponsor.industry} ${m.sponsor.region}`.toLowerCase().includes(q.toLowerCase()))
    .sort(SORTS.find(s => s.id === sort)!.fn);
  const hidden = status === 'available' && !q.trim() ? market.filter((m: any) => m.status === 'reserved' && (!industry || m.sponsor.industry === industry) && (!kind || (kind === 'fictional' ? m.sponsor.fictional : !m.sponsor.fictional))).length : 0;
  const counts = { available: market.filter((m: any) => m.status === 'available').length, reserved: market.filter((m: any) => m.status === 'reserved').length };
  const compared = compare.map(id => market.find((m: any) => m.sponsor.id === id)).filter(Boolean);
  const toggleCompare = (id: string) => setCompare(c => c.includes(id) ? c.filter(x => x !== id) : c.length >= 3 ? [...c.slice(1), id] : [...c, id]);
  const maxV = Math.max(1, ...market.map((m: any) => m.best?.quote.annualValue || 0));

  return (
    <section className="cm-panel cm-market" aria-labelledby="cm-market-title">
      <div className="cm-panel-head">
        <h2 id="cm-market-title" className="cm-panel-title"><span className="cm-code">05</span>Sponsor marketplace</h2>
        <span className="cm-muted">{market.length} brands in the registry · {counts.available} open to you · {counts.reserved} signed by rival teams</span>
      </div>
      <div className="cm-filters">
        <div className="cm-search"><Search size={16} strokeWidth={1.5} /><input type="search" placeholder="Search brands" value={q} onChange={e => setQ(e.target.value)} aria-label="Search sponsors" /></div>
        <div className="cm-chips" role="group" aria-label="Tier">
          <button type="button" className={`cm-chip ${!tierFilter ? 'is-on' : ''}`} aria-pressed={!tierFilter} onClick={() => setTierFilter('')}>All tiers</button>
          {TIERS.map(t => <button key={t.id} type="button" className={`cm-chip ${tierFilter === t.id ? 'is-on' : ''}`} aria-pressed={tierFilter === t.id} onClick={() => setTierFilter(t.id)}>{t.short}</button>)}
        </div>
        <select value={industry} onChange={e => setIndustry(e.target.value)} aria-label="Industry"><option value="">All industries</option>{industries.map(i => <option key={i}>{i}</option>)}</select>
        <select value={status} onChange={e => setStatus(e.target.value)} aria-label="Availability">{STATUS.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}</select>
        <select value={kind} onChange={e => setKind(e.target.value)} aria-label="Brand type"><option value="">Real and fictional</option><option value="real">Real companies</option><option value="fictional">Fictional brands</option></select>
        <label className="cm-sort"><ArrowUpDown size={14} strokeWidth={1.5} /><select value={sort} onChange={e => setSort(e.target.value)} aria-label="Sort">{SORTS.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}</select></label>
      </div>

      <AnimatePresence>
        {compared.length > 0 && (
          <motion.div className="cm-compare" initial={reduced ? false : { opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} transition={{ duration: 0.3, ease: EASE }}>
            <div className="cm-compare-head"><strong><GitCompare size={14} strokeWidth={1.5} />Comparing {compared.length}</strong><button type="button" className="cm-link" onClick={() => setCompare([])}>Clear</button></div>
            <table className="cm-table">
              <thead><tr><th />{compared.map((m: any) => <th key={m.sponsor.id}>{m.sponsor.name}<button type="button" className="cm-x" onClick={() => toggleCompare(m.sponsor.id)} aria-label={`Remove ${m.sponsor.name}`}><X size={12} /></button></th>)}</tr></thead>
              <tbody>
                {([
                  ['Best tier', (m: any) => m.best ? tierLabel(m.best.tier) : '—', null],
                  ['Per season', (m: any) => m.best ? money(m.best.quote.annualValue) : '—', (m: any) => m.best?.quote.annualValue || 0],
                  ['Signing bonus', (m: any) => m.best ? money(m.best.quote.signingBonus) : '—', (m: any) => m.best?.quote.signingBonus || 0],
                  ['Preferred length', (m: any) => m.best ? `${m.best.quote.preferredSeasons} seasons` : '—', null],
                  ['Total value', (m: any) => m.best ? money(m.best.quote.totalValue) : '—', (m: any) => m.best?.quote.totalValue || 0],
                  ['Prestige', (m: any) => m.sponsor.prestige, (m: any) => m.sponsor.prestige],
                ] as [string, (m: any) => any, ((m: any) => number) | null][]).map(([label, fmt, score]) => {
                  const best = score ? Math.max(...compared.map(score)) : null;
                  return <tr key={label}><th>{label}</th>{compared.map((m: any) => <td key={m.sponsor.id} className={score && score(m) === best && compared.length > 1 ? 'is-best' : ''}>{fmt(m)}</td>)}</tr>;
                })}
              </tbody>
            </table>
          </motion.div>
        )}
      </AnimatePresence>

      <motion.div className="cm-cards" layout={!reduced}>
        <AnimatePresence initial={false}>
          {list.slice(0, 60).map((m: any) => {
            const sp = m.sponsor; const best = m.best;
            return (
              <motion.article key={sp.id} layout={!reduced} className={`cm-card ${previewId === sp.id ? 'is-preview' : ''} ${m.status !== 'available' ? 'is-dim' : ''}`}
                initial={reduced ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, scale: 0.98 }} transition={{ duration: 0.25, ease: EASE }}>
                <button type="button" className="cm-card-main" onClick={() => setOpenId(sp.id)} aria-label={`Open ${sp.name}`}>
                  <span className="cm-card-top">
                    <SponsorMark sponsor={sp} size={40} />
                    <span className="cm-card-id"><strong>{sp.name}</strong><em>{sp.industry} · {sp.region}</em></span>
                    <span className="cm-card-slot">{best ? TIER_BY_ID[best.tier].short : m.status === 'reserved' ? 'Signed' : 'Locked'}</span>
                  </span>
                  {best ? (
                    <>
                      <span className="cm-card-figs">
                        <span><em>Per season</em><b>{money(best.quote.annualValue)}</b></span>
                        <span><em>Bonus</em><b>{money(best.quote.signingBonus)}</b></span>
                        <span><em>Length</em><b>{best.quote.preferredSeasons}s</b></span>
                        <span><em>Prestige</em><b>{sp.prestige}</b></span>
                      </span>
                      <span className="cm-value"><span style={{ transform: `scaleX(${best.quote.annualValue / maxV})` }} /></span>
                      <span className="cm-card-foot"><em>Also funds: {m.tiers.filter((t: any) => t.interest.ok && t.tier !== best.tier).map((t: any) => TIER_BY_ID[t.tier].short).join(', ') || 'no other tier'}</em></span>
                    </>
                  ) : (
                    <span className="cm-card-foot is-lock"><Lock size={12} strokeWidth={1.5} />{m.status === 'reserved' ? `With ${m.heldBy} until season ${m.heldUntil}` : m.reason}</span>
                  )}
                </button>
                <div className="cm-card-actions">
                  {appState.signedSponsors?.[sp.id] ? <span className="cm-tag">Bonus paid before</span> : <span />}
                  <label className="cm-check"><input type="checkbox" checked={compare.includes(sp.id)} onChange={() => toggleCompare(sp.id)} />Compare</label>
                  {best && <button type="button" className={`cm-icon ${previewId === sp.id ? 'is-on' : ''}`} onClick={() => onPreview(previewId === sp.id ? null : { id: sp.id, name: sp.name, tier: best.tier })} aria-pressed={previewId === sp.id} aria-label={`Preview ${sp.name} on the car`} title="Preview on car"><Eye size={14} strokeWidth={1.5} /></button>}
                </div>
              </motion.article>
            );
          })}
        </AnimatePresence>
        {!list.length && <p className="cm-empty">No brands match these filters.</p>}
      </motion.div>
      {hidden > 0 && <p className="cm-muted">{hidden} more {hidden === 1 ? 'brand is' : 'brands are'} signed by rival teams. <button type="button" className="cm-link" onClick={() => setStatus('all')}>Show the whole registry</button></p>}
      {list.length > 60 && <p className="cm-muted">Showing 60 of {list.length}. Narrow the filters to see the rest.</p>}

      <OfferDialog appState={appState} entry={open} onClose={() => setOpenId(null)} previewing={!!open && previewId === open.sponsor.id}
        onPreview={(o: any) => onPreview(o)} onChanged={(msg: string) => onChanged(msg)} />
    </section>
  );
}
