/**
 * Local save slot.
 *
 * Saves are keyed per user so two accounts on the same browser never load each
 * other's career. Every save is stamped with `_savedAt` so we can tell whether
 * the local copy or the cloud copy is newer.
 */

import { saveStore } from "../lib/desktop.js";

const LEGACY_KEY = "f1-save";
const OFFLINE_USER = "offline-user";

/** How many of the most recent races keep their full replay in the save. */
export const REPLAYS_KEPT = 3;

/**
 * Save format version. When a change to the game alters what a save holds,
 * bump this and add a step to SAVE_MIGRATIONS that upgrades the previous
 * version, so older careers keep loading. (hydrateState in state.js also fills
 * in missing fields with defaults; use a migration when that is not enough.)
 */
export const SAVE_VERSION = 1;
const SAVE_MIGRATIONS = {
  // 1: (save) => { /* upgrade a v1 save to v2 */ return save; },
};

export function migrateSave(save) {
  if (!save || typeof save !== "object") return save;
  let version = Number(save._saveVersion) || 1;
  let upgraded = save;
  while (version < SAVE_VERSION) {
    const step = SAVE_MIGRATIONS[version];
    if (step) upgraded = step(upgraded) || upgraded;
    version += 1;
  }
  return { ...upgraded, _saveVersion: SAVE_VERSION };
}

export const saveKeyFor = (userId) => `${LEGACY_KEY}:${userId || OFFLINE_USER}`;

/**
 * Strip the heavy per-race replay snapshots from all but the latest races.
 * One replay is ~200 KB, so a full season of them overflows localStorage's
 * ~5 MB quota. Returns a new object; the input is not mutated.
 */
export function compactSave(saveObj) {
  if (!saveObj || !Array.isArray(saveObj.raceHistory)) return saveObj;
  const history = saveObj.raceHistory;
  const keepFrom = Math.max(0, history.length - REPLAYS_KEPT);
  return {
    ...saveObj,
    raceHistory: history.map((race, i) =>
      i >= keepFrom || !race?.replayData ? race : { ...race, replayData: null }),
  };
}

/**
 * Write a save object under any key (compacted, versioned, timestamped).
 * Returns true on success, false if storage refused it (quota exceeded,
 * storage disabled). Never throws.
 */
export function writeSaveKey(key, saveObj) {
  const stamped = { ...compactSave(saveObj), _saveVersion: SAVE_VERSION, _savedAt: new Date().toISOString() };
  try {
    saveStore.set(key, JSON.stringify(stamped));
    return true;
  } catch {
    // Last resort: drop every replay and try once more.
    try {
      const minimal = {
        ...stamped,
        raceHistory: (stamped.raceHistory || []).map((race) => ({ ...race, replayData: null })),
      };
      saveStore.set(key, JSON.stringify(minimal));
      return true;
    } catch (err2) {
      console.error("Local save failed:", err2);
      return false;
    }
  }
}

/** Read and upgrade a save object stored under `key`, or null. Never throws. */
export function readSaveKey(key) {
  try {
    const raw = saveStore.get(key);
    return raw ? migrateSave(JSON.parse(raw)) : null;
  } catch (err) {
    console.error("Local save could not be read:", err);
    return null;
  }
}

/** The save from before save slots existed (one per user), or null. */
export function saveGame(saveObj, userId) {
  return writeSaveKey(saveKeyFor(userId), saveObj);
}

export function loadGame(userId) {
  const save = readSaveKey(saveKeyFor(userId));
  if (save) return save;
  // Saves made before per-user keys lived in a single shared slot. Only the
  // offline profile inherits it, so a signed-in account can never pick up
  // another person's career from it.
  if (!userId || userId === OFFLINE_USER) return readSaveKey(LEGACY_KEY);
  return null;
}

/** ISO timestamp of when a save object was written, or null if unknown. */
export const savedAtOf = (saveObj) => saveObj?._savedAt || null;
