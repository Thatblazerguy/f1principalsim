import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Cloud, CloudUpload, Download, HardDrive, Loader2, MoreHorizontal, Pencil, Play, Plus, RefreshCw, Trash2, ArrowLeft } from 'lucide-react';
import { renderToAppRoot } from '../utils/reactRoot.tsx';
import { HUB, btn, btnClass, iconBtn } from '../components/HubLayout.tsx';
import {
  listLocalSaves, listCloudSaves, createLocalSave, createCloudSave, renameSave, deleteSave, copySave,
  openSlot, hasLoadedCareer, setPendingSlot, getActiveSlot, getLastSlotRef, MAX_SLOTS_PER_PLACE,
} from '../lib/saveSlots.js';
import { loginUser, signUpUser, logoutUser } from '../lib/supabaseApi.js';
import { isDesktop } from '../lib/desktop.js';

/**
 * Saves: every career on this device and in the cloud. Opening one loads it;
 * "New career" makes an empty slot and goes to team setup.
 */

type Slot = {
  id: string;
  location: 'local' | 'cloud';
  name: string;
  updatedAt: string | null;
  legacy?: boolean;
  summary: { teamName?: string; color?: string; season?: number; round?: number; totalRounds?: number; points?: number; position?: number };
};
type CloudState = { loading: boolean; slots: Slot[]; signedIn: boolean; mode?: string; error?: string | null; email?: string };

const slotKey = (s: Pick<Slot, 'id' | 'location'>) => `${s.location}:${s.id}`;
const sameSlot = (a: Pick<Slot, 'id' | 'location'> | null | undefined, b: Pick<Slot, 'id' | 'location'>) =>
  !!a && a.id === b.id && a.location === b.location;

