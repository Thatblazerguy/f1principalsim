import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Pause, Play, FastForward, SkipForward, CloudRain, Sun, Thermometer, Gauge } from 'lucide-react';
import { getTrackPath } from '../../data/realTrackLayouts.js';
import { buildTrackGeometry } from '../drivers/trackGeometry.ts';
import { carCode, teamColor, fmtLap } from '../../utils/raceControlModel.js';
import './session.css';

export { carCode, teamColor, fmtLap };

const tyreKey = (c: string) => (c === 'Intermediate' ? 'inter' : String(c || '').toLowerCase());
/** Compound roundel with optional tyre age. */
export const TyreBadge = ({ compound, age }: { compound: string; age?: number }) => (
  <span className="rc-tyre" title={`${compound}${age != null ? `, ${Math.floor(age)} laps old` : ''}`}>
    <i className={`rc-tyre-dot is-${tyreKey(compound)}`}>{String(compound || '?').charAt(0)}</i>
    {age != null && <em>{Math.floor(age)}</em>}
  </span>
);

/* Shared pieces for the practice, qualifying and race session screens. */

export const fmtGap = (g: number | null | undefined, leader = 'Leader') => (g == null || !Number.isFinite(g) ? '–' : g === 0 ? leader : `+${g.toFixed(3)}`);
export const fmtSec = (v: number | null | undefined, d = 3) => (v == null || !Number.isFinite(v) ? '–' : v.toFixed(d));
export const fmtClockMin = (min: number) => {
  const s = Math.max(0, Math.round(min * 60));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
export const lastName = (n: string) => String(n || '').split(' ').slice(-1)[0];

/* ─── Playback clock ───────────────────────────────────────────────────── */

/**
 * Session clock in simulated minutes. `rate` = simulated minutes per real
 * second at 1×. The clock only advances while `playing`; it never runs past
 * `duration`.
 */
export function usePlayback(duration: number, { rate = 1, autoplay = true, start = 0 } = {}) {
  const [minute, setMinute] = useState(start);
  const [playing, setPlaying] = useState(autoplay);
  const [speed, setSpeed] = useState(1);
  const ref = useRef({ minute: start, playing: autoplay, speed: 1 });
  ref.current.playing = playing; ref.current.speed = speed;
  useEffect(() => {
    let raf = 0; let last = performance.now();
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const dt = Math.min(0.1, (now - last) / 1000); last = now;
      if (!ref.current.playing) return;
      const next = Math.min(duration, ref.current.minute + dt * rate * ref.current.speed);
      if (next !== ref.current.minute) { ref.current.minute = next; setMinute(next); }
      if (next >= duration) { ref.current.playing = false; setPlaying(false); }
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [duration, rate]);
  const seek = (m: number) => { const v = Math.max(0, Math.min(duration, m)); ref.current.minute = v; setMinute(v); };
  return { minute, playing, setPlaying, speed, setSpeed, seek, done: minute >= duration, toEnd: () => { seek(duration); setPlaying(false); } };
}

export function PlaybackBar({ clock, labels = ['1×', '2×', '4×', '8×'], speeds = [1, 2, 4, 8], onEnd, endLabel = 'Skip to end', disabled = false }: any) {
  return (
    <div className="ses-play" role="group" aria-label="Session playback">
      <button type="button" className="ses-iconbtn" onClick={() => clock.setPlaying(!clock.playing)} disabled={disabled || clock.done} aria-label={clock.playing ? 'Pause' : 'Play'}>
        {clock.playing ? <Pause size={15} strokeWidth={1.75} /> : <Play size={15} strokeWidth={1.75} />}
      </button>
      <div className="ses-seg" role="radiogroup" aria-label="Speed">
        {speeds.map((v: number, i: number) => (
          <button key={v} type="button" role="radio" aria-checked={clock.speed === v} className={`ses-seg-btn ${clock.speed === v ? 'is-on' : ''}`} onClick={() => clock.setSpeed(v)} disabled={disabled}>
            {i === speeds.length - 1 ? <FastForward size={12} strokeWidth={1.75} /> : null}{labels[i]}
          </button>
        ))}
      </div>
      <button type="button" className="ses-textbtn" onClick={onEnd || clock.toEnd} disabled={disabled || clock.done}>
        <SkipForward size={14} strokeWidth={1.75} />{endLabel}
      </button>
    </div>
  );
}

/* ─── Conditions strip ─────────────────────────────────────────────────── */

export function Conditions({ cond, grip }: { cond: any; grip?: number | null }) {
  if (!cond) return null;
  return (
    <dl className="ses-cond">
      <div><dt>{cond.isWet ? <CloudRain size={13} strokeWidth={1.6} /> : <Sun size={13} strokeWidth={1.6} />}Weather</dt><dd>{cond.label}</dd></div>
      <div><dt><Thermometer size={13} strokeWidth={1.6} />Air / track</dt><dd>{cond.air}° / {cond.track}°C</dd></div>
      {grip != null && <div><dt><Gauge size={13} strokeWidth={1.6} />Grip</dt><dd>{Math.round(grip * 100)}%<span className="ses-minibar"><i style={{ width: `${Math.round(((grip - 0.8) / 0.2) * 100)}%` }} /></span></dd></div>}
    </dl>
  );
}

/* ─── Circuit map with cars ────────────────────────────────────────────── */

export type TrackMarker = { id: string; code: string; t: number; color: string; isPlayer?: boolean; state?: 'flying' | 'out' | 'in' | 'pit' | 'run' | 'sc'; pos?: number; dim?: boolean };

/**
 * The circuit's real layout (data/realTrackLayouts.js) with each car drawn at
 * the lap fraction the session engine reports. Cars in the pit lane are drawn
 * on a short lane beside the start line. Sectors are equal thirds of the lap.
 */
export function SessionTrack({ round, markers = [], selected, onSelect, sector, neutral, height = 300, showLabels = 'player' }: {
  round: any; markers?: TrackMarker[]; selected?: string | null; onSelect?: (id: string) => void; sector?: number | null; neutral?: 'SC' | 'VSC' | null; height?: number; showLabels?: 'player' | 'all' | 'none';
}) {
  const geo = useMemo(() => buildTrackGeometry(getTrackPath(round.name)), [round.name]);
  if (!geo) return <div className="ses-track-empty">No layout for this circuit.</div>;
  const pad = 36;
  const vb = `${geo.bbox.x - pad} ${geo.bbox.y - pad} ${geo.bbox.w + pad * 2} ${geo.bbox.h + pad * 2}`;
  const scale = Math.max(geo.bbox.w, geo.bbox.h) / 420;
  const r = 6.5 * scale;
  const start = geo.sample(0); const after = geo.sample(0.01);
  const ang = Math.atan2(after[1] - start[1], after[0] - start[0]);
  const nx = -Math.sin(ang); const ny = Math.cos(ang);
  const pitAt = (i: number) => [start[0] + nx * 16 * scale + Math.cos(ang) * (i - 3) * r * 2.3, start[1] + ny * 16 * scale + Math.sin(ang) * (i - 3) * r * 2.3];
  let pitIdx = 0;
  const sorted = [...markers].sort((a, b) => Number(a.isPlayer) - Number(b.isPlayer) || Number(a.id === selected) - Number(b.id === selected));
  return (
    <svg className={`ses-track ${neutral ? `is-${neutral.toLowerCase()}` : ''}`} viewBox={vb} style={{ height }} role="img" aria-label={`${round.circuit} map with ${markers.length} cars`}>
      <path d={geo.d} className="ses-track-base" strokeWidth={10 * scale} />
      {geo.sectors.map((s, i) => (
        <path key={s.id} d={s.d} className={`ses-track-sector s${i + 1} ${sector === i ? 'is-on' : ''}`} strokeWidth={3.2 * scale} />
      ))}
      {geo.drs && <path d={geo.drs.d} className="ses-track-drs" strokeWidth={1.5 * scale} />}
      <line x1={start[0] - nx * 9 * scale} y1={start[1] - ny * 9 * scale} x2={start[0] + nx * 9 * scale} y2={start[1] + ny * 9 * scale} className="ses-track-line" strokeWidth={2.2 * scale} />
      {geo.sectors.map((s, i) => (
        <text key={`l${s.id}`} x={s.mid[0]} y={s.mid[1]} dy={-14 * scale} className="ses-track-slabel" fontSize={10 * scale}>S{i + 1}</text>
      ))}
      {sorted.map((m) => {
        const p = m.state === 'pit' ? pitAt(pitIdx++) : geo.sample(m.t);
        const on = selected === m.id;
        const label = showLabels === 'all' || (showLabels === 'player' && (m.isPlayer || on));
        return (
          <g key={m.id} transform={`translate(${p[0].toFixed(1)} ${p[1].toFixed(1)})`} className={`ses-car is-${m.state || 'run'} ${m.isPlayer ? 'is-player' : ''} ${on ? 'is-sel' : ''} ${m.dim ? 'is-dim' : ''}`}
            onClick={onSelect ? () => onSelect(m.id) : undefined} style={{ cursor: onSelect ? 'pointer' : undefined }}>
            <title>{`${m.code}${m.pos ? ` P${m.pos}` : ''} · ${m.state === 'pit' ? 'Pit lane' : m.state === 'out' ? 'Out lap' : m.state === 'in' ? 'In lap' : m.state === 'flying' ? 'Flying lap' : 'On track'}`}</title>
            <circle r={(m.isPlayer || on ? 1.3 : 1) * r} fill={m.color} stroke={m.isPlayer ? 'var(--hub-t1)' : 'rgba(0,0,0,0.6)'} strokeWidth={(m.isPlayer ? 1.6 : 0.8) * scale} strokeDasharray={m.state === 'out' || m.state === 'in' ? `${2 * scale} ${1.5 * scale}` : undefined} />
            {label && <text y={-r * 1.9} className="ses-car-label" fontSize={9.5 * scale}>{m.code}</text>}
          </g>
        );
      })}
    </svg>
  );
}

/* ─── Line chart ───────────────────────────────────────────────────────── */

export type Series = { id: string; label: string; color: string; points: [number, number][]; width?: number; dashed?: boolean; emphasis?: boolean; markers?: { x: number; label: string }[] };

/**
 * Small interactive SVG line chart: hover shows every series' value at that x.
 * `invert` puts low values at the top (race positions).
 */
export function LineChart({ series, height = 200, invert = false, yLabel = '', xLabel = 'Lap', yFormat = (v: number) => v.toFixed(1), yDomain, xDomain, bands = [] as { from: number; to: number; label: string; tone?: string }[] }: {
  series: Series[]; height?: number; invert?: boolean; yLabel?: string; xLabel?: string; yFormat?: (v: number) => string; yDomain?: [number, number]; xDomain?: [number, number]; bands?: { from: number; to: number; label: string; tone?: string }[];
}) {
  const [hx, setHx] = useState<number | null>(null);
  const W = 640; const H = height; const L = 40; const R = 12; const T = 10; const B = 24;
  const all = series.flatMap((s) => s.points);
  if (!all.length) return <div className="ses-chart-empty">No data yet.</div>;
  const xs = all.map((p) => p[0]); const ys = all.map((p) => p[1]).filter(Number.isFinite);
  const [x0, x1] = xDomain || [Math.min(...xs), Math.max(...xs, Math.min(...xs) + 1)];
  let [y0, y1] = yDomain || [Math.min(...ys), Math.max(...ys)];
  if (y0 === y1) { y0 -= 1; y1 += 1; }
  const sx = (x: number) => L + ((x - x0) / (x1 - x0 || 1)) * (W - L - R);
  const sy = (y: number) => (invert ? T + ((y - y0) / (y1 - y0)) * (H - T - B) : H - B - ((y - y0) / (y1 - y0)) * (H - T - B));
  const ticks = 4;
  const yt = Array.from({ length: ticks + 1 }, (_, i) => y0 + ((y1 - y0) * i) / ticks);
  const xt = Array.from({ length: 6 }, (_, i) => Math.round(x0 + ((x1 - x0) * i) / 5));
  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * W;
    const x = x0 + ((px - L) / (W - L - R)) * (x1 - x0);
    setHx(Math.max(x0, Math.min(x1, Math.round(x))));
  };
  const hoverVals = hx == null ? [] : series.map((s) => {
    const p = s.points.reduce<[number, number] | null>((b, q) => (!b || Math.abs(q[0] - hx) < Math.abs(b[0] - hx) ? q : b), null);
    return p && Math.abs(p[0] - hx) <= 1 ? { s, v: p[1] } : null;
  }).filter(Boolean) as { s: Series; v: number }[];
  return (
    <div className="ses-chart">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ height }} onPointerMove={onMove} onPointerLeave={() => setHx(null)} role="img" aria-label={`${yLabel} by ${xLabel}`}>
        {bands.map((b, i) => (
          <rect key={i} x={sx(b.from)} y={T} width={Math.max(1, sx(b.to) - sx(b.from))} height={H - T - B} className={`ses-band is-${b.tone || 'sc'}`}><title>{b.label}</title></rect>
        ))}
        {yt.map((v, i) => (
          <g key={i}><line x1={L} x2={W - R} y1={sy(v)} y2={sy(v)} className="ses-grid" /><text x={L - 6} y={sy(v)} dy="0.32em" className="ses-axis" textAnchor="end">{yFormat(v)}</text></g>
        ))}
        {xt.map((v, i) => <text key={i} x={sx(v)} y={H - 6} className="ses-axis" textAnchor="middle">{v}</text>)}
        {series.filter((s) => !s.emphasis).concat(series.filter((s) => s.emphasis)).map((s) => (
          <g key={s.id}>
            <polyline points={s.points.filter((p) => Number.isFinite(p[1])).map((p) => `${sx(p[0]).toFixed(1)},${sy(p[1]).toFixed(1)}`).join(' ')} fill="none" stroke={s.color} strokeWidth={s.width ?? (s.emphasis ? 2.2 : 1.1)} strokeOpacity={s.emphasis ? 1 : 0.45} strokeDasharray={s.dashed ? '4 3' : undefined} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
            {(s.markers || []).map((m, i) => {
              const p = s.points.find((q) => q[0] === m.x);
              return p ? <circle key={i} cx={sx(p[0])} cy={sy(p[1])} r={3.2} fill="var(--hub-surf)" stroke={s.color} strokeWidth={1.6} vectorEffect="non-scaling-stroke"><title>{m.label}</title></circle> : null;
            })}
          </g>
        ))}
        {hx != null && <line x1={sx(hx)} x2={sx(hx)} y1={T} y2={H - B} className="ses-cross" />}
      </svg>
      {hx != null && hoverVals.length > 0 && (
        <div className="ses-chart-tip" style={{ left: `${(sx(hx) / W) * 100}%` }}>
          <strong>{xLabel} {hx}</strong>
          {hoverVals.filter((h) => h.s.emphasis || hoverVals.length <= 6).slice(0, 8).map((h) => (
            <span key={h.s.id}><i style={{ background: h.s.color }} />{h.s.label}<b>{yFormat(h.v)}</b></span>
          ))}
        </div>
      )}
    </div>
  );
}

