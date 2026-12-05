/**
 * developmentLog.js
 * ─────────────────
 * Best-effort copy of the player's driver-development events into the
 * Supabase table `driver_development_log` (supabase/driver_development.sql).
 *
 * The save (game_data) is the source of truth and already holds every
 * driver's development record, so this never blocks or fails the game:
 * offline play, a missing table or a network error just skip the copy.
 * Rows are upserted on (user, season, round, kind, driver), so a race sent
 * twice is stored once.
 */

import { supabase } from "./supabaseClient.js";
import { getCloudLoadStatus } from "./supabaseApi.js";
import { DEV_ATTRIBUTE_KEYS } from "../game/driverDevelopment.js";

const TABLE = "driver_development_log";
let disabled = false; // set when the table is missing; avoids an error per race

const isOffline = () => {
  try { return localStorage.getItem("f1-play-offline") === "true"; } catch { return true; }
};

function findDriver(appState, name) {
  const t = appState?.team;
  return [...(t?.drivers || []), t?.reserveDriver].find((d) => d?.name === name) || null;
}

/** Build table rows for the player's drivers from processRaceDevelopment entries. */
export function buildDevelopmentRows(appState, entries, userId) {
  return (entries || [])
    .filter((e) => e.team === "player")
    .map((e) => {
      const d = findDriver(appState, e.driver);
      const attributes = d ? Object.fromEntries(DEV_ATTRIBUTE_KEYS.map((k) => [k, Number(d[k]) || null])) : {};
      return {
        user_id: userId,
        career_id: "main",
        season: e.season,
        round: String(e.round),
        kind: e.kind,
        driver_name: e.driver,
        team_name: appState?.team?.name || null,
        ovr: e.ovr,
        ovr_delta: e.delta || 0,
        rating: e.rating ?? null,
        confidence: e.confidence ?? d?.dev?.confidence ?? null,
        xp: e.xp ?? null,
        attributes,
        changes: e.changes || {},
        training: e.training || null,
        notes: e.notes || [],
      };
    });
}

/** Fire-and-forget: never throws, resolves to { ok, skipped?, error? }. */
export async function logDevelopmentEntries(appState, entries) {
  if (disabled || appState?.isDemo) return { ok: false, skipped: "disabled" };
  if (isOffline()) return { ok: false, skipped: "offline" };
  if (getCloudLoadStatus() !== "ok") return { ok: false, skipped: "cloud-not-loaded" };
  try {
    const { data } = await supabase.auth.getSession();
    const userId = data?.session?.user?.id;
    if (!userId) return { ok: false, skipped: "signed-out" };
    const rows = buildDevelopmentRows(appState, entries, userId);
    if (!rows.length) return { ok: true, skipped: "nothing" };
    const res = await supabase.from(TABLE).upsert(rows, { onConflict: "user_id,career_id,season,round,kind,driver_name" });
    const error = res?.error;
    if (error) {
      // 42P01 / PGRST205: the migration hasn't been run on this project
      if (error.code === "42P01" || error.code === "PGRST205" || /does not exist|schema cache/i.test(error.message || "")) {
        disabled = true;
        console.info("[development] driver_development_log table not found: run supabase/driver_development.sql to enable the cloud log.");
      } else {
        console.warn("[development] cloud log failed:", error.message || error);
      }
      return { ok: false, error: error.message || String(error) };
    }
    return { ok: true };
  } catch (err) {
    console.warn("[development] cloud log failed:", err?.message || err);
    return { ok: false, error: err?.message || String(err) };
  }
}
