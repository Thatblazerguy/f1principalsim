import React from 'react';
import { inkOn, mix } from '../../utils/teamBranding.js';
import { sponsorLogo } from '../../utils/sponsorLogo.js';
import { LogoInkContext } from './identityParts.tsx';

/*
 * Team kit drawn from the team's colours. Every garment takes the same
 * inputs: the palette, sponsor names per kit zone (chest, sleeves, back,
 * trousers) from the placement system, and the team monogram. Nothing here is
 * a static image, so changing colours or sponsors redraws the kit.
 */

export type Palette = { primary: string; secondary: string; accent: string; tertiary: string };
export type KitLogos = { chest: string | null; sleeves: string[]; back: string | null; trousers: string | null };
type Props = { b: Palette; logos: KitLogos; mono: string; driver?: { name: string; number?: number | string } | null; teamName?: string };

const FONT = "'Formula1-Bold', sans-serif";
const WIDE = "'Formula1-Wide', sans-serif";

/**
 * A sponsor's mark. Brands with a Simple Icons logo show the logo alone,
 * scaled to fill the space; others are a name that shrinks to fit. The
 * team's chosen logo colour (LogoInkContext) wins over the default ink.
 * `plain` is for driver names, numbers and the team name: never a logo.
 */
function Word({ x, y, w, text, fill, size = 12, rotate = 0, wide = false, plain = false }: { x: number; y: number; w: number; text: string | null; fill: string; size?: number; rotate?: number; wide?: boolean; plain?: boolean }) {
  const pick = React.useContext(LogoInkContext);
  if (!text) return null;
  const t = text.toUpperCase();
  const transform = rotate ? `rotate(${rotate} ${x} ${y})` : undefined;
  const ink = (!plain && pick?.(text)) || fill;
  const logo = plain ? null : sponsorLogo(text);
  if (logo) {
    const [x0, y0, x1, y1] = logo.box || [0, 0, 24, 24];
    const bw = Math.max(0.5, x1 - x0), bh = Math.max(0.5, y1 - y0);
    const k = Math.min((w * 0.95) / bw, (size * 2.2) / bh);
    const tx = x - ((x0 + x1) / 2) * k, ty = y - ((y0 + y1) / 2) * k;
    return <g transform={transform}><path d={logo.path} fill={ink} transform={`translate(${tx} ${ty}) scale(${k})`} /></g>;
  }
  const fs = Math.min(size, w / Math.max(1, t.length * (wide ? 0.78 : 0.62)));
  return (
    <text x={x} y={y} transform={transform} textAnchor="middle" dominantBaseline="middle"
      fill={ink} style={{ fontFamily: wide ? WIDE : FONT, fontSize: fs, letterSpacing: '0.02em' }}>{t}</text>
  );
}

function Badge({ x, y, r, b, mono }: { x: number; y: number; r: number; b: Palette; mono: string }) {
  return (
    <g>
      <circle cx={x} cy={y} r={r} fill={b.secondary} stroke={b.accent} strokeWidth={1} />
      <text x={x} y={y + 0.5} textAnchor="middle" dominantBaseline="middle" fill={inkOn(b.secondary)} style={{ fontFamily: WIDE, fontSize: r * 0.85, fontStyle: 'italic' }}>{mono.slice(0, 2)}</text>
    </g>
  );
}

/** Soft cloth shading clipped to a silhouette. */
function Shade({ id, d }: { id: string; d: string }) {
  return (
    <>
      <defs>
        <linearGradient id={`${id}-sh`} x1="0" x2="1" y1="0" y2="0">
          <stop offset="0" stopColor="#000" stopOpacity=".32" /><stop offset=".22" stopColor="#000" stopOpacity="0" />
          <stop offset=".55" stopColor="#fff" stopOpacity=".07" /><stop offset=".8" stopColor="#000" stopOpacity="0" /><stop offset="1" stopColor="#000" stopOpacity=".34" />
        </linearGradient>
      </defs>
      <path d={d} fill={`url(#${id}-sh)`} />
      <path d={d} fill="none" stroke="rgba(0,0,0,.35)" strokeWidth="1" />
    </>
  );
}

const ink = (c: string) => inkOn(c);

// ─── Race suit ──────────────────────────────────────────────────────────────
const SUIT = 'M78 34 C90 28 130 28 142 34 L172 46 L186 132 L168 136 L156 80 L152 140 L156 288 L122 288 L110 170 L98 288 L64 288 L68 140 L64 80 L52 136 L34 132 L48 46 Z';

