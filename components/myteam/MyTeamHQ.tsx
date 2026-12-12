import React, { Suspense, lazy, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Check, RotateCcw, Rotate3d, Palette, Car, Shirt, LayoutGrid, Landmark, Flag, X, ArrowRight, GraduationCap } from 'lucide-react';
import { btn, btnClass } from '../HubLayout.tsx';
import { usePrefersReducedMotion } from '../driverToolsMotion.ts';
import { getDriverNumber } from '../../data/drivers.js';
import { TIERS, TIER_BY_ID, SPONSOR_SLOTS, PLACEMENT_ZONES } from '../../data/sponsors.js';
import {
  COLOR_PRESETS, COLOR_ROLES, ROLE_LABELS, LIVERY_ZONES, LIVERY_PATTERNS, LOGO_SHAPES, NATIONALITIES,
  ensureBranding, applyPreset, applyPattern, resolveLivery, normalizeHex, HEX_RE, roleColor, displayName,
  applyTeamBranding, resolvePlacements, setPlacement, resetPlacements, zoneCapacity, markerColor, inkOn,
  LOGO_COLOR_MODES, logoColorMode, resolveLogoColor, setLogoColor,
} from '../../utils/teamBranding.js';
import { sponsorLogo } from '../../utils/sponsorLogo.js';
import { teamStanding, constructorsOrder, projectRevenue, activeContracts } from '../../game/sponsorship/registry.js';
import { describeBonus, bonusesPaidThisSeason } from '../../game/sponsorship/bonuses.js';
import { ensureFinanceState } from '../../utils/financeSystem.js';
import { TeamCrest, PaletteBar, SponsorMark, carNamesFor, kitNamesFor, envNamesFor, LogoInkProvider } from './identityParts.tsx';
import { RaceSuit, Polo, TeeBack, Jacket, PrincipalAttire, Helmet, Cap, GarageWall, Transporter } from './KitFigures.tsx';
import { VIEWS, type CamView } from '../commercial/studioViews.ts';
import { RookieTracker, rookieOutstanding } from './RookieTracker.tsx';
import './myteam.css';

const LiveryStudio = lazy(() => import('../commercial/LiveryStudio.tsx'));
const hasWebGL = () => { try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); } catch { return false; } };
const EASE = [0.22, 1, 0.36, 1] as const;
const money = (v: number, dp = 1) => `$${(v ?? 0).toFixed(dp)}M`;
const clone = (o: any) => JSON.parse(JSON.stringify(o));

type Tab = 'overview' | 'identity' | 'livery' | 'kit' | 'placements' | 'commercial' | 'rookies';
const TABS: { id: Tab; label: string; icon: any }[] = [
  { id: 'overview', label: 'Overview', icon: Flag },
  { id: 'identity', label: 'Identity', icon: Palette },
  { id: 'livery', label: 'Car & Livery', icon: Car },
  { id: 'kit', label: 'Team Kit', icon: Shirt },
  { id: 'placements', label: 'Sponsor Placements', icon: LayoutGrid },
  { id: 'commercial', label: 'Commercial', icon: Landmark },
  { id: 'rookies', label: 'Rookie FP1', icon: GraduationCap },
];

/** Branding as edited (draft) applied to a shallow team copy, so previews never touch the save. */
const withDraft = (team: any, draft: any) => ({ ...team, branding: draft });

function CarStage({ team, draft, preview = null, selectedZone = null, onSelectZone = () => {}, describe, height = 460, showViews = true }: any) {
  const reduced = usePrefersReducedMotion();
  const [view, setView] = useState<CamView>('three');
  const [webgl] = useState(hasWebGL);
  const mobile = useMemo(() => window.matchMedia('(max-width: 768px)').matches, []);
  const livery = useMemo(() => resolveLivery(draft), [draft]);
  const names = carNamesFor(withDraft(team, draft), preview);
  return (
    <div className="mt-stage" style={{ height }}>
      {webgl ? (
        <Suspense fallback={<div className="mt-stage-msg">Loading car</div>}>
          <LiveryStudio livery={livery as any} names={names} selectedZone={selectedZone} onSelectZone={onSelectZone} view={view}
            reduced={reduced} mobile={mobile} accent={markerColor(draft)} describe={describe} />
        </Suspense>
      ) : <div className="mt-stage-msg">The 3D car needs WebGL.</div>}
      {showViews && (
        <div className="mt-views" role="group" aria-label="Camera">
          {(['three', 'side', 'front', 'rear', 'top'] as CamView[]).map(v => (
            <button key={v} type="button" className={view === v ? 'is-on' : ''} aria-pressed={view === v} onClick={() => setView(v)}>{VIEWS[v].label}</button>
          ))}
        </div>
      )}
      <div className="mt-stage-hint"><Rotate3d size={14} strokeWidth={1.5} />Drag to rotate · scroll to zoom</div>
    </div>
  );
}

