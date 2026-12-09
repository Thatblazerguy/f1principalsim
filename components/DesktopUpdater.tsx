import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { listen } from '@tauri-apps/api/event';
import { desktopInvoke, flushDesktopSaves } from '../lib/desktop.js';
import { state } from '../state.js';

/**
 * Update panel for the Mac app (bottom-right). The app checks the project
 * folder for code changes on launch and from F1 Manager > Check for Updates…;
 * "Update" rebuilds in the background, "Restart" saves and swaps in the new
 * build. See src-tauri/src/updater.rs.
 */

type Status = {
  configured: boolean;
  projectDir: string;
  projectFound: boolean;
  updateAvailable: boolean;
  newCommits: string[];
  uncommittedFiles: number;
  builtAt: string;
  canInstall: boolean;
  building: boolean;
  ready: boolean;
  error: string | null;
};

type View =
  | { kind: 'hidden' }
  | { kind: 'checking' }
  | { kind: 'info'; title: string; detail: string }
  | { kind: 'available'; status: Status }
  | { kind: 'building'; line: string }
  | { kind: 'ready' }
  | { kind: 'error'; message: string };

const FIRST_CHECK_DELAY_MS = 3000;
const ease = 'cubic-bezier(0.23, 1, 0.32, 1)';

function changeSummary(s: Status) {
  const parts: string[] = [];
  if (s.newCommits.length) parts.push(`${s.newCommits.length} new commit${s.newCommits.length === 1 ? '' : 's'}`);
  if (s.uncommittedFiles) parts.push(`${s.uncommittedFiles} edited file${s.uncommittedFiles === 1 ? '' : 's'}`);
  return parts.length ? parts.join(' · ') : 'Project files changed';
}

function formatBuiltAt(iso: string) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}

/** Save the career before the app quits, but never write an empty or demo state over a real save. */
async function saveBeforeRestart() {
  if (state.team && !state.isDemo) {
    const { syncGame } = await import('../lib/supabaseApi.js');
    await syncGame();
  }
  await flushDesktopSaves();
}

function Button({ primary, onClick, children, disabled }: { primary?: boolean; onClick: () => void; children: React.ReactNode; disabled?: boolean }) {
  return (
    <button
      type="button"
      className="du-btn"
      onClick={onClick}
      disabled={disabled}
      style={{
        height: 32, padding: '0 14px', borderRadius: 8, cursor: disabled ? 'default' : 'pointer',
        fontFamily: "'Formula1-Bold', sans-serif", fontSize: 12, letterSpacing: 0.2,
        border: primary ? '1px solid transparent' : '1px solid rgba(255,255,255,0.1)',
        background: primary ? '#E10600' : 'rgba(255,255,255,0.06)', color: '#fff',
        opacity: disabled ? 0.6 : 1,
      }}
    >
      {children}
    </button>
  );
}

function Spinner() {
  return <span className="du-spin" aria-hidden="true" />;
}