export function RaceSuit({ b, logos, mono, driver, crew = false, id = 'suit' }: Props & { crew?: boolean; id?: string }) {
  const legs = crew ? b.tertiary : b.primary;
  const lastName = driver?.name ? driver.name.split(' ').slice(-1)[0] : crew ? 'CREW' : '';
  return (
    <svg viewBox="0 0 220 300" className="kit-svg" role="img" aria-label={crew ? 'Pit crew uniform' : 'Driver race suit'}>
      <defs><clipPath id={`${id}-c`}><path d={SUIT} /></clipPath></defs>
      <path d={SUIT} fill={b.primary} />
      <g clipPath={`url(#${id}-c)`}>
        {crew && <path d="M60 146 H160 V300 H60 Z" fill={legs} />}
        <path d="M64 80 L80 86 L78 150 L84 300 L58 300 L66 140 Z" fill={b.secondary} />
        <path d="M156 80 L140 86 L142 150 L136 300 L162 300 L154 140 Z" fill={b.secondary} />
        <path d="M40 40 L78 30 C90 24 130 24 142 30 L180 40 L176 62 C140 52 80 52 44 62 Z" fill={b.secondary} />
        <path d="M44 62 C80 52 140 52 176 62 L176 65 C140 55 80 55 44 65 Z" fill={b.accent} />
        <path d="M44 50 L50 52 L38 132 L32 130 Z" fill={b.accent} /><path d="M176 50 L170 52 L182 132 L188 130 Z" fill={b.accent} />
        <rect x="60" y="134" width="100" height="13" fill={b.tertiary} />
        <path d="M30 124 L56 128 L54 140 L28 136 Z M190 124 L164 128 L166 140 L192 136 Z" fill={b.tertiary} />
        <rect x="56" y="276" width="46" height="16" fill={mix(b.tertiary, '#000000', 0.3)} /><rect x="118" y="276" width="46" height="16" fill={mix(b.tertiary, '#000000', 0.3)} />
      </g>
      <path d="M86 31 C96 27 124 27 134 31 L132 38 C120 35 100 35 88 38 Z" fill={b.accent} />
      <line x1="110" y1="38" x2="110" y2="134" stroke="rgba(0,0,0,.35)" strokeWidth="1.2" />
      <Shade id={id} d={SUIT} />
      <Badge x={88} y={74} r={8} b={b} mono={mono} />
      {driver?.number != null && <Word x={134} y={74} w={22} text={String(driver.number)} fill={ink(b.primary)} size={13} wide plain />}
      <Word x={110} y={104} w={78} text={logos.chest} fill={ink(b.primary)} size={14} />
      <Word x={110} y={141} w={86} text={lastName} fill={ink(b.tertiary)} size={8.5} wide plain />
      <Word x={42} y={94} w={48} text={logos.sleeves[0] || null} fill={ink(b.primary)} size={8} rotate={-81} />
      <Word x={178} y={94} w={48} text={logos.sleeves[1] || logos.sleeves[0] || null} fill={ink(b.primary)} size={8} rotate={81} />
      <Word x={73} y={214} w={70} text={logos.trousers} fill={ink(b.secondary)} size={8} rotate={-88} />
    </svg>
  );
}

// ─── Polo / tee ─────────────────────────────────────────────────────────────
const TOP = 'M80 30 C92 24 128 24 140 30 L176 44 L196 92 L168 102 L160 80 L160 206 L60 206 L60 80 L52 102 L24 92 L44 44 Z';

export function Polo({ b, logos, mono, id = 'polo' }: Props & { id?: string }) {
  return (
    <svg viewBox="0 0 220 220" className="kit-svg" role="img" aria-label="Team polo shirt">
      <defs><clipPath id={`${id}-c`}><path d={TOP} /></clipPath></defs>
      <path d={TOP} fill={b.primary} />
      <g clipPath={`url(#${id}-c)`}>
        <path d="M40 160 L200 118 L200 140 L40 182 Z" fill={b.secondary} />
        <path d="M40 186 L200 144 L200 148 L40 190 Z" fill={b.accent} />
        <path d="M22 84 L56 96 L52 106 L20 94 Z M198 84 L164 96 L168 106 L200 94 Z" fill={b.secondary} />
      </g>
      <path d="M84 28 L110 48 L98 62 Z M136 28 L110 48 L122 62 Z" fill={b.secondary} stroke="rgba(0,0,0,.3)" strokeWidth=".8" />
      <line x1="110" y1="48" x2="110" y2="92" stroke={b.accent} strokeWidth="2" />
      {[60, 72, 84].map(y => <circle key={y} cx="110" cy={y} r="1.6" fill={b.accent} />)}
      <Shade id={id} d={TOP} />
      <Badge x={84} y={80} r={9} b={b} mono={mono} />
      <Word x={136} y={82} w={40} text={logos.chest} fill={ink(b.primary)} size={9} />
      <Word x={40} y={70} w={30} text={logos.sleeves[0] || null} fill={ink(b.primary)} size={6.5} rotate={22} />
      <Word x={180} y={70} w={30} text={logos.sleeves[1] || logos.sleeves[0] || null} fill={ink(b.primary)} size={6.5} rotate={-22} />
    </svg>
  );
}

