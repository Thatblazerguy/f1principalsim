/**
 * The player's team colours, readable from anywhere without importing state
 * (championshipModel and raceControlModel are imported by state.js itself).
 * Set by applyTeamBranding (utils/teamBranding.js) on load, setup and edits.
 */
let player = null;

export function setPlayerBrand(brand) {
  player = brand ? { ...brand } : null;
}

export const getPlayerBrand = () => player;

/** Colour for the player's markers (timing tower, standings bars, charts). */
export const playerMarkerColor = (fallback = "#E10600") => player?.marker || player?.primary || fallback;
/** A second, lighter player colour for two-line charts. */
export const playerSecondaryMarker = (fallback = "#ff8a85") => player?.markerAlt || fallback;
