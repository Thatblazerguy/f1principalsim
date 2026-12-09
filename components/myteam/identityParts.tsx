import React from 'react';
import { findSponsor } from '../../data/sponsors.js';
import { inkOn, mix, placementNames, resolveLogoColor } from '../../utils/teamBranding.js';
import { sponsorLogo, sponsorIdFor } from '../../utils/sponsorLogo.js';
import type { ZoneName } from '../commercial/LiveryStudio.tsx';

/*
 * Shared identity pieces: sponsor marks, the team crest and helpers that turn
 * the placement system into names for the car, kit and garage.
 *
 * Real companies use their published mark from Simple Icons (single colour,
 * on the brand's own colour) when the set has one, otherwise plain initials
 * in the game's typeface. Nothing is redrawn or imitated. Fictional sponsors
 * have their own original marks (a simple glyph in their brand colours).
 */

export const CAR_ZONES = ['engineCover', 'sidepods', 'rearWing', 'nose', 'frontWing', 'halo'] as const;
/** Where a not-yet-signed offer is previewed on the car. */
export const PREVIEW_ZONE: Record<string, string> = { title: 'engineCover', principal: 'sidepods', official: 'nose', technical: 'frontWing', associate: 'halo' };

export function carNamesFor(team: any, preview?: { tier: string; name: string } | null): Record<string, ZoneName | null> {
  const n = placementNames(team) as Record<string, { name: string }[]>;
  const out: Record<string, ZoneName | null> = {};
  const b = team?.branding;
  const mark = (idOrName: string, preview = false): ZoneName => {
    const id = sponsorIdFor(idOrName);
    const logo = sponsorLogo(id || idOrName);
    return { text: findSponsor(id)?.name || idOrName, preview, logo: logo?.path, box: logo?.box, color: preview ? null : resolveLogoColor(b, id, logo?.hex) };
  };
  for (const z of CAR_ZONES) out[z] = n[z]?.[0] ? mark((n[z][0] as any).sponsorId || n[z][0].name) : null;
  if (preview) out[PREVIEW_ZONE[preview.tier] || 'halo'] = mark((preview as any).id || preview.name, true);
  return out;
}

export function kitNamesFor(team: any) {
  const n = placementNames(team) as Record<string, { name: string }[]>;
  return {
    chest: n.chest?.[0]?.name || null,
    sleeves: (n.sleeves || []).map(e => e.name),
    back: n.back?.[0]?.name || null,
    trousers: n.trousers?.[0]?.name || null,
  };
}

export function envNamesFor(team: any) {
  const n = placementNames(team) as Record<string, { name: string }[]>;
  return { garage: (n.garage || []).map(e => e.name), hq: n.hq?.[0]?.name || null, transport: (n.transport || []).map(e => e.name) };
}

// ─── Logo colours on kit and environment ───────────────────────────────────
/** Lets the kit figures colour each sponsor's mark as the team set it (null = auto contrast). */
export const LogoInkContext = React.createContext<((name: string) => string | null) | null>(null);

export function LogoInkProvider({ branding, children }: { branding: any; children: React.ReactNode }) {
  const pick = React.useCallback((name: string) => {
    const id = sponsorIdFor(name);
    return id ? resolveLogoColor(branding, id, sponsorLogo(id)?.hex) : null;
  }, [branding]);
  return <LogoInkContext.Provider value={pick}>{children}</LogoInkContext.Provider>;
}

// ─── Sponsor marks ──────────────────────────────────────────────────────────
const GLYPHS: Record<string, React.ReactNode> = {
  chevron: <path d="M4 17 L12 7 L20 17 L16 17 L12 12 L8 17 Z" />,
  ring: <circle cx="12" cy="12" r="6.5" fill="none" strokeWidth="3.2" stroke="currentColor" />,
  bolt: <path d="M13.5 2.5 L5 14 H11 L10 21.5 L19 9 H13 Z" />,
  wave: <path d="M3 15 Q7.5 7 12 15 T21 15" fill="none" strokeWidth="3.2" stroke="currentColor" strokeLinecap="round" />,
  diamond: <><path d="M12 3 L20 12 L12 21 L4 12 Z" /><path d="M12 8 L16 12 L12 16 L8 12 Z" fill="var(--sm-bg)" /></>,
  grid: <><rect x="4" y="4" width="7" height="7" /><rect x="13" y="4" width="7" height="7" opacity=".6" /><rect x="4" y="13" width="7" height="7" opacity=".6" /><rect x="13" y="13" width="7" height="7" /></>,
  arc: <path d="M4 18 A8 8 0 0 1 20 18" fill="none" strokeWidth="3.4" stroke="currentColor" strokeLinecap="round" />,
  delta: <path d="M12 4 L21 20 H3 Z" />,
};