// ─── Overview ───────────────────────────────────────────────────────────────
function Overview({ appState, team, draft }: any) {
  const st = teamStanding(appState, team);
  const order = constructorsOrder(appState);
  const pts = (() => { const v = appState.standings?.teams?.[team.name]; return typeof v === 'number' ? v : Number(v?.points) || 0; })();
  const fin = ensureFinanceState(appState);
  const nat = NATIONALITIES.find(([c]) => c === draft.nationality)?.[1] || '—';
  const partners = SPONSOR_SLOTS.map(s => team.sponsorSlots?.[s.key]).filter(Boolean);
  const lineup = [...(team.drivers || []), ...(team.reserveDriver ? [team.reserveDriver] : [])];
  return (
    <div className="mt-overview">
      <section className="mt-hero" style={{ ['--tp' as any]: draft.primary, ['--ts' as any]: draft.secondary }}>
        <div className="mt-hero-id">
          <TeamCrest branding={draft} size={124} />
          <div>
            <p className="mt-kicker">Constructor · Season {appState.season?.year || 1}</p>
            <h2 className="mt-team-name">{displayName(withDraft(team, draft))}</h2>
            <p className="mt-sub">{nat} · Team principal {draft.principal || 'not named'} · {team.powerUnit || 'Customer'} power</p>
            <PaletteBar b={draft} height={8} />
          </div>
        </div>
        <dl className="mt-hero-stats">
          <div><dt>Championship</dt><dd>P{Math.max(1, order.indexOf(team.name) + 1)}<em>of {order.length}</em></dd></div>
          <div><dt>Constructors' points</dt><dd>{pts}</dd></div>
          <div><dt>Reputation</dt><dd>{fin.reputation}</dd></div>
          <div><dt>Commercial standing</dt><dd>{st.score}</dd></div>
        </dl>
        <CarStage team={team} draft={draft} height={420} />
      </section>

      <section className="mt-panel">
        <h3 className="mt-h3">Driver lineup</h3>
        <div className="mt-lineup">
          {lineup.map((d: any, i: number) => (
            <div key={d.name} className="mt-driver">
              <Helmet b={draft} mono={draft.logo.monogram} driver={{ name: d.name, number: getDriverNumber(d) }} id={`ov-h-${i}`} />
              <div><strong>{d.name}</strong><em>#{getDriverNumber(d)} · {i < (team.drivers || []).length ? 'Race seat' : 'Reserve'}</em></div>
            </div>
          ))}
          {!lineup.length && <p className="mt-muted">No drivers signed.</p>}
        </div>
      </section>

      <section className="mt-panel">
        <h3 className="mt-h3">Partners</h3>
        {partners.length ? (
          <ul className="mt-partners">
            {partners.map((c: any) => (
              <li key={c.contractId}><SponsorMark sponsor={c} size={36} /><span><strong>{c.name}</strong><em>{TIER_BY_ID[c.tier]?.label} · to season {c.endYear}</em></span></li>
            ))}
          </ul>
        ) : <p className="mt-muted">No partners yet. Sign sponsors in the Sponsors marketplace.</p>}
      </section>
    </div>
  );
}

