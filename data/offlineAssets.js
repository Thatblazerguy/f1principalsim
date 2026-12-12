/**
 * Local copies of images the game otherwise loads from the internet, downloaded
 * by scripts/desktop/fetch-offline-assets.mjs into the git-ignored
 * assets/offline/ folder. When a local copy exists it is used instead of the
 * remote URL, so the desktop app shows photos and flags with no connection.
 * Without the folder (e.g. on Vercel) both maps are empty and nothing changes.
 */

const byFileName = (modules) =>
  Object.fromEntries(Object.entries(modules).map(([file, url]) => [file.split("/").pop().replace(/\.(png|jpe?g)$/i, ""), url]));

let headshots = {};
let flags = {};
let altHeadshots = {};
try {
  // Vite expands these at build time. Under plain Node (tests) import.meta.glob
  // does not exist and the maps stay empty.
  headshots = byFileName(import.meta.glob("../assets/offline/headshots/*.png", { eager: true, query: "?url", import: "default" }));
  flags = byFileName(import.meta.glob("../assets/offline/flags/*.png", { eager: true, query: "?url", import: "default" }));
  altHeadshots = byFileName(import.meta.glob("../assets/offline/headshots-alt/*.{png,jpg,jpeg}", { eager: true, query: "?url", import: "default" }));
} catch {
  /* not running under Vite */
}

/** Local headshot for a formula1.com driver id such as "chalec01", or null. */
export const offlineHeadshot = (id) => (id && headshots[id]) || null;

/** Local fallback portrait (data/fallbackHeadshots.js) for a key such as "nikola-tsolov", or null. */
export const offlineFallbackHeadshot = (key) => (key && altHeadshots[key]) || null;

/** Local flag for a two-letter country code, or null. */
export const offlineFlag = (code) => (code && flags[String(code).toLowerCase()]) || null;