function DesktopUpdater() {
  const [view, setView] = useState<View>({ kind: 'hidden' });
  const [shown, setShown] = useState(false);
  const busy = useRef(false);

  const check = useCallback(async (manual: boolean) => {
    if (busy.current) return;
    if (manual) setView({ kind: 'checking' });
    try {
      const s = await desktopInvoke('update_status') as Status;
      if (s.building) { setView({ kind: 'building', line: 'Building the new version…' }); return; }
      if (s.ready) { setView({ kind: 'ready' }); return; }
      if (!s.configured) {
        if (manual) setView({ kind: 'info', title: 'Updates are off in this build', detail: 'Install the app with "npm run desktop:install" to turn them on.' });
        return;
      }
      if (!s.projectFound) {
        if (manual) setView({ kind: 'info', title: 'Project folder not found', detail: `Updates come from ${s.projectDir}. Move the project back there and reinstall the app.` });
        return;
      }
      if (s.error) { if (manual) setView({ kind: 'error', message: s.error }); return; }
      if (s.updateAvailable) { setView({ kind: 'available', status: s }); return; }
      if (manual) {
        const built = formatBuiltAt(s.builtAt);
        setView({ kind: 'info', title: "You're up to date", detail: built ? `This version was built ${built}.` : 'No changes in the project since this build.' });
      }
    } catch (err) {
      if (manual) setView({ kind: 'error', message: String(err) });
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => check(false), FIRST_CHECK_DELAY_MS);
    const unlisten = [
      listen('menu://check-updates', () => check(true)),
      listen<string>('updater://log', (e) => {
        const line = e.payload.trim();
        if (line && !line.startsWith('F1M_APP=')) setView((v) => (v.kind === 'building' ? { kind: 'building', line } : v));
      }),
      listen<{ ok: boolean; error: string | null }>('updater://done', (e) => {
        busy.current = false;
        setView(e.payload.ok ? { kind: 'ready' } : { kind: 'error', message: e.payload.error || 'The build failed.' });
      }),
    ];
    return () => { clearTimeout(timer); unlisten.forEach((p) => p.then((fn) => fn())); };
  }, [check]);

  // Enter animation: mount, then flip to shown on the next frame.
  useEffect(() => {
    if (view.kind === 'hidden') { setShown(false); return; }
    const id = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(id);
  }, [view.kind]);

  // "Up to date" and similar notes dismiss themselves.
  useEffect(() => {
    if (view.kind !== 'info') return;
    const t = setTimeout(() => setView({ kind: 'hidden' }), 6000);
    return () => clearTimeout(t);
  }, [view]);

  const startUpdate = async () => {
    busy.current = true;
    setView({ kind: 'building', line: 'Starting the build…' });
    try {
      await desktopInvoke('start_update');
    } catch (err) {
      busy.current = false;
      setView({ kind: 'error', message: String(err) });
    }
  };

  const restart = async () => {
    try {
      await saveBeforeRestart();
      await desktopInvoke('apply_update');
    } catch (err) {
      setView({ kind: 'error', message: String(err) });
    }
  };

  if (view.kind === 'hidden') return null;
  const dismiss = () => setView({ kind: 'hidden' });

  let title = '';
  let body: React.ReactNode = null;
  let actions: React.ReactNode = null;

  switch (view.kind) {
    case 'checking':
      title = 'Checking for updates';
      body = <Row><Spinner /> Looking for changes in the project…</Row>;
      break;
    case 'info':
      title = view.title;
      body = <p className="du-text">{view.detail}</p>;
      actions = <Button onClick={dismiss}>OK</Button>;
      break;
    case 'available': {
      const s = view.status;
      title = 'Update available';
      body = (
        <>
          <p className="du-text">{changeSummary(s)} since this build.</p>
          {s.newCommits.length > 0 && (
            <ul className="du-list">
              {s.newCommits.slice(0, 3).map((c, i) => <li key={i}>{c}</li>)}
              {s.newCommits.length > 3 && <li className="du-more">and {s.newCommits.length - 3} more</li>}
            </ul>
          )}
          <p className="du-hint">Building takes a minute or two. You can keep playing.</p>
        </>
      );
      actions = <><Button onClick={dismiss}>Later</Button><Button primary onClick={startUpdate}>Update</Button></>;
      break;
    }
    case 'building':
      title = 'Building update';
      body = (
        <>
          <Row><Spinner /> You can keep playing while it builds.</Row>
          <p className="du-log" title={view.line}>{view.line}</p>
        </>
      );
      break;
    case 'ready':
      title = 'Update ready';
      body = <p className="du-text">Your career is saved before the app restarts.</p>;
      actions = <><Button onClick={dismiss}>Later</Button><Button primary onClick={restart}>Restart now</Button></>;
      break;
    case 'error':
      title = 'Update failed';
      body = <pre className="du-error">{view.message}</pre>;
      actions = <><Button onClick={dismiss}>Dismiss</Button><Button primary onClick={() => check(true)}>Check again</Button></>;
      break;
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="no-drag"
      style={{
        position: 'fixed', right: 20, bottom: 20, zIndex: 2147483000, width: 340,
        background: 'rgba(17,17,19,0.96)', border: '1px solid rgba(255,255,255,0.08)', borderRadius: 14,
        boxShadow: '0 18px 50px rgba(0,0,0,0.45)', padding: 16, color: '#fff',
        backdropFilter: 'blur(18px)', WebkitBackdropFilter: 'blur(18px)',
        transform: shown ? 'translateY(0)' : 'translateY(12px)', opacity: shown ? 1 : 0,
        transition: `transform 240ms ${ease}, opacity 240ms ${ease}`,
      }}
    >
      <style>{CSS}</style>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
        <span style={{ width: 6, height: 6, borderRadius: 3, background: '#E10600' }} />
        <span style={{ fontFamily: "'Formula1-Bold', sans-serif", fontSize: 13 }}>{title}</span>
      </div>
      {body}
      {actions && <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>{actions}</div>}
    </div>
  );
}

function Row({ children }: { children: React.ReactNode }) {
  return <div className="du-text" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>{children}</div>;
}

const CSS = `
.du-text { font-family: 'Formula1-Regular', sans-serif; font-size: 12px; line-height: 1.5; color: rgba(255,255,255,0.72); margin: 0; }
.du-hint { font-family: 'Formula1-Regular', sans-serif; font-size: 11px; color: rgba(255,255,255,0.45); margin: 8px 0 0; }
.du-list { margin: 8px 0 0; padding-left: 16px; font-family: 'Formula1-Regular', sans-serif; font-size: 12px; color: rgba(255,255,255,0.85); line-height: 1.6; }
.du-list li { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.du-more { color: rgba(255,255,255,0.45); list-style: none; margin-left: -16px; }
.du-log { margin: 8px 0 0; font: 11px ui-monospace, SFMono-Regular, Menlo, monospace; color: rgba(255,255,255,0.45); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.du-error { margin: 0; max-height: 140px; overflow: auto; font: 11px ui-monospace, SFMono-Regular, Menlo, monospace; color: #ff8a85; white-space: pre-wrap; word-break: break-word; }
.du-btn { transition: transform 120ms ${ease}, background-color 150ms ${ease}; }
.du-btn:active:not(:disabled) { transform: scale(0.97); }
.du-spin { width: 12px; height: 12px; border-radius: 50%; border: 2px solid rgba(255,255,255,0.2); border-top-color: #fff; animation: du-spin 0.8s linear infinite; flex-shrink: 0; }
@keyframes du-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .du-spin { animation-duration: 2s; } }
`;

export function mountDesktopUpdater() {
  const host = document.createElement('div');
  host.id = 'desktop-updater';
  document.body.appendChild(host);
  createRoot(host).render(<DesktopUpdater />);
}
