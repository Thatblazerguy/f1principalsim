/**
 * Logo lookup for sponsors. Real brands found in Simple Icons have a
 * single-colour 24x24 mark (data/sponsorLogos.js, built by
 * scripts/buildSponsorLogos.mjs); everyone else has none and keeps the
 * wordmark. Fictional sponsors use their own glyphs (identityParts.tsx).
 */
import { SPONSOR_LOGOS } from "../data/sponsorLogos.js";
import { SPONSOR_CATALOG, canonicalSponsorId } from "../data/sponsors.js";

const ID_BY_NAME = new Map(SPONSOR_CATALOG.map((s) => [s.name.toLowerCase(), s.id]));

/** Catalogue id for a sponsor id, legacy id or display name (null if unknown). */
export function sponsorIdFor(idOrName) {
  if (!idOrName) return null;
  const key = String(idOrName);
  const canon = canonicalSponsorId(key);
  if (SPONSOR_CATALOG.some((s) => s.id === canon)) return canon;
  return ID_BY_NAME.get(key.toLowerCase()) || null;
}

/** @returns {{ slug: string, title: string, hex: string, path: string, box: number[], source: string } | null} */
export function sponsorLogo(idOrName) {
  const id = sponsorIdFor(idOrName);
  return (id && SPONSOR_LOGOS[id]) || null;
}

export const hasSponsorLogo = (idOrName) => !!sponsorLogo(idOrName);