// ─── Identity ───────────────────────────────────────────────────────────────
function ColorField({ role, value, onChange }: { role: string; value: string; onChange: (v: string) => void }) {
  const [text, setText] = useState(value);
  React.useEffect(() => setText(value), [value]);
  const valid = HEX_RE.test(text.startsWith('#') ? text : `#${text}`);
  return (
    <div className="mt-color">
      <label htmlFor={`mt-c-${role}`}>{ROLE_LABELS[role]}{role === 'tertiary' && <em> optional</em>}</label>
      <div className="mt-color-row">
        <input type="color" value={value} onChange={e => onChange(normalizeHex(e.target.value))} aria-label={`${ROLE_LABELS[role]} colour picker`} />
        <input id={`mt-c-${role}`} type="text" value={text} maxLength={7} spellCheck={false} aria-invalid={!valid}
          onChange={e => { setText(e.target.value); const v = e.target.value.startsWith('#') ? e.target.value : `#${e.target.value}`; if (HEX_RE.test(v)) onChange(normalizeHex(v)); }} />
      </div>
      {!valid && <span className="mt-err">Use a 6-digit HEX colour, e.g. #0E4D33</span>}
    </div>
  );
}

function Identity({ team, draft, setDraft }: any) {
  const set = (fn: (b: any) => void) => setDraft((d: any) => { const n = clone(d); fn(n); return n; });
  const marker = markerColor(draft);
  return (
    <div className="mt-split">
      <div className="mt-col">
        <section className="mt-panel">
          <h3 className="mt-h3">Preset combinations</h3>
          <div className="mt-presets">
            {COLOR_PRESETS.map(p => (
              <button key={p.id} type="button" className={`mt-preset ${draft.presetId === p.id ? 'is-on' : ''}`} aria-pressed={draft.presetId === p.id}
                onClick={() => set(b => applyPreset(b, p.id))}>
                <PaletteBar b={p} height={22} /><span>{p.name}</span>
              </button>
            ))}
          </div>
        </section>
        <section className="mt-panel">
          <h3 className="mt-h3">Team colours</h3>
          <div className="mt-colors">
            {COLOR_ROLES.map(r => <ColorField key={r} role={r} value={draft[r]} onChange={v => set(b => { b[r] = v; b.presetId = null; })} />)}
          </div>
        </section>
        <section className="mt-panel">
          <h3 className="mt-h3">Crest and details</h3>
          <div className="mt-form">
            <fieldset className="mt-seg"><legend>Crest shape</legend>
              {LOGO_SHAPES.map(s => <button key={s.id} type="button" className={draft.logo.shape === s.id ? 'is-on' : ''} aria-pressed={draft.logo.shape === s.id} onClick={() => set(b => { b.logo.shape = s.id; })}>{s.name}</button>)}
            </fieldset>
            <label>Monogram<input type="text" maxLength={3} value={draft.logo.monogram} onChange={e => set(b => { b.logo.monogram = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 3); })} /></label>
            <label>Nationality<select value={draft.nationality} onChange={e => set(b => { b.nationality = e.target.value; })}>{NATIONALITIES.map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select></label>
            <label>Team principal<input type="text" maxLength={40} value={draft.principal} placeholder="Your name" onChange={e => set(b => { b.principal = e.target.value; })} /></label>
            <label className="mt-check"><input type="checkbox" checked={draft.includeTitleInName} onChange={e => set(b => { b.includeTitleInName = e.target.checked; })} />Show the title sponsor in the team name</label>
          </div>
        </section>
      </div>
      <aside className="mt-col mt-sticky">
        <section className="mt-panel mt-preview">
          <h3 className="mt-h3">Live preview</h3>
          <div className="mt-preview-id"><TeamCrest branding={draft} size={96} /><div><strong>{displayName(withDraft(team, draft))}</strong><PaletteBar b={draft} /></div></div>
          <p className="mt-kicker">Timing tower</p>
          <div className="mt-tower">
            {[{ p: 1, n: 'VER', c: '#3671C6' }, { p: 2, n: (team.drivers?.[0]?.name || 'Driver').split(' ').pop()!.slice(0, 3).toUpperCase(), c: marker, mine: true }, { p: 3, n: 'NOR', c: '#FF8000' }].map(r => (
              <div key={r.p} className={r.mine ? 'is-mine' : ''}><b>{r.p}</b><i style={{ background: r.c }} /><span>{r.n}</span><em>{r.p === 1 ? 'Leader' : `+${(r.p * 1.3).toFixed(1)}`}</em></div>
            ))}
          </div>
          <p className="mt-kicker">Standings marker</p>
          <div className="mt-bar"><i style={{ background: marker, width: '72%' }} /></div>
          <div className="mt-preview-kit"><Polo b={draft} logos={kitNamesFor(team)} mono={draft.logo.monogram} id="id-polo" /></div>
          <p className="mt-muted">These colours are used on the car, kit, garage, timing tower, standings, race screens and your driver cards.</p>
        </section>
      </aside>
    </div>
  );
}

// ─── Livery ─────────────────────────────────────────────────────────────────
function Livery({ team, draft, setDraft }: any) {
  const set = (fn: (b: any) => void) => setDraft((d: any) => { const n = clone(d); fn(n); return n; });
  const history = [...(team.branding?.history || [])].sort((a: any, b: any) => b.year - a.year);
  return (
    <div className="mt-livery">
      <CarStage team={team} draft={draft} height={520} />
      <div className="mt-split is-even">
        <section className="mt-panel">
          <h3 className="mt-h3">Livery pattern</h3>
          <div className="mt-patterns">
            {LIVERY_PATTERNS.map(p => (
              <button key={p.id} type="button" className={`mt-pattern ${draft.pattern === p.id ? 'is-on' : ''}`} aria-pressed={draft.pattern === p.id} onClick={() => set(b => applyPattern(b, p.id))}>
                <span className="mt-pattern-sw">{LIVERY_ZONES.map(z => <i key={z.id} style={{ background: roleColor(draft, p.zones[z.id]) }} />)}</span>
                {p.name}
              </button>
            ))}
          </div>
        </section>
        <section className="mt-panel">
          <h3 className="mt-h3">Livery zones</h3>
          <ul className="mt-zones">
            {LIVERY_ZONES.map(z => (
              <li key={z.id}>
                <span>{z.label}</span>
                <div className="mt-roles" role="radiogroup" aria-label={`${z.label} colour`}>
                  {[...COLOR_ROLES, 'carbon'].map(r => (
                    <button key={r} type="button" role="radio" aria-checked={draft.zones[z.id] === r} title={ROLE_LABELS[r]} aria-label={ROLE_LABELS[r]}
                      className={draft.zones[z.id] === r ? 'is-on' : ''} style={{ background: roleColor(draft, r) }}
                      onClick={() => set(b => { b.zones[z.id] = r; })}>{draft.zones[z.id] === r && <Check size={12} strokeWidth={2.5} color={inkOn(roleColor(draft, r))} />}</button>
                  ))}
                </div>
              </li>
            ))}
          </ul>
          <p className="mt-muted">Sponsor wordmarks switch between light and dark ink to stay readable on each zone.</p>
        </section>
      </div>
      <section className="mt-panel">
        <h3 className="mt-h3">Livery history</h3>
        <p className="mt-muted">Each season's livery is kept as it raced when the season ends. Changing colours now only affects the current and future cars.</p>
        {history.length ? (
          <ul className="mt-history">
            {history.map((h: any) => (
              <li key={h.year}><strong>Season {h.year}</strong><PaletteBar b={h} height={10} /><span>{LIVERY_PATTERNS.find(p => p.id === h.pattern)?.name}</span><em>{h.title ? `Title: ${h.title}` : 'No title sponsor'} · {h.sponsors?.length || 0} placements</em></li>
            ))}
          </ul>
        ) : <p className="mt-empty">No completed seasons yet.</p>}
      </section>
    </div>
  );
}

// ─── Kit ────────────────────────────────────────────────────────────────────
function Kit({ team, draft }: any) {
  const t = withDraft(team, draft);
  const logos = kitNamesFor(t);
  const env = envNamesFor(t);
  const drivers = team.drivers || [];
  const [di, setDi] = useState(0);
  const d = drivers[di];
  const driver = d ? { name: d.name, number: getDriverNumber(d) } : null;
  const mono = draft.logo.monogram;
  const items = [
    { k: 'polo', label: 'Driver polo', el: <Polo b={draft} logos={logos} mono={mono} id="k-polo" /> },
    { k: 'tee', label: 'Team T-shirt · back', el: <TeeBack b={draft} logos={logos} mono={mono} driver={driver} teamName={team.name} id="k-tee" /> },
    { k: 'jacket', label: 'Team jacket', el: <Jacket b={draft} logos={logos} mono={mono} id="k-jacket" /> },
    { k: 'crew', label: 'Pit crew uniform', el: <RaceSuit b={draft} logos={logos} mono={mono} crew id="k-crew" /> },
    { k: 'tp', label: 'Team principal', el: <PrincipalAttire b={draft} logos={logos} mono={mono} id="k-tp" /> },
    { k: 'cap', label: 'Team cap · merchandise', el: <Cap b={draft} logos={logos} mono={mono} id="k-cap" /> },
  ];
  return (
    <div className="mt-kit">
      <section className="mt-kit-hero" style={{ ['--tp' as any]: draft.primary }}>
        <div className="mt-kit-suit"><RaceSuit b={draft} logos={logos} mono={mono} driver={driver} id="k-suit" /></div>
        <div className="mt-kit-side">
          <p className="mt-kicker">Driver race suit</p>
          <h3 className="mt-team-name is-sm">{driver?.name || 'No driver'}</h3>
          {drivers.length > 1 && (
            <div className="mt-seg is-inline" role="group" aria-label="Driver">
              {drivers.map((x: any, i: number) => <button key={x.name} type="button" className={di === i ? 'is-on' : ''} aria-pressed={di === i} onClick={() => setDi(i)}>{x.name.split(' ').pop()}</button>)}
            </div>
          )}
          <div className="mt-kit-helmet"><Helmet b={draft} mono={mono} driver={driver} id="k-helmet" /></div>
          <dl className="mt-kit-logos">
            <div><dt>Chest</dt><dd>{logos.chest || '—'}</dd></div>
            <div><dt>Sleeves</dt><dd>{logos.sleeves.join(', ') || '—'}</dd></div>
            <div><dt>Back</dt><dd>{logos.back || '—'}</dd></div>
            <div><dt>Trouser leg</dt><dd>{logos.trousers || '—'}</dd></div>
          </dl>
          <p className="mt-muted">Kit sponsors and their logo colours come from Sponsor Placements. Brands in Simple Icons show their logo; the rest show their name.</p>
        </div>
      </section>
      <div className="mt-kit-grid">
        {items.map(it => <figure key={it.k} className="mt-kit-item">{it.el}<figcaption>{it.label}</figcaption></figure>)}
      </div>
      <section className="mt-panel">
        <h3 className="mt-h3">Garage and transport</h3>
        <div className="mt-env">
          <figure><GarageWall b={draft} names={env.garage} teamName={team.name} mono={mono} hq={env.hq} /><figcaption>Garage back wall{env.garage.length ? ` · ${env.garage.join(', ')}` : ''}</figcaption></figure>
          <figure><Transporter b={draft} names={env.transport} teamName={team.name} /><figcaption>Transporter{env.transport.length ? ` · ${env.transport.join(', ')}` : ''}</figcaption></figure>
        </div>
      </section>
    </div>
  );
}

// ─── Logo colour ────────────────────────────────────────────────────────────
function LogoColorPicker({ team, contract, onChanged }: { team: any; contract: any; onChanged: () => void }) {
  const b = team.branding;
  const id = contract.sponsorId;
  const logo = sponsorLogo(id);
  const mode = logoColorMode(b, id);
  const custom = HEX_RE.test(mode) ? mode : null;
  const [hex, setHex] = useState(custom || resolveLogoColor(b, id, logo?.hex) || logo?.hex || '#FFFFFF');
  React.useEffect(() => { setHex(custom || logo?.hex || '#FFFFFF'); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  const pick = (m: string) => { if (setLogoColor(team, id, m).ok) onChanged(); };
  const swatch = (m: string) => m === 'auto' ? `conic-gradient(${b.primary} 0 50%, ${inkOn(b.primary)} 0 100%)` : (resolveLogoColor({ ...b, logoColors: { [id]: m } }, id, logo?.hex) || '#888');
  return (
    <div className="mt-logo-color">
      <div className="mt-logo-color-head">
        <span className="mt-logo-chip" style={{ background: b.primary, color: resolveLogoColor(b, id, logo?.hex) || inkOn(b.primary) }}>
          {logo ? <svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor" aria-hidden="true"><path d={logo.path} /></svg> : <b>{contract.name}</b>}
        </span>
        <div><p className="mt-kicker">Logo colour</p><strong>{contract.name}</strong></div>
      </div>
      <div className="mt-logo-swatches" role="radiogroup" aria-label={`${contract.name} logo colour`}>
        {LOGO_COLOR_MODES.filter(m => m.id !== 'brand' || logo).map(m => (
          <button key={m.id} type="button" role="radio" aria-checked={mode === m.id} className={mode === m.id ? 'is-on' : ''} onClick={() => pick(m.id)} title={m.label}>
            <span style={{ background: swatch(m.id) }} />{m.label}
          </button>
        ))}
        <label className={`mt-logo-custom ${custom ? 'is-on' : ''}`} title="Custom colour">
          <input type="color" value={hex} onChange={e => { setHex(e.target.value); pick(normalizeHex(e.target.value)); }} aria-label={`${contract.name} custom logo colour`} />
          Custom{custom ? ` ${custom}` : ''}
        </label>
      </div>
      <p className="mt-muted">Applies to this sponsor on the car, team kit, garage and transporter. Auto contrast picks white or black for the paint underneath.</p>
    </div>
  );
}

// ─── Placements ─────────────────────────────────────────────────────────────
function Placements({ team, draft, onChanged }: any) {
  const [sel, setSel] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const t = withDraft(team, team.branding);
  const placed = resolvePlacements(t);
  const contracts = SPONSOR_SLOTS.map(s => team.sponsorSlots?.[s.key]).filter(Boolean);
  const selC = sel ? team.sponsorSlots?.[sel] : null;
  const selTier = selC ? TIER_BY_ID[selC.tier] : null;
  const usage = (slotKey: string) => Object.values(placed).filter((l: any) => l.some((e: any) => e.slotKey === slotKey)).length;
  const toggle = (zone: string, slotKey: string, on: boolean) => {
    const r: any = setPlacement(team, zone, slotKey, on);
    setMsg(r.ok ? { ok: true, text: on ? `Placed on the ${PLACEMENT_ZONES.find(z => z.id === zone)!.label.toLowerCase()}${r.displaced ? `, replacing ${r.displaced}` : ''}.` : 'Removed.' } : { ok: false, text: r.error });
    if (r.ok) onChanged();
  };
  const groups = [['car', 'Car'], ['kit', 'Team kit'], ['environment', 'Team environment']];
  return (
    <div className="mt-place">
      <aside className="mt-panel mt-place-list">
        <h3 className="mt-h3">Contracted sponsors</h3>
        {contracts.length ? TIERS.map(tier => {
          const list = contracts.filter((c: any) => c.tier === tier.id);
          if (!list.length) return null;
          return (
            <div key={tier.id} className="mt-place-tier">
              <p className="mt-kicker">{tier.label} · up to {tier.maxZones} placement{tier.maxZones > 1 ? 's' : ''}</p>
              {list.map((c: any) => (
                <button key={c.slotKey} type="button" className={`mt-place-c ${sel === c.slotKey ? 'is-on' : ''}`} aria-pressed={sel === c.slotKey} onClick={() => setSel(sel === c.slotKey ? null : c.slotKey)}>
                  <SponsorMark sponsor={c} size={30} /><span><strong>{c.name}</strong><em>{usage(c.slotKey)} of {tier.maxZones} used</em></span>
                </button>
              ))}
            </div>
          );
        }) : <p className="mt-muted">No sponsors signed yet.</p>}
        {selC && <LogoColorPicker team={team} contract={selC} onChanged={onChanged} />}
        {!selC && contracts.length > 0 && <p className="mt-muted" style={{ marginTop: 10 }}>Select a sponsor to place it or change its logo colour.</p>}
        <button type="button" className={btnClass('ghost')} style={btn('ghost', 'sm', { marginTop: 12 })} onClick={() => { resetPlacements(team); setMsg({ ok: true, text: 'Placements reset to automatic.' }); onChanged(); }}>
          <RotateCcw size={14} strokeWidth={1.5} />Reset to automatic
        </button>
      </aside>
      <div className="mt-col">
        <CarStage team={team} draft={draft} height={380} showViews
          selectedZone={null}
          onSelectZone={(z: string | null) => { if (z && sel) toggle(z, sel, !placed[z]?.some((e: any) => e.slotKey === sel)); }}
          describe={(z: string) => placed[z]?.[0]?.contract?.name || (sel && selTier?.zones.includes(z) ? `Click to place ${selC.name}` : 'No sponsor')} />
        <AnimatePresence>{msg && (
          <motion.p className={`mt-flash ${msg.ok ? '' : 'is-err'}`} role="status" initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>{msg.text}</motion.p>
        )}</AnimatePresence>
        <p className="mt-muted">{selC ? `${selC.name} (${selTier.label}) may run on: ${selTier.zones.map((z: string) => PLACEMENT_ZONES.find(x => x.id === z)!.label).join(', ')}. Click a highlighted zone below or on the car.` : 'Choose a sponsor on the left, then place it. Higher tiers keep priority; each zone holds a fixed number of logos so nothing overlaps.'}</p>
        {groups.map(([g, label]) => (
          <section key={g} className="mt-panel">
            <h3 className="mt-h3">{label}</h3>
            <div className="mt-zone-grid">
              {PLACEMENT_ZONES.filter(z => z.group === g).map(z => {
                const list: any[] = (placed as any)[z.id] || [];
                const allowed = !!selTier?.zones.includes(z.id);
                const here = list.some(e => e.slotKey === sel);
                return (
                  <div key={z.id} className={`mt-zone ${sel ? (allowed ? 'is-allowed' : 'is-blocked') : ''}`}>
                    <div className="mt-zone-top"><strong>{z.label}</strong><em>{list.length}/{zoneCapacity(z.id)}</em></div>
                    <ul>{list.map(e => (
                      <li key={e.slotKey}><span>{e.contract.name}</span><em>{TIER_BY_ID[e.tier].short}</em>
                        <button type="button" aria-label={`Remove ${e.contract.name} from ${z.label}`} onClick={() => toggle(z.id, e.slotKey, false)}><X size={12} /></button></li>
                    ))}{!list.length && <li className="is-empty">Empty</li>}</ul>
                    {sel && allowed && !here && <button type="button" className="mt-zone-add" onClick={() => toggle(z.id, sel, true)}>Place {selC.name}</button>}
                  </div>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

// ─── Commercial ─────────────────────────────────────────────────────────────
function Commercial({ appState, team, onOpenSponsors }: any) {
  const year = appState.season?.year || 1;
  const contracts = activeContracts(team);
  const annual = contracts.reduce((s: number, c: any) => s + (c.annualValue || 0), 0);
  const perRace = contracts.reduce((s: number, c: any) => s + (c.monthlyIncome || 0), 0);
  const bonuses = contracts.reduce((s: number, c: any) => s + bonusesPaidThisSeason(c, year), 0);
  const proj = projectRevenue(appState, team, 4);
  const maxP = Math.max(1, ...proj.map((p: any) => p.total));
  return (
    <div className="mt-col">
      <section className="mt-panel">
        <div className="mt-kpis">
          <div><span>Annual sponsorship revenue</span><strong>{money(annual)}</strong></div>
          <div><span>Paid per race</span><strong>{money(perRace, 2)}</strong></div>
          <div><span>Bonuses paid this season</span><strong>{money(bonuses)}</strong></div>
          <div><span>Commercial standing</span><strong>{teamStanding(appState, team).score}</strong></div>
        </div>
        <p className="mt-muted">Per-race income is added to the budget after every race with prize money and merchandise; win and podium clauses are paid with the race, season clauses at season end. Each payment is recorded once on the contract.</p>
      </section>
      <section className="mt-panel">
        <h3 className="mt-h3">Revenue by sponsor</h3>
        {contracts.length ? (
          <table className="mt-table">
            <thead><tr><th>Sponsor</th><th>Tier</th><th>Per race</th><th>Per season</th><th>Ends</th><th>Bonuses paid</th></tr></thead>
            <tbody>{contracts.map((c: any) => (
              <tr key={c.contractId}><td><span className="mt-cell-id"><SponsorMark sponsor={c} size={24} />{c.name}</span></td><td>{TIER_BY_ID[c.tier]?.short}</td><td>{money(c.monthlyIncome, 2)}</td><td>{money(c.annualValue)}</td><td>{c.endYear === year ? <b className="is-warn">This season</b> : `Season ${c.endYear}`}</td><td>{money(bonusesPaidThisSeason(c, year))}</td></tr>
            ))}</tbody>
          </table>
        ) : <p className="mt-empty">No contracts.</p>}
      </section>
      <div className="mt-split is-even">
        <section className="mt-panel">
          <h3 className="mt-h3">Performance bonuses and obligations</h3>
          <ul className="mt-clauses">
            {contracts.map((c: any) => (
              <li key={c.contractId}><strong>{c.name}</strong>
                <span>{c.legacyPayout ? 'Older contract: season-end renewal payout' : (c.bonuses || []).map((b: any) => `${describeBonus(b)}: ${money(b.amount, b.id === 'win' || b.id === 'podium' ? 2 : 1)}`).join(' · ')}</span>
                {(c.objectives || []).filter((o: any) => !o.complete && o.lastResult !== 'Missed').map((o: any, i: number) => <em key={i}>Obligation: {o.label} by round {o.deadline} (+{money(o.reward)} / −{money(o.penalty)})</em>)}
              </li>
            ))}
            {!contracts.length && <li className="mt-muted">Nothing contracted.</li>}
          </ul>
        </section>
        <section className="mt-panel">
          <h3 className="mt-h3">Contracted revenue by season</h3>
          <div className="mt-proj">
            {proj.map((p: any) => (
              <div key={p.year}><span>Season {p.year}</span><i><b style={{ transform: `scaleX(${p.total / maxP})` }} /></i><strong>{money(p.total)}</strong></div>
            ))}
          </div>
          <p className="mt-muted">Only signed contracts count. Renew expiring deals in the marketplace to keep later seasons funded.</p>
          <button type="button" className={btnClass('primary')} style={btn('primary', 'md', { marginTop: 12 })} onClick={onOpenSponsors}>Open sponsor marketplace<ArrowRight size={16} strokeWidth={1.5} /></button>
        </section>
      </div>
    </div>
  );
}

// ─── Page ───────────────────────────────────────────────────────────────────
export function MyTeamHQ({ appState, onPersist, onOpenSponsors, initialTab = 'overview' }: { appState: any; onPersist: () => Promise<void>; onOpenSponsors: () => void; initialTab?: Tab }) {
  const team = appState.team;
  const reduced = usePrefersReducedMotion();
  const saved = ensureBranding(team, { isPlayer: true });
  const [tab, setTab] = useState<Tab>(initialTab);
  const [draft, setDraft] = useState<any>(() => clone(saved));
  const [, bump] = useState(0);
  const [note, setNote] = useState('');
  const editable = tab === 'identity' || tab === 'livery';
  // Rookie FP1 outings still owed this season: flagged on the tab
  const owed = rookieOutstanding(appState);
  const dirty = JSON.stringify({ ...draft, placements: null, history: null, logoColors: null }) !== JSON.stringify({ ...saved, placements: null, history: null, logoColors: null });

  const save = async () => {
    const keep = { placements: saved.placements, history: saved.history, logoColors: saved.logoColors };
    team.branding = { ...clone(draft), ...keep };
    ensureBranding(team, { isPlayer: true });
    applyTeamBranding(team);
    setDraft(clone(team.branding));
    setNote('Team identity saved. The new colours now apply across the game.');
    bump(x => x + 1);
    await onPersist();
  };
  const discard = () => { setDraft(clone(saved)); setNote(''); };
  const placementsChanged = async () => { setDraft((d: any) => ({ ...d, placements: clone(team.branding.placements), logoColors: clone(team.branding.logoColors || {}) })); bump(x => x + 1); await onPersist(); };

  return (
    <div className="mt-root" style={{ ['--tp' as any]: draft.primary, ['--ts' as any]: draft.secondary, ['--ta' as any]: draft.accent, ['--tm' as any]: markerColor(draft) }}>
      <header className="mt-head">
        <div className="mt-head-id">
          <TeamCrest branding={draft} size={44} />
          <div><p className="mt-kicker">My Team</p><h1 className="mt-title">{team.name}</h1></div>
        </div>
        <nav className="mt-tabs" role="tablist" aria-label="My Team sections">
          {TABS.map(t => {
            const Icon = t.icon; const on = tab === t.id;
            return (
              <button key={t.id} type="button" role="tab" aria-selected={on} className={on ? 'is-on' : ''} onClick={() => setTab(t.id)}>
                {on && <motion.span layoutId="mt-tab" className="mt-tab-ind" transition={{ duration: reduced ? 0 : 0.25, ease: EASE }} />}
                <span className="mt-tab-in"><Icon size={14} strokeWidth={1.5} />{t.label}{t.id === 'rookies' && owed > 0 && <span className="rk-badge" aria-label={`${owed} outstanding`}>{owed}</span>}</span>
              </button>
            );
          })}
        </nav>
      </header>
      {note && <p className="mt-flash" role="status">{note}</p>}
      <AnimatePresence mode="wait" initial={false}>
        <motion.div key={tab} initial={reduced ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={reduced ? undefined : { opacity: 0 }} transition={{ duration: 0.22, ease: EASE }}>
          {tab === 'overview' && <Overview appState={appState} team={team} draft={draft} />}
          {tab === 'identity' && <Identity team={team} draft={draft} setDraft={setDraft} />}
          {tab === 'livery' && <Livery team={team} draft={draft} setDraft={setDraft} />}
          {tab === 'kit' && <LogoInkProvider branding={draft}><Kit team={team} draft={draft} /></LogoInkProvider>}
          {tab === 'placements' && <Placements team={team} draft={draft} onChanged={placementsChanged} />}
          {tab === 'commercial' && <Commercial appState={appState} team={team} onOpenSponsors={onOpenSponsors} />}
          {tab === 'rookies' && <RookieTracker appState={appState} onPersist={onPersist} />}
        </motion.div>
      </AnimatePresence>
      <AnimatePresence>
        {(editable || dirty) && dirty && (
          <motion.div className="mt-savebar" initial={{ y: 40, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 40, opacity: 0 }} transition={{ duration: 0.25, ease: EASE }} role="region" aria-label="Unsaved changes">
            <span>Unsaved identity changes. The preview shows them; the rest of the game updates when you save.</span>
            <button type="button" className={btnClass('ghost')} style={btn('ghost', 'md')} onClick={discard}>Discard</button>
            <button type="button" className={btnClass('primary')} style={btn('primary', 'md')} onClick={save}><Check size={16} strokeWidth={1.5} />Save identity</button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