function timeAgo(iso: string | null) {
  if (!iso) return 'Not started';
  const diff = Date.now() - Date.parse(iso);
  if (!Number.isFinite(diff)) return '';
  const min = Math.round(diff / 60000);
  if (min < 1) return 'Played just now';
  if (min < 60) return `Played ${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `Played ${h} h ago`;
  const d = Math.round(h / 24);
  if (d < 7) return `Played ${d} day${d === 1 ? '' : 's'} ago`;
  return `Played ${new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}`;
}

function progressLine(s: Slot['summary']) {
  if (!s?.teamName) return 'Team not set up yet';
  const parts = [`Season ${s.season || 1}`, `Round ${s.round || 1} of ${s.totalRounds || 24}`];
  return parts.join(' · ');
}

function standingLine(s: Slot['summary']) {
  // Before any points are scored every team is level, so a position means nothing yet.
  if (!s?.teamName || !s.position || !s.points) return null;
  return `P${s.position} in constructors · ${s.points ?? 0} pts`;
}

/** Open a career. Switching from one already loaded reloads the page so nothing carries over. */
async function launchSlot(root: HTMLElement, slot: Slot) {
  if (hasLoadedCareer()) {
    if (sameSlot(getActiveSlot(), slot)) {
      (await import('./dashboard.tsx')).renderDashboard(root);
      return;
    }
    setPendingSlot(slot);
    window.location.reload();
    return;
  }
  const next = await openSlot(slot);
  if (next === 'dashboard') (await import('./dashboard.tsx')).renderDashboard(root);
  else (await import('./setup.tsx')).renderSetup(root);
}

export function renderSaves(root: HTMLElement) {
  // A fresh key each time: the game screens render in their own layout root, so
  // an earlier Saves screen can still be mounted here with stale lists.
  renderToAppRoot(root, <SavesScreen key={Date.now()} root={root} />);
}

function SavesScreen({ root }: { root: HTMLElement }) {
  const [local, setLocal] = useState<Slot[]>(() => listLocalSaves());
  const [cloud, setCloud] = useState<CloudState>({ loading: true, slots: [], signedIn: false });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [renaming, setRenaming] = useState<string | null>(null);
  const [dialog, setDialog] = useState<null | { kind: 'new' } | { kind: 'delete'; slot: Slot }>(null);
  const active = getActiveSlot();

  const refreshLocal = () => setLocal(listLocalSaves());
  const refreshCloud = useCallback(async () => {
    setCloud((c) => ({ ...c, loading: true }));
    const r = await listCloudSaves();
    setCloud({ loading: false, ...r });
  }, []);
  useEffect(() => { refreshCloud(); }, [refreshCloud]);

  const cloudReady = cloud.signedIn && cloud.mode === 'slots';
  const all = useMemo(() => [...local, ...cloud.slots], [local, cloud.slots]);
  const continueSlot = useMemo(() => {
    const last = getLastSlotRef();
    const started = all.filter((s) => s.summary?.teamName);
    return (last && started.find((s) => sameSlot(last, s))) ||
      [...started].sort((a, b) => (Date.parse(b.updatedAt || '') || 0) - (Date.parse(a.updatedAt || '') || 0))[0] || null;
  }, [all]);

  const run = async (key: string, fn: () => Promise<void>) => {
    setError('');
    setBusy(key);
    try {
      await fn();
    } catch (err: any) {
      setError(err?.message || String(err));
    } finally {
      setBusy(null);
    }
  };

  const open = (slot: Slot) => run(slotKey(slot), () => launchSlot(root, slot));

  const newCareer = (where: 'local' | 'cloud') => run('new', async () => {
    setDialog(null);
    const slot = where === 'cloud' ? await createCloudSave('New career') : createLocalSave('New career');
    await launchSlot(root, slot);
  });

  const onNew = () => (cloudReady ? setDialog({ kind: 'new' }) : newCareer('local'));

  const rename = (slot: Slot, name: string) => run(slotKey(slot), async () => {
    await renameSave(slot, name);
    setRenaming(null);
    if (slot.location === 'local') refreshLocal(); else await refreshCloud();
  });

  const remove = (slot: Slot) => run(slotKey(slot), async () => {
    setDialog(null);
    await deleteSave(slot);
    if (slot.location === 'local') refreshLocal(); else await refreshCloud();
  });

  const copy = (slot: Slot, to: 'local' | 'cloud') => run(slotKey(slot), async () => {
    await copySave(slot, to);
    if (to === 'local') refreshLocal(); else await refreshCloud();
  });

  const cardProps = {
    active, busy, renaming, cloudReady,
    onOpen: open,
    onStartRename: (s: Slot) => setRenaming(slotKey(s)),
    onCancelRename: () => setRenaming(null),
    onRename: rename,
    onDelete: (s: Slot) => setDialog({ kind: 'delete', slot: s }),
    onCopy: copy,
  };

  return (
    <div className="saves-screen" style={{ minHeight: 'calc(100*var(--vh))', background: HUB.bg, color: HUB.textPrimary, fontFamily: HUB.fontRegular }}>
      <style>{CSS}</style>
      <header className="saves-header" data-drag-window style={{ height: 64, display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 40px', borderBottom: `1px solid ${HUB.border}` }}>
        <span style={{ fontFamily: HUB.fontWide, fontStyle: 'italic', fontSize: 18 }}>F1<span style={{ color: HUB.accent }}>P</span></span>
        {active && hasLoadedCareer() && (
          <button className={btnClass('ghost')} style={btn('ghost', 'sm')} onClick={() => open(active as Slot)}>
            <ArrowLeft size={16} strokeWidth={1.5} /> Back to {active.name}
          </button>
        )}
      </header>

      <main style={{ maxWidth: 1120, margin: '0 auto', padding: '40px 40px 80px' }}>
        <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: 24, marginBottom: 32 }}>
          <div>
            <h1 style={{ fontFamily: HUB.fontWide, fontSize: 'clamp(28px, calc(2.6*var(--vw)), 40px)', textTransform: 'uppercase', margin: '0 0 8px', lineHeight: 1.05, fontWeight: 400 }}>Saves</h1>
            <p style={{ margin: 0, color: HUB.textMuted, fontSize: 14 }}>Pick up a career or start a new one. Keep them on this device or in your account.</p>
          </div>
          <button className={btnClass('primary')} style={btn('primary', 'md')} onClick={onNew} disabled={busy === 'new'}>
            {busy === 'new' ? <Loader2 size={16} className="sv-spin" /> : <Plus size={16} strokeWidth={1.75} />} New career
          </button>
        </div>

        {error && <div role="alert" className="sv-alert">{error}</div>}

        {continueSlot && (
          <ContinueCard slot={continueSlot} busy={busy === slotKey(continueSlot)} isOpen={sameSlot(active, continueSlot)} onOpen={() => open(continueSlot)} />
        )}

        <Section icon={<HardDrive size={16} strokeWidth={1.5} />} title="On this device" count={local.length}>
          {local.length ? (
            <div className="sv-grid">{local.map((s) => <SaveCard key={slotKey(s)} slot={s} {...cardProps} />)}</div>
          ) : (
            <Empty text={isDesktop ? 'No saves on this Mac yet. Start a new career to create one.' : 'No saves in this browser yet.'} />
          )}
        </Section>

        <Section
          icon={<Cloud size={16} strokeWidth={1.5} />}
          title="Cloud"
          count={cloud.signedIn ? cloud.slots.length : undefined}
          aside={cloud.signedIn ? (
            <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: HUB.textFaint }}>
              {cloud.email}
              <button className={btnClass('ghost')} style={btn('ghost', 'sm')} onClick={() => run('signout', async () => { await logoutUser(); await refreshCloud(); })}>Sign out</button>
            </span>
          ) : null}
        >
          {cloud.loading ? (
            <Empty text="Checking your account…" />
          ) : !cloud.signedIn ? (
            <SignInCard onSignedIn={refreshCloud} />
          ) : (
            <>
              {cloud.mode === 'legacy' && (
                <div className="sv-note">
                  Your account holds one cloud save. To keep up to {MAX_SLOTS_PER_PLACE}, run <code>supabase/save_slots.sql</code> once in the Supabase SQL editor.
                </div>
              )}
              {cloud.error && (
                <div className="sv-alert" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  Cloud saves could not load: {cloud.error}
                  <button className={btnClass('secondary')} style={btn('secondary', 'sm')} onClick={refreshCloud}><RefreshCw size={14} /> Retry</button>
                </div>
              )}
              {cloud.slots.length ? (
                <div className="sv-grid">{cloud.slots.map((s) => <SaveCard key={slotKey(s)} slot={s} {...cardProps} />)}</div>
              ) : !cloud.error && (
                <Empty text="No cloud saves yet. Start a new career in the cloud, or copy one from this device." />
              )}
            </>
          )}
        </Section>
      </main>

      {dialog?.kind === 'new' && (
        <Dialog title="Where should this career live?" onClose={() => setDialog(null)}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <PlaceOption icon={<HardDrive size={20} strokeWidth={1.5} />} title="On this device" text={isDesktop ? 'Saved as a file on this Mac. Works offline.' : 'Saved in this browser. Works offline.'} onClick={() => newCareer('local')} />
            <PlaceOption icon={<Cloud size={20} strokeWidth={1.5} />} title="In the cloud" text="Saved to your account. Play it on any device when online." onClick={() => newCareer('cloud')} />
          </div>
        </Dialog>
      )}
      {dialog?.kind === 'delete' && (
        <Dialog title={`Delete “${dialog.slot.name}”?`} onClose={() => setDialog(null)}>
          <p style={{ margin: '0 0 20px', color: HUB.textMuted, fontSize: 14, lineHeight: 1.5 }}>
            {dialog.slot.location === 'cloud' ? 'This removes the career from your account on every device.' : 'This removes the career from this device.'} It can't be undone.
          </p>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button className={btnClass('secondary')} style={btn('secondary', 'md')} onClick={() => setDialog(null)} autoFocus>Cancel</button>
            <button className={btnClass('danger')} style={btn('danger', 'md')} onClick={() => remove(dialog.slot)}><Trash2 size={16} strokeWidth={1.5} /> Delete</button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

function Section({ icon, title, count, aside, children }: { icon: React.ReactNode; title: string; count?: number; aside?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section style={{ marginTop: 40 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14, minHeight: 32 }}>
        <h2 style={{ display: 'flex', alignItems: 'center', gap: 8, margin: 0, fontFamily: HUB.fontBold, fontSize: 15, fontWeight: 400 }}>
          <span style={{ color: HUB.textFaint, display: 'flex' }}>{icon}</span>{title}
          {count !== undefined && <span style={{ color: HUB.textFaint, fontFamily: HUB.fontRegular, fontSize: 13 }}>{count}</span>}
        </h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Empty({ text }: { text: string }) {
  return <div className="sv-empty">{text}</div>;
}

function LocationBadge({ slot }: { slot: Slot }) {
  return (
    <span className="sv-badge">
      {slot.location === 'cloud' ? <Cloud size={12} strokeWidth={1.75} /> : <HardDrive size={12} strokeWidth={1.75} />}
      {slot.location === 'cloud' ? 'Cloud' : isDesktop ? 'This Mac' : 'This browser'}
    </span>
  );
}

function ContinueCard({ slot, busy, isOpen, onOpen }: { slot: Slot; busy: boolean; isOpen: boolean; onOpen: () => void }) {
  const s = slot.summary;
  return (
    <button type="button" className="sv-continue" onClick={onOpen} disabled={busy} style={{ ['--team' as any]: s.color || HUB.accent }}>
      <span className="sv-stripe" />
      <span style={{ flex: 1, minWidth: 0, textAlign: 'left' }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: HUB.textFaint, marginBottom: 8 }}>
          {isOpen ? 'Open now' : 'Continue'} <LocationBadge slot={slot} />
        </span>
        <span className="sv-title" style={{ fontSize: 24 }}>{slot.name}</span>
        <span className="sv-meta">{progressLine(s)}{standingLine(s) ? ` · ${standingLine(s)}` : ''}</span>
        <span className="sv-meta" style={{ color: HUB.textFaint }}>{timeAgo(slot.updatedAt)}</span>
      </span>
      <span className={btnClass('primary')} style={btn('primary', 'lg')}>
        {busy ? <Loader2 size={16} className="sv-spin" /> : <Play size={16} strokeWidth={1.75} />} {isOpen ? 'Back to game' : 'Continue'}
      </span>
    </button>
  );
}

type CardProps = {
  slot: Slot;
  active: Slot | null;
  busy: string | null;
  renaming: string | null;
  cloudReady: boolean;
  onOpen: (s: Slot) => void;
  onStartRename: (s: Slot) => void;
  onCancelRename: () => void;
  onRename: (s: Slot, name: string) => void;
  onDelete: (s: Slot) => void;
  onCopy: (s: Slot, to: 'local' | 'cloud') => void;
};

function SaveCard({ slot, active, busy, renaming, cloudReady, onOpen, onStartRename, onCancelRename, onRename, onDelete, onCopy }: CardProps) {
  const key = slotKey(slot);
  const isBusy = busy === key;
  const isOpen = sameSlot(active, slot);
  const s = slot.summary;
  const [draft, setDraft] = useState(slot.name);
  const editing = renaming === key;
  const started = !!s?.teamName;

  return (
    <div className="sv-card" style={{ ['--team' as any]: s?.color || HUB.borderMid }}>
      <span className="sv-stripe" />
      {editing ? (
        <form
          className="sv-card-body"
          onSubmit={(e) => { e.preventDefault(); onRename(slot, draft); }}
          style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
        >
          <input
            className="sv-input" value={draft} maxLength={60} autoFocus aria-label="Save name"
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') onCancelRename(); }}
          />
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button type="button" className={btnClass('ghost')} style={btn('ghost', 'sm')} onClick={onCancelRename}>Cancel</button>
            <button type="submit" className={btnClass('secondary')} style={btn('secondary', 'sm')} disabled={isBusy}>Save name</button>
          </div>
        </form>
      ) : (
        <button type="button" className="sv-card-body" onClick={() => onOpen(slot)} disabled={isBusy} aria-label={`Open ${slot.name}`}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
            <LocationBadge slot={slot} />
            {isOpen && <span className="sv-badge sv-badge-live">Open now</span>}
          </span>
          <span className="sv-title">{slot.name}</span>
          {started && s.teamName !== slot.name && <span className="sv-meta">{s.teamName}</span>}
          <span className="sv-meta">{progressLine(s)}</span>
          {standingLine(s) && <span className="sv-meta">{standingLine(s)}</span>}
          <span className="sv-meta" style={{ color: HUB.textFaint, marginTop: 'auto', paddingTop: 12 }}>
            {isBusy ? 'Working…' : timeAgo(slot.updatedAt)}
          </span>
        </button>
      )}
      {!editing && (
        <CardMenu label={`More actions for ${slot.name}`} busy={isBusy}>
          {(close) => (
            <>
              <MenuItem onSelect={() => { close(); onOpen(slot); }}><Play size={14} /> {isOpen ? 'Back to game' : started ? 'Open' : 'Set up team'}</MenuItem>
              <MenuItem disabled={slot.legacy} onSelect={() => { close(); onStartRename(slot); }}><Pencil size={14} /> Rename</MenuItem>
              {started && slot.location === 'local' && (
                <MenuItem disabled={!cloudReady} onSelect={() => { close(); onCopy(slot, 'cloud'); }}>
                  <CloudUpload size={14} /> {cloudReady ? 'Copy to cloud' : 'Copy to cloud (sign in)'}
                </MenuItem>
              )}
              {started && slot.location === 'cloud' && (
                <MenuItem onSelect={() => { close(); onCopy(slot, 'local'); }}><Download size={14} /> Copy to this device</MenuItem>
              )}
              <div className="sv-menu-sep" role="separator" />
              <MenuItem danger disabled={isOpen || slot.legacy} onSelect={() => { close(); onDelete(slot); }}><Trash2 size={14} /> Delete</MenuItem>
            </>
          )}
        </CardMenu>
      )}
    </div>
  );
}

/**
 * The "…" menu on a save card. Positioned inside the card (not a portal) so the
 * page's CSS zoom on wide screens can't push it away from its button.
 */
function CardMenu({ label, busy, children }: { label: string; busy: boolean; children: (close: () => void) => React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    ref.current?.querySelector<HTMLButtonElement>('[role=menuitem]:not(:disabled)')?.focus();
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);
  const close = () => setOpen(false);
  return (
    <div ref={ref} className="sv-more">
      <button type="button" className={btnClass('ghost')} style={iconBtn('sm')} aria-label={label} aria-haspopup="menu" aria-expanded={open} disabled={busy} onClick={() => setOpen((o) => !o)}>
        {busy ? <Loader2 size={16} className="sv-spin" /> : <MoreHorizontal size={16} />}
      </button>
      {open && (
        <div role="menu" className="sv-menu" onKeyDown={(e) => {
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
          e.preventDefault();
          const items = [...(ref.current?.querySelectorAll<HTMLButtonElement>('[role=menuitem]:not(:disabled)') || [])];
          const i = items.indexOf(document.activeElement as HTMLButtonElement);
          items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
        }}>
          {children(close)}
        </div>
      )}
    </div>
  );
}

function MenuItem({ onSelect, disabled, danger, children }: { onSelect: () => void; disabled?: boolean; danger?: boolean; children: React.ReactNode }) {
  return (
    <button type="button" role="menuitem" className={`sv-item${danger ? ' sv-item-danger' : ''}`} disabled={disabled} onClick={onSelect}>
      {children}
    </button>
  );
}

function PlaceOption({ icon, title, text, onClick }: { icon: React.ReactNode; title: string; text: string; onClick: () => void }) {
  return (
    <button type="button" className="sv-place" onClick={onClick}>
      <span style={{ color: HUB.textMuted }}>{icon}</span>
      <span className="sv-title" style={{ fontSize: 15 }}>{title}</span>
      <span className="sv-meta">{text}</span>
    </button>
  );
}

function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="sv-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label={title} className="sv-dialog">
        <h2 style={{ margin: '0 0 16px', fontFamily: HUB.fontBold, fontWeight: 400, fontSize: 17 }}>{title}</h2>
        {children}
      </div>
    </div>
  );
}

function SignInCard({ onSignedIn }: { onSignedIn: () => void }) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg('');
    const { error } = mode === 'login' ? await loginUser(email, password) : await signUpUser(email, password, name || 'Principal');
    setBusy(false);
    if (error) { setMsg(error.message || String(error)); return; }
    if (!isDesktop) localStorage.removeItem('f1-play-offline');
    onSignedIn();
  };

  return (
    <div className="sv-signin">
      <div style={{ maxWidth: 360 }}>
        <p className="sv-title" style={{ fontSize: 16, marginBottom: 6 }}>Keep careers in your account</p>
        <p className="sv-meta" style={{ lineHeight: 1.5 }}>Sign in to save careers online and play them on any device. Saves on this device keep working without an account.</p>
      </div>
      <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 10, width: 320 }}>
        {mode === 'register' && <input className="sv-input" placeholder="Principal name" value={name} onChange={(e) => setName(e.target.value)} aria-label="Principal name" />}
        <input className="sv-input" type="email" required placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} aria-label="Email" autoComplete="email" />
        <input className="sv-input" type="password" required placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} aria-label="Password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} />
        {msg && <span role="alert" style={{ fontSize: 12, color: HUB.negative }}>{msg}</span>}
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <button type="submit" className={btnClass('secondary')} style={btn('secondary', 'md')} disabled={busy}>
            {busy && <Loader2 size={14} className="sv-spin" />} {mode === 'login' ? 'Sign in' : 'Create account'}
          </button>
          <button type="button" className={btnClass('ghost')} style={btn('ghost', 'sm')} onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setMsg(''); }}>
            {mode === 'login' ? 'Create an account' : 'I have an account'}
          </button>
        </div>
      </form>
    </div>
  );
}

const CSS = `
.saves-screen .sv-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 14px; }
.saves-screen .sv-card { position: relative; display: flex; min-height: 168px; background: ${HUB.surface}; border: 1px solid ${HUB.border}; border-radius: ${HUB.radius}; transition: border-color 150ms ${HUB.ease}, transform 150ms ${HUB.ease}; }
.saves-screen .sv-card:has(.sv-menu) { z-index: 5; }
.saves-screen .sv-card > .sv-stripe { border-radius: ${HUB.radius} 0 0 ${HUB.radius}; }
.saves-screen .sv-card:hover { border-color: ${HUB.borderMid}; }
.saves-screen .sv-card:has(.sv-card-body:active:not(:disabled)) { transform: scale(0.99); }
.saves-screen .sv-stripe { width: 4px; flex-shrink: 0; background: var(--team); }
.saves-screen .sv-card-body { all: unset; box-sizing: border-box; flex: 1; min-width: 0; display: flex; flex-direction: column; padding: 18px 52px 16px 18px; cursor: pointer; }
.saves-screen form.sv-card-body { padding-right: 18px; cursor: default; }
.saves-screen .sv-card-body:focus-visible { outline: 2px solid ${HUB.accent}; outline-offset: -2px; border-radius: ${HUB.radius}; }
.saves-screen .sv-more { position: absolute; top: 12px; right: 12px; }
.saves-screen .sv-title { display: block; font-family: ${HUB.fontBold}; font-size: 17px; color: ${HUB.textPrimary}; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-bottom: 4px; }
.saves-screen .sv-meta { display: block; font-size: 13px; color: ${HUB.textMuted}; line-height: 1.5; }
.saves-screen .sv-badge { display: inline-flex; align-items: center; gap: 5px; height: 22px; padding: 0 8px; border-radius: 999px; font-size: 11px; color: ${HUB.textMuted}; background: rgba(237,237,237,0.06); }
.saves-screen .sv-badge-live { color: #fff; background: ${HUB.accentSoft}; }
.saves-screen .sv-continue { all: unset; box-sizing: border-box; display: flex; align-items: center; gap: 24px; width: 100%; background: ${HUB.surface}; border: 1px solid ${HUB.borderMid}; border-radius: ${HUB.radius}; overflow: hidden; cursor: pointer; padding-right: 24px; min-height: 136px; transition: border-color 150ms ${HUB.ease}, transform 150ms ${HUB.ease}; }
.saves-screen .sv-continue .sv-stripe { align-self: stretch; width: 6px; margin-right: 0; }
.saves-screen .sv-continue > span:nth-child(2) { padding: 20px 0; }
.saves-screen .sv-continue:hover { border-color: rgba(237,237,237,0.24); }
.saves-screen .sv-continue:active:not(:disabled) { transform: scale(0.995); }
.saves-screen .sv-continue:focus-visible { outline: 2px solid ${HUB.accent}; outline-offset: 2px; }
.saves-screen .sv-empty { padding: 28px; border: 1px dashed ${HUB.border}; border-radius: ${HUB.radius}; color: ${HUB.textFaint}; font-size: 13px; }
.saves-screen .sv-note, .saves-screen .sv-alert { padding: 12px 16px; border-radius: 10px; font-size: 13px; line-height: 1.5; margin-bottom: 14px; gap: 12px; }
.saves-screen .sv-note { background: rgba(217,164,58,0.08); border: 1px solid rgba(217,164,58,0.25); color: ${HUB.textSecondary}; }
.saves-screen .sv-note code { font-family: ui-monospace, Menlo, monospace; font-size: 12px; color: ${HUB.textPrimary}; }
.saves-screen .sv-alert { background: rgba(229,72,77,0.08); border: 1px solid rgba(229,72,77,0.3); color: ${HUB.textPrimary}; }
.saves-screen .sv-signin { display: flex; justify-content: space-between; align-items: flex-start; gap: 32px; flex-wrap: wrap; padding: 24px; background: ${HUB.surface}; border: 1px solid ${HUB.border}; border-radius: ${HUB.radius}; }
.saves-screen .sv-input { height: 40px; padding: 0 12px; border-radius: 8px; border: 1px solid ${HUB.borderMid}; background: ${HUB.raised}; color: ${HUB.textPrimary}; font-family: ${HUB.fontRegular}; font-size: 14px; outline: none; box-sizing: border-box; width: 100%; transition: border-color 150ms ${HUB.ease}; }
.saves-screen .sv-input:focus { border-color: rgba(225,6,0,0.6); }
.saves-screen .sv-overlay, .sv-overlay { position: fixed; inset: 0; z-index: 200; background: rgba(0,0,0,0.55); display: flex; align-items: center; justify-content: center; animation: sv-fade 160ms ${HUB.ease}; }
.sv-dialog { width: min(560px, calc(100vw - 32px)); background: ${HUB.surface}; border: 1px solid ${HUB.borderMid}; border-radius: ${HUB.radius}; padding: 24px; box-shadow: 0 24px 60px rgba(0,0,0,0.5); animation: sv-pop 200ms ${HUB.ease}; font-family: ${HUB.fontRegular}; color: ${HUB.textPrimary}; }
.sv-place { all: unset; box-sizing: border-box; display: flex; flex-direction: column; gap: 6px; padding: 18px; border-radius: 12px; border: 1px solid ${HUB.border}; background: ${HUB.raised}; cursor: pointer; transition: border-color 150ms ${HUB.ease}, transform 150ms ${HUB.ease}; }
.sv-place:hover { border-color: rgba(225,6,0,0.5); }
.sv-place:active { transform: scale(0.98); }
.sv-place:focus-visible { outline: 2px solid ${HUB.accent}; outline-offset: 2px; }
.sv-place .sv-title { display: block; font-family: ${HUB.fontBold}; color: ${HUB.textPrimary}; }
.sv-place .sv-meta { font-size: 13px; color: ${HUB.textMuted}; line-height: 1.5; }
.saves-screen .sv-menu { position: absolute; top: 36px; right: 0; z-index: 20; min-width: 220px; padding: 6px; background: rgba(12,12,14,0.98); border: 1px solid ${HUB.borderMid}; border-radius: 12px; box-shadow: 0 18px 40px rgba(0,0,0,0.5); transform-origin: top right; animation: sv-pop 140ms ${HUB.ease}; }
.saves-screen .sv-menu-sep { height: 1px; margin: 6px 4px; background: ${HUB.border}; }
.sv-item { all: unset; box-sizing: border-box; width: 100%; display: flex; gap: 10px; align-items: center; font-family: ${HUB.fontRegular}; font-size: 13px; color: ${HUB.textPrimary}; padding: 8px 10px; border-radius: 8px; cursor: pointer; }
.sv-item:hover:not(:disabled), .sv-item:focus-visible { background: rgba(237,237,237,0.07); }
.sv-item:disabled { opacity: 0.4; cursor: default; }
.sv-item-danger { color: #ff8a85; }
.sv-spin { animation: sv-spin 0.8s linear infinite; }
@keyframes sv-spin { to { transform: rotate(360deg); } }
@keyframes sv-fade { from { opacity: 0; } }
@keyframes sv-pop { from { opacity: 0; transform: scale(0.97); } }
@media (prefers-reduced-motion: reduce) { .sv-overlay, .sv-dialog { animation: none; } }
@media (max-width: 720px) { .saves-screen main { padding: 24px 16px 64px !important; } .saves-screen .saves-header { padding: 0 16px !important; } .sv-dialog > div[style*="grid"] { grid-template-columns: 1fr !important; } }
`;