export function TeeBack({ b, logos, teamName, driver, id = 'tee' }: Props & { id?: string }) {
  return (
    <svg viewBox="0 0 220 220" className="kit-svg" role="img" aria-label="Team T-shirt, back">
      <defs><clipPath id={`${id}-c`}><path d={TOP} /></clipPath></defs>
      <path d={TOP} fill={b.secondary} />
      <g clipPath={`url(#${id}-c)`}>
        <path d="M40 34 H180 V52 H40 Z" fill={b.primary} />
        <path d="M40 52 H180 V55 H40 Z" fill={b.accent} />
        <path d="M22 84 L56 96 L52 106 L20 94 Z M198 84 L164 96 L168 106 L200 94 Z" fill={b.primary} />
      </g>
      <path d="M86 30 C96 36 124 36 134 30" fill="none" stroke={b.accent} strokeWidth="3" />
      <Shade id={id} d={TOP} />
      <Word x={110} y={88} w={86} text={logos.back} fill={ink(b.secondary)} size={16} />
      <Word x={110} y={128} w={90} text={driver?.name ? driver.name.split(' ').slice(-1)[0] : teamName || ''} fill={ink(b.secondary)} size={11} wide plain />
      {driver?.number != null && <Word x={110} y={164} w={60} text={String(driver.number)} fill={b.primary === b.secondary ? ink(b.secondary) : b.primary} size={34} wide plain />}
    </svg>
  );
}

// ─── Jacket ─────────────────────────────────────────────────────────────────
const JACKET = 'M80 28 C92 22 128 22 140 28 L176 42 L198 150 L176 156 L160 84 L162 212 L58 212 L60 84 L44 156 L22 150 L44 42 Z';

export function Jacket({ b, logos, mono, id = 'jacket' }: Props & { id?: string }) {
  const body = mix(b.tertiary, b.primary, 0.25);
  return (
    <svg viewBox="0 0 220 220" className="kit-svg" role="img" aria-label="Team jacket">
      <defs><clipPath id={`${id}-c`}><path d={JACKET} /></clipPath></defs>
      <path d={JACKET} fill={body} />
      <g clipPath={`url(#${id}-c)`}>
        <path d="M30 36 L80 22 C92 16 128 16 140 22 L190 36 L186 72 C140 60 80 60 34 72 Z" fill={b.primary} />
        <path d="M34 72 C80 60 140 60 186 72 L186 76 C140 64 80 64 34 76 Z" fill={b.accent} />
        <path d="M20 140 L46 146 L44 160 L18 154 Z M200 140 L174 146 L176 160 L202 154 Z" fill={b.secondary} />
        <rect x="56" y="200" width="108" height="14" fill={b.secondary} />
        <path d="M60 110 L64 108 L64 200 L60 200 Z M160 110 L156 108 L156 200 L160 200 Z" fill={b.primary} />
      </g>
      <path d="M90 26 C98 20 122 20 130 26 L128 34 C118 30 102 30 92 34 Z" fill={b.secondary} />
      <line x1="110" y1="32" x2="110" y2="212" stroke={b.accent} strokeWidth="1.6" />
      <Shade id={id} d={JACKET} />
      <Badge x={88} y={92} r={9} b={b} mono={mono} />
      <Word x={134} y={94} w={40} text={logos.chest} fill={ink(body)} size={9} />
      <Word x={50} y={108} w={44} text={logos.sleeves[0] || null} fill={ink(body)} size={7} rotate={-76} />
      <Word x={170} y={108} w={44} text={logos.sleeves[1] || logos.sleeves[0] || null} fill={ink(body)} size={7} rotate={76} />
    </svg>
  );
}

