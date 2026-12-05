/**
 * raceIntelService.js
 * ───────────────────
 * Optional link to the Python race-intelligence service
 * (strategy_ml/race_intel/serve.py), set with VITE_RACE_INTEL_URL.
 *
 * The race simulation is synchronous and must never wait on the network, so
 * the service is only used outside the lap loop:
 *   - connectRaceIntelService() fetches the latest trained model at start-up
 *     and swaps it in (raceIntelligence.setRaceIntelModel)
 *   - fetchRaceBrief() asks for a pre-race brief
 * Both time out quickly. On any failure the game keeps the bundled model,
 * or the rule-based AI if there is none.
 */

import { setRaceIntelModel, localRaceBrief } from "./raceIntelligence.js";

const TIMEOUT_MS = 1500;
let status = { configured: false, connected: false, error: null, checkedAt: null };

function baseUrl() {
  try {
    const url = import.meta.env?.VITE_RACE_INTEL_URL;
    return url ? String(url).replace(/\/+$/, "") : null;
  } catch {
    return null;
  }
}

async function request(path, init = {}) {
  const base = baseUrl();
  if (!base) throw new Error("not configured");
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${base}${path}`, { ...init, signal: ctrl.signal, headers: { "Content-Type": "application/json", ...(init.headers || {}) } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export const getRaceIntelServiceStatus = () => ({ ...status });

/** Fetch the service's model once. Never throws. */
export async function connectRaceIntelService() {
  const base = baseUrl();
  status = { configured: Boolean(base), connected: false, error: null, checkedAt: new Date().toISOString() };
  if (!base) return status;
  try {
    const model = await request("/v1/model");
    if (!setRaceIntelModel(model, "service")) throw new Error("model rejected (wrong version or shape)");
    status.connected = true;
  } catch (err) {
    status.error = err?.name === "AbortError" ? "timed out" : err?.message || String(err);
    console.info(`[race-intel] service unavailable (${status.error}); using the bundled model or rule-based AI.`);
  }
  return status;
}

/** Pre-race brief from the service, or computed locally with the same model. */
export async function fetchRaceBrief({ track, driver, isWet = false, trackTemp = 35 }) {
  if (status.connected) {
    try {
      return await request("/v1/brief", {
        method: "POST",
        body: JSON.stringify({
          track: { name: track?.name, tyreWear: track?.tyreWear ?? 1, laps: track?.laps },
          driver: driver ? { name: driver.name, tyre: driver.tyre } : null,
          isWet,
          trackTemp,
        }),
      });
    } catch { /* fall through to the local brief */ }
  }
  return localRaceBrief({ track, driver, isWet, trackTemp });
}