/** Square mark for a sponsor (catalogue id, contract or catalogue entry). */
export function SponsorMark({ sponsor, size = 40 }: { sponsor: any; size?: number }) {
  const cat = sponsor?.mark ? sponsor : findSponsor(sponsor?.sponsorId || sponsor?.id);
  const name = cat?.name || sponsor?.name || '?';
  if (cat?.fictional && cat.mark) {
    const [bg, fg] = cat.colors;
    return (
      <span className="sm-tile" style={{ width: size, height: size, background: bg, color: fg, ['--sm-bg' as any]: bg }} aria-hidden="true">
        <svg viewBox="0 0 24 24" width={size * 0.56} height={size * 0.56} fill="currentColor">{GLYPHS[cat.mark] || GLYPHS.delta}</svg>
      </span>
    );
  }
  const logo = sponsorLogo(cat?.id || sponsor?.sponsorId || name);
  if (logo) {
    return (
      <span className="sm-tile is-logo" style={{ width: size, height: size, background: logo.hex, color: inkOn(logo.hex) }} aria-hidden="true" title={`${name} · logo via Simple Icons`}>
        <svg viewBox="0 0 24 24" width={size * 0.56} height={size * 0.56} fill="currentColor"><path d={logo.path} /></svg>
      </span>
    );
  }
  const initials = String(name).replace(/\(.*?\)/g, '').replace(/[^A-Za-z0-9& ]/g, '').split(/\s+/).filter(Boolean).map(w => w[0]).slice(0, 2).join('').toUpperCase();
  return (
    <span className="sm-tile is-plain" style={{ width: size, height: size, fontSize: size * 0.34 }} aria-hidden="true" title={`${name} (wordmark only, no logo)`}>{initials}</span>
  );
}

// ─── Team crest ─────────────────────────────────────────────────────────────
const CREST_PATHS: Record<string, string> = {
  shield: 'M50 4 L92 16 V52 C92 76 72 92 50 98 C28 92 8 76 8 52 V16 Z',
  roundel: 'M50 4 A46 46 0 1 1 49.9 4 Z',
  chevron: 'M6 20 L50 4 L94 20 L94 60 L50 96 L6 60 Z',
  wing: 'M4 30 L50 8 L96 30 L84 70 L50 94 L16 70 Z',
};

export function TeamCrest({ branding, size = 96, monogram }: { branding: any; size?: number; monogram?: string }) {
  const b = branding || { primary: '#E10600', secondary: '#141417', accent: '#FFFFFF', logo: { shape: 'shield', monogram: 'T' } };
  const shape = CREST_PATHS[b.logo?.shape] || CREST_PATHS.shield;
  const text = (monogram || b.logo?.monogram || 'T').slice(0, 3);
  const id = `crest-${String(text)}-${String(b.primary).slice(1)}`;
  return (
    <svg viewBox="0 0 100 100" width={size} height={size} role="img" aria-label={`${text} crest`} className="mt-crest">
      <defs>
        <clipPath id={`${id}-c`}><path d={shape} /></clipPath>
        <linearGradient id={`${id}-g`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity=".18" /><stop offset=".55" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={shape} fill={b.primary} />
      <g clipPath={`url(#${id}-c)`}>
        <path d="M-10 70 L110 30 L110 46 L-10 86 Z" fill={b.secondary} />
        <path d="M-10 90 L110 50 L110 54 L-10 94 Z" fill={b.accent} />
        <rect width="100" height="100" fill={`url(#${id}-g)`} />
      </g>
      <path d={shape} fill="none" stroke={b.secondary} strokeWidth="3" />
      <path d={shape} fill="none" stroke={mix(b.primary, '#000000', 0.5)} strokeWidth="1" transform="translate(50 50) scale(.9) translate(-50 -50)" opacity=".5" />
      <text x="50" y="52" textAnchor="middle" dominantBaseline="middle" fill={inkOn(b.primary)}
        style={{ fontFamily: "'Formula1-Wide', sans-serif", fontSize: text.length > 2 ? 22 : 28, fontStyle: 'italic' }}>{text}</text>
    </svg>
  );
}

/** Four-colour bar for a palette. */
export function PaletteBar({ b, height = 6 }: { b: any; height?: number }) {
  return (
    <span className="mt-palette" style={{ height }} aria-hidden="true">
      <i style={{ flex: 5, background: b.primary }} /><i style={{ flex: 3, background: b.secondary }} /><i style={{ flex: 1.5, background: b.accent }} /><i style={{ flex: 1.5, background: b.tertiary }} />
    </span>
  );
}