// ─── Team principal: shirt and gilet ────────────────────────────────────────
export function PrincipalAttire({ b, logos, mono, id = 'tp' }: Props & { id?: string }) {
  const gilet = mix(b.tertiary, '#000000', 0.35);
  const vest = 'M78 40 L104 64 L104 206 L62 206 L62 86 Z M142 40 L116 64 L116 206 L158 206 L158 86 Z';
  return (
    <svg viewBox="0 0 220 220" className="kit-svg" role="img" aria-label="Team principal attire">
      <defs><clipPath id={`${id}-c`}><path d={JACKET} /></clipPath></defs>
      <path d={JACKET} fill={b.primary} />
      <g clipPath={`url(#${id}-c)`}>
        <path d="M30 36 L80 22 C92 16 128 16 140 22 L190 36 L186 58 C140 48 80 48 34 58 Z" fill={b.secondary} />
        <path d="M20 140 L46 146 L44 160 L18 154 Z M200 140 L174 146 L176 160 L202 154 Z" fill={b.secondary} />
      </g>
      <path d="M90 26 L110 46 L130 26 L126 22 L110 36 L94 22 Z" fill={b.secondary} />
      <path d={vest} fill={gilet} stroke="rgba(255,255,255,.08)" />
      <path d="M62 120 H104 M116 120 H158" stroke={b.accent} strokeWidth="1.4" />
      <line x1="110" y1="46" x2="110" y2="206" stroke="rgba(0,0,0,.3)" strokeWidth="1" />
      <Shade id={id} d={JACKET} />
      <Badge x={84} y={98} r={8} b={b} mono={mono} />
      <Word x={137} y={99} w={34} text={logos.chest} fill={ink(gilet)} size={7.5} />
      <Word x={50} y={108} w={44} text={logos.sleeves[0] || null} fill={ink(b.primary)} size={7} rotate={-76} />
    </svg>
  );
}

// ─── Helmet and cap ─────────────────────────────────────────────────────────
const HELMET = 'M30 112 C28 54 78 20 132 22 C182 24 204 62 198 102 L192 120 L124 124 L120 106 L64 106 L60 128 L36 128 Z';

export function Helmet({ b, driver, mono, id = 'helmet' }: { b: Palette; driver?: { name: string; number?: number | string } | null; mono: string; id?: string }) {
  return (
    <svg viewBox="0 0 220 150" className="kit-svg" role="img" aria-label="Driver helmet">
      <defs>
        <clipPath id={`${id}-c`}><path d={HELMET} /></clipPath>
        <linearGradient id={`${id}-v`} x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="#3a4250" /><stop offset="1" stopColor="#07080b" /></linearGradient>
      </defs>
      <path d={HELMET} fill={b.primary} />
      <g clipPath={`url(#${id}-c)`}>
        <path d="M20 70 C70 30 150 24 220 46 L220 60 C150 40 70 44 20 86 Z" fill={b.secondary} />
        <path d="M20 88 C70 46 150 42 220 62 L220 66 C150 46 70 50 20 92 Z" fill={b.accent} />
        <path d="M20 110 H220 V140 H20 Z" fill={b.tertiary} />
      </g>
      <path d="M120 62 C150 56 184 62 197 78 L196 100 L124 102 Z" fill={`url(#${id}-v)`} />
      <path d="M126 66 C150 62 176 66 190 76" stroke="rgba(255,255,255,.35)" strokeWidth="2" fill="none" />
      <path d={HELMET} fill="none" stroke="rgba(0,0,0,.4)" />
      <path d="M40 40 C70 26 110 22 140 26" stroke="rgba(255,255,255,.3)" strokeWidth="3" fill="none" strokeLinecap="round" />
      {driver?.number != null && <Word x={80} y={78} w={40} text={String(driver.number)} fill={inkOn(b.primary)} size={22} wide plain />}
      <Word x={92} y={116} w={60} text={driver?.name ? driver.name.split(' ').slice(-1)[0] : mono} fill={inkOn(b.tertiary)} size={8} wide plain />
    </svg>
  );
}

