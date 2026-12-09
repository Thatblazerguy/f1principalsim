/**
 * Desktop (Tauri) integration. Everything here is a no-op in the browser.
 *
 * In the Mac app:
 *   - the game always plays offline (no login screen)
 *   - saves live as files in ~/Library/Application Support/local.f1manager.desktop/saves
 *     (see src-tauri/src/saves.rs); they are read into memory once at start-up
 *     so utils/storage.js can keep its synchronous API
 *   - the window has no title bar, so the top of the game drags the window
 */

export const isDesktop = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

let invokeFn = null;
async function invoke(cmd, args) {
  if (!invokeFn) invokeFn = (await import("@tauri-apps/api/core")).invoke;
  return invokeFn(cmd, args);
}
export { invoke as desktopInvoke };

/* ── Save files ─────────────────────────────────────────────────────────── */

const saveCache = new Map();
let writeChain = Promise.resolve();

/** Read every save file into memory. Call once before the game loads a save. */
export async function initDesktopSaves() {
  if (!isDesktop) return;
  try {
    const files = await invoke("read_saves");
    Object.entries(files || {}).forEach(([key, text]) => saveCache.set(key, text));
  } catch (err) {
    console.error("Could not read save files:", err);
  }
}

export function readDesktopSave(key) {
  return saveCache.has(key) ? saveCache.get(key) : null;
}

/**
 * Keep the save in memory now and write the file in the background. Writes run
 * one at a time, in order, so an older save can never land after a newer one.
 */
export function writeDesktopSave(key, text) {
  saveCache.set(key, text);
  writeChain = writeChain
    .then(() => invoke("write_save", { key, contents: text }))
    .catch((err) => console.error("Save file write failed:", err));
  return writeChain;
}

/** Resolves once every queued save has reached the disk. */
export const flushDesktopSaves = () => writeChain;

/* ── Window chrome ──────────────────────────────────────────────────────── */

const INTERACTIVE = "button, a, input, select, textarea, label, summary, [role='button'], [role='tab'], [role='menuitem'], [contenteditable], .no-drag";
const DRAG_STRIP = 32; // px at the top of the window that always drags

/** Let the empty parts of the top bar (and the strip by the traffic lights) move the window. */
function enableWindowDrag() {
  let win = null;
  const getWin = async () => win || (win = (await import("@tauri-apps/api/window")).getCurrentWindow());

  document.addEventListener("mousedown", async (e) => {
    if (e.button !== 0 || !(e.target instanceof Element)) return;
    if (e.target.closest(INTERACTIVE)) return;
    const inBar = e.target.closest(".mobile-header, .lx-nav, [data-drag-window]");
    if (!inBar && e.clientY > DRAG_STRIP) return;
    const w = await getWin();
    if (e.detail === 2) w.toggleMaximize();
    else w.startDragging();
  });
}

/**
 * Offline, a driver photo that only exists online (e.g. one an older save
 * remembered) fails to load. Swap it for the helmet avatar instead of showing a
 * broken image. Components with their own fallback still get their onError.
 */
function enableOfflineImageFallback() {
  document.addEventListener("error", async (e) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement) || img.dataset.offlineFallback) return;
    if (!/^https?:\/\/[^/]*formula1\.com\//.test(img.src)) return;
    img.dataset.offlineFallback = "1";
    const { buildHelmetAvatar } = await import("../data/drivers.js");
    img.src = buildHelmetAvatar();
  }, true);
}

/** Everything the Mac app sets up before the game boots. */
export async function initDesktop() {
  if (!isDesktop) return;
  document.documentElement.classList.add("desktop-app");
  // Room for the window buttons (traffic lights) that float over the sidebar.
  const style = document.createElement("style");
  style.textContent = [
    "html.desktop-app .desktop-sidebar { padding-top: 52px !important; }",
    "html.desktop-app .lx-nav { padding-left: 96px; }",
    "html.desktop-app .saves-header { padding-left: 96px !important; }",
  ].join("\n");
  document.head.appendChild(style);
  // The desktop app is a single-player, offline game: skip the login screen.
  try { localStorage.setItem("f1-play-offline", "true"); } catch { /* ignore */ }
  enableWindowDrag();
  enableOfflineImageFallback();
  await initDesktopSaves();
  import("../components/DesktopUpdater.tsx").then((m) => m.mountDesktopUpdater()).catch((err) =>
    console.error("Updater could not start:", err));
}

/**
 * Where saves go: files in the desktop app, localStorage in the browser.
 * Same synchronous get/set/remove shape as localStorage.
 */
export const saveStore = {
  get(key) {
    return isDesktop ? readDesktopSave(key) : localStorage.getItem(key);
  },
  set(key, text) {
    if (isDesktop) writeDesktopSave(key, text);
    else localStorage.setItem(key, text);
  },
  remove(key) {
    if (!isDesktop) return localStorage.removeItem(key);
    saveCache.delete(key);
    writeChain = writeChain.then(() => invoke("delete_save", { key })).catch((err) => console.error("Save delete failed:", err));
  },
};
