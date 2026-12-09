/**
 * circuitCatalog.js
 * ─────────────────
 * Every circuit the game knows: the current calendar (data/calendar.js) plus
 * the former, returning and proposed venues from the circuit library
 * (fia/circuitLibrary.js), shaped like calendar entries so a season can race
 * at any of them. A venue is only offered when it has both library data and
 * a real track outline in data/realTrackLayouts.js; venues without one
 * (Hanoi and the fictional street circuits) stay FIA-mode only.
 *
 * `calendar` stays the default 24-round season. `allCircuits` is what the
 * season setup offers, sorted by `slot`: a current race's slot is its round;
 * a returning circuit gets the point in the year it usually ran, so a custom
 * season still runs in a sensible order.
 */

import { calendar } from "./calendar.js";
import { CIRCUIT_LIBRARY } from "../fia/circuitLibrary.js";
import { hasTrackPath } from "./realTrackLayouts.js";

/** Where in the year each returning venue slots in (between current rounds). */
const SLOTS = {
  "Kyalami Circuit": 1.5,            // South Africa, March
  "Fuji Speedway": 3.4,              // next to Suzuka
  "Hanoi Street Circuit": 3.6,       // April, as planned for 2020
  "Imola Circuit": 6.5,              // May, after Miami
  "Portimão Circuit": 9.4,           // spring Iberian swing
  "Estoril Circuit": 9.6,
  "Paul Ricard Circuit": 10.5,       // late June / July
  "Hockenheimring": 11.5,            // July, after Silverstone
  "Nürburgring Nordschleife GP": 12.5,
  "Bucharest City Circuit": 13.5,
  "Mugello Circuit": 15.5,           // September, next to Monza
  "Sepang International Circuit": 18.4, // the Asian autumn swing
  "Seoul City Circuit": 18.6,
  "Jakarta Harbour Circuit": 18.8,
  "Istanbul Park": 18.9,
  "Buddh International Circuit": 19.5, // October
  "Adelaide Street Circuit": 24.5,   // the old season finale
};

/** Overtaking difficulty (0–100) → the calendar's difficulty band. */
const difficultyBand = (o) => (o == null ? "Medium" : o < 45 ? "Low" : o < 60 ? "Medium" : o < 70 ? "High" : "Very High");

/** One venue per Grand Prix: the library lists a few twice (e.g. "Portuguese Grand Prix (2028)"). */
const gpKey = (gp) => gp.replace(/\s*\(\d{4}\)$/, "");

const STATUS_LABEL = {
  HISTORIC: "Former venue",
  RETURN_PROPOSED: "Return proposed",
  CONFIRMED_2027: "Returns 2027",
  CONFIRMED_2028: "Returns 2028",
  EXCEPTIONAL_USE: "One-off venue",
  CUSTOM: "Fictional",
};

const currentIds = new Set(calendar.map((c) => c.circuit));
const currentNames = new Set(calendar.map((c) => c.name));
const seen = new Set();

export const classicCircuits = CIRCUIT_LIBRARY
  .filter((c) => c.calendarStatus !== "CURRENT" && !currentIds.has(c.circuitId) && !currentNames.has(c.grandPrix))
  .filter((c) => {
    const k = gpKey(c.grandPrix);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  })
  .map((c) => ({
    name: gpKey(c.grandPrix),
    circuit: c.circuitId,
    venue: c.name,
    baseTime: c.baseTime ?? 96,
    tyreWear: c.tyreWear ?? 1.3,
    country: c.country,
    difficulty: difficultyBand(c.overtakingDifficulty),
    sprint: false,
    laps: c.laps ?? 60,
    classic: true,
    status: c.calendarStatus,
    statusLabel: STATUS_LABEL[c.calendarStatus] || "Former venue",
    slot: SLOTS[c.circuitId] ?? 24.9,
  }))
  .filter((c) => hasTrackPath(c.name));

export const allCircuits = [
  ...calendar.map((c) => ({ ...c, venue: c.circuit, classic: false, status: "CURRENT", statusLabel: "Current calendar", slot: c.round })),
  ...classicCircuits,
].sort((a, b) => a.slot - b.slot);

export const findCircuit = (name) => allCircuits.find((c) => c.name === name) || null;