export function Cap({ b, mono, logos, id = 'cap' }: { b: Palette; mono: string; logos: KitLogos; id?: string }) {
  const dome = 'M40 110 C40 50 80 26 120 26 C164 26 196 56 196 110 Z';
  return (
    <svg viewBox="0 0 220 150" className="kit-svg" role="img" aria-label="Team cap">
      <defs><clipPath id={`${id}-c`}><path d={dome} /></clipPath></defs>
      <path d={dome} fill={b.primary} />
      <g clipPath={`url(#${id}-c)`}>
        <path d="M110 20 L130 20 L150 120 L120 120 Z" fill={b.secondary} />
        <path d="M40 98 H200 V104 H40 Z" fill={b.accent} />
      </g>
      <path d="M8 112 C40 100 120 100 200 110 L196 122 C120 116 50 118 12 126 Z" fill={b.secondary} stroke="rgba(0,0,0,.35)" />
      <circle cx="120" cy="28" r="4" fill={b.secondary} />
      <path d={dome} fill="none" stroke="rgba(0,0,0,.35)" />
      <text x="96" y="72" textAnchor="middle" dominantBaseline="middle" fill={inkOn(b.primary)} style={{ fontFamily: WIDE, fontSize: 20, fontStyle: 'italic' }}>{mono.slice(0, 3)}</text>
      <Word x={168} y={78} w={40} text={logos.chest} fill={inkOn(b.primary)} size={7} />
    </svg>
  );
}

// ─── Garage and transporter ─────────────────────────────────────────────────
export function GarageWall({ b, names, teamName, mono, hq }: { b: Palette; names: string[]; teamName: string; mono: string; hq: string | null }) {
  const panels = [names[0] || hq || teamName, names[1] || null, names[2] || null];
  return (
    <svg viewBox="0 0 600 170" className="kit-svg is-wide" role="img" aria-label="Garage back wall">
      <rect width="600" height="170" fill={mix(b.tertiary, '#000000', 0.55)} />
      <rect y="0" width="600" height="18" fill={b.primary} />
      <rect y="18" width="600" height="3" fill={b.accent} />
      {[0, 1, 2].map(i => (
        <g key={i} transform={`translate(${20 + i * 192} 36)`}>
          <rect width="176" height="100" rx="3" fill={i === 1 ? b.primary : mix(b.primary, '#000000', 0.25)} stroke="rgba(255,255,255,.06)" />
          <rect y="84" width="176" height="16" fill={b.secondary} />
          <Word x={88} y={46} w={150} text={panels[i] || (i === 1 ? teamName : null)} fill={inkOn(i === 1 ? b.primary : mix(b.primary, '#000000', 0.25))} size={18} wide={i === 1 && !panels[i]} />
          {i === 1 && panels[1] && <Word x={88} y={70} w={120} text={teamName} fill={inkOn(b.primary)} size={8} wide plain />}
        </g>
      ))}
      <rect y="146" width="600" height="24" fill="#0c0c0e" />
      {Array.from({ length: 12 }, (_, i) => <rect key={i} x={i * 50 + 10} y="156" width="30" height="4" fill={b.accent} opacity=".5" />)}
      <text x="584" y="12" textAnchor="end" dominantBaseline="middle" fill={inkOn(b.primary)} style={{ fontFamily: WIDE, fontSize: 10, fontStyle: 'italic' }}>{mono}</text>
    </svg>
  );
}

export function Transporter({ b, names, teamName }: { b: Palette; names: string[]; teamName: string }) {
  return (
    <svg viewBox="0 0 600 170" className="kit-svg is-wide" role="img" aria-label="Team transporter">
      <defs><linearGradient id="tr-g" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="#fff" stopOpacity=".12" /><stop offset="1" stopColor="#000" stopOpacity=".2" /></linearGradient></defs>
      <rect x="20" y="20" width="440" height="110" rx="4" fill={b.primary} />
      <path d="M20 96 L460 60 L460 84 L20 120 Z" fill={b.secondary} />
      <path d="M20 122 L460 86 L460 90 L20 126 Z" fill={b.accent} />
      <rect x="20" y="20" width="440" height="110" rx="4" fill="url(#tr-g)" />
      <Word x={240} y={52} w={360} text={teamName} fill={inkOn(b.primary)} size={26} wide plain />
      <Word x={160} y={84} w={200} text={names[0] || null} fill={inkOn(b.primary)} size={14} />
      <Word x={360} y={104} w={150} text={names[1] || null} fill={inkOn(b.secondary)} size={11} />
      <path d="M468 52 H540 L578 92 V130 H468 Z" fill={mix(b.primary, '#000000', 0.2)} />
      <path d="M478 60 H534 L562 92 H478 Z" fill="#0c1016" />
      {[90, 150, 400, 440, 520].map(x => <g key={x}><circle cx={x} cy="140" r="17" fill="#111" /><circle cx={x} cy="140" r="7" fill="#555" /></g>)}
    </svg>
  );
}