/* ─── Small parts ──────────────────────────────────────────────────────── */

export function TeamStripe({ color }: { color: string }) {
  return <span className="ses-stripe" style={{ background: color }} aria-hidden="true" />;
}

export function Panel({ title, code, aside, children, className = '' }: any) {
  return (
    <section className={`ses-panel ${className}`}>
      {(title || aside) && (
        <header className="ses-panel-head">
          <h3>{code && <span className="ses-code">{code}</span>}{title}</h3>
          {aside}
        </header>
      )}
      {children}
    </section>
  );
}

export function Meter({ value, tone = '', label }: { value: number; tone?: string; label?: string }) {
  return <span className={`ses-meter ${tone}`} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value)} aria-label={label}><i style={{ width: `${Math.max(0, Math.min(100, value))}%` }} /></span>;
}

/** Centre-zero gauge, value in -1..1. */
export function Balance({ value, left, right }: { value: number; left: string; right: string }) {
  const x = 50 + Math.max(-1, Math.min(1, value)) * 50;
  return (
    <div className="ses-balance" role="img" aria-label={`${value < 0 ? left : right} ${Math.round(Math.abs(value) * 100)}%`}>
      <div className="ses-balance-track"><i className="ses-balance-mid" /><i className="ses-balance-dot" style={{ left: `${x}%` }} /></div>
      <div className="ses-balance-ends"><span>{left}</span><span>{right}</span></div>
    </div>
  );
}

export const COMPOUND_COLOR: Record<string, string> = { Soft: 'var(--ses-soft)', Medium: 'var(--ses-medium)', Hard: 'var(--ses-hard)', Intermediate: 'var(--ses-inter)', Wet: 'var(--ses-wet)' };
