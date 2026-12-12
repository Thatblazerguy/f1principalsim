/**
 * driverRegistrySync.js
 * ─────────────────────
 * Mirrors a cloud career's race numbers, champion #1 decisions, weekend
 * substitutes and rookie FP1 outings into the tables from
 * supabase/driver_registry.sql, through the sync_driver_registry RPC.
 *
 * The save (game_saves.game_data) stays the source of truth. This copy runs
 * after a successful cloud save; offline play, demo careers, local saves and
 * a missing migration all skip it quietly. It never blocks or fails a save.
 */

import { supabase } from "./supabaseClient.js";
import { numberBoard, numberStore } from "../game/driverNumbers.js";

let disabled = false;

const isOffline = () => {
  try { return localStorage.getItem("f1-play-offline") === "true"; } catch { return true; }
};

/** Rows for the RPC (pure: no network). */
export function buildDriverRegistryPayload(state) {
  const st = numberStore(state);
  const year = Number(state?.season?.year) || 1;
  const numbers = numberBoard(state)
    .filter((b) => b.status !== "available")
    .map((b) => ({
      number: b.number,
      driver: b.driver,
      team: b.team,
      status: b.championHold ? "reserved" : b.status,
      provisional: Boolean(b.provisional),
      since: b.driver ? st.assignments?.[b.driver]?.since ?? null : null,
      until: b.until ?? null,
      reason: b.reason ?? null,
    }));
  if (st.numberOne?.season === year) numbers.push({ number: 1, driver: st.numberOne.driver, team: st.numberOne.team, status: "champion", provisional: false, since: year, until: year, reason: "World Champion" });
  const rookies = Object.values(state?.rookieFp1?.seasons || {}).flatMap((y) => y?.appearances || []);
  return {
    numbers,
    decisions: st.decisions || [],
    substitutions: (state?.driverAvailability?.events || []).map((e) => ({ ...e })),
    rookies,
  };
}

/** Best-effort cloud mirror for the open cloud save. Never throws. */
export async function syncDriverRegistry(state, slot) {
  if (disabled || !slot || slot.location !== "cloud" || slot.legacy || state?.isDemo || !state?.team || isOffline()) return { skipped: true };
  try {
    const { error, data } = await supabase.rpc("sync_driver_registry", { p_save_id: slot.id, payload: buildDriverRegistryPayload(state) });
    if (error) {
      if (error.code === "42883" || error.code === "PGRST202" || error.code === "42P01" || /does not exist|schema cache|could not find/i.test(error.message || "")) {
        disabled = true;
        console.info("[numbers] driver registry tables not found: run supabase/driver_registry.sql to enable the cloud copy.");
      } else {
        console.warn("[numbers] cloud copy failed:", error.message || error);
      }
      return { error };
    }
    return { data };
  } catch (err) {
    console.warn("[numbers] cloud copy failed:", err?.message || err);
    return { error: err };
  }
}
