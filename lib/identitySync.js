/**
 * identitySync.js
 * ───────────────
 * Mirrors the sponsor registry, team branding and livery history of a cloud
 * career into the Supabase tables from supabase/team_identity.sql.
 *
 * The save (game_saves.game_data) stays the source of truth. This copy runs
 * after a successful cloud save through the sync_team_identity RPC, which
 * replaces the save's rows in one transaction under the database's
 * uniqueness rules. Offline play, demo careers, local saves and a missing
 * table all skip it quietly; it never blocks or fails a save.
 */

import { supabase } from "./supabaseClient.js";
import { buildIdentityPayload } from "../game/sponsorship/identityPayload.js";

export { buildIdentityPayload };

let disabled = false;

const isOffline = () => {
  try { return localStorage.getItem("f1-play-offline") === "true"; } catch { return true; }
};

/** Best-effort cloud mirror for the open cloud save. Never throws. */
export async function syncTeamIdentity(state, slot) {
  if (disabled || !slot || slot.location !== "cloud" || slot.legacy || state?.isDemo || !state?.team || isOffline()) return { skipped: true };
  try {
    const { error, data } = await supabase.rpc("sync_team_identity", { p_save_id: slot.id, payload: buildIdentityPayload(state) });
    if (error) {
      if (error.code === "42883" || error.code === "PGRST202" || error.code === "42P01" || /does not exist|schema cache|could not find/i.test(error.message || "")) {
        disabled = true;
        console.info("[identity] team identity tables not found: run supabase/team_identity.sql to enable the cloud copy.");
      } else {
        console.warn("[identity] cloud copy failed:", error.message || error);
      }
      return { error };
    }
    return { data };
  } catch (err) {
    console.warn("[identity] cloud copy failed:", err?.message || err);
    return { error: err };
  }
}
