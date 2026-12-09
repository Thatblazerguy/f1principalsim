/**
 * strategyLog.js
 * ──────────────
 * After a race: predicted vs actual for each player driver's locked strategy.
 *
 * The save (game_data) is the source of truth:
 *   weekendProgress.strategyPredictions[driver | driver::wet]   set on lock
 *   weekendProgress.strategyReviews                             this race's reviews
 *   state.strategyLog                                           recent reviews (60)
 *   state.strategyCalibration                                   prediction track record
 *
 * A best-effort copy goes to the Supabase table `race_strategy_log`
 * (supabase/race_strategy.sql), like developmentLog.js: offline play, a
 * missing table or a network error just skip it and never block the game.
 */

import { supabase } from "./supabaseClient.js";
import { getCloudLoadStatus } from "./supabaseApi.js";
import { reviewStrategy, updateCalibration } from "../game/strategy/strategyReview.js";
import { wetPlanKey } from "../utils/strategyModel.js";

const TABLE = "race_strategy_log";
const LOG_MAX = 60;
let disabled = false;

const isOffline = () => {
  try { return localStorage.getItem("f1-play-offline") === "true"; } catch { return true; }
};

/**
 * Review every player driver with a locked prediction, store the results in
 * the save, update the calibration record and send the cloud copy.
 * Never throws; returns the reviews (possibly empty).
 */
export function recordStrategyReviews(appState, weekendProgress, finishers, replayData, track) {
  try {
    const preds = weekendProgress?.strategyPredictions || {};
    const isWet = replayData?.weather ? replayData.weather === "wet" : null;
    const ctx = { scLaps: replayData?.scLaps, vscLaps: replayData?.vscLaps, isWet, grid: weekendProgress?.grid || null };
    const meta = { season: appState?.season?.year ?? 1, round: track?.round ?? null, circuit: track?.circuit || track?.name || null };
    const players = (finishers || []).filter((f) => f.isPlayer);
    const reviews = players
      .map((f) => {
        const name = f.driver?.name || f.driver;
        // The plan the race actually used: the wet contingency in a wet race, if one was set
        const pred = (isWet && preds[wetPlanKey(name)]) || preds[name];
        return pred ? reviewStrategy(pred, finishers, ctx) : null;
      })
      .filter(Boolean);
    if (!reviews.length) return [];
    weekendProgress.strategyReviews = reviews;
    appState.strategyLog = [...(appState.strategyLog || []), ...reviews.map((r) => ({ ...r, meta }))].slice(-LOG_MAX);
    let cal = appState.strategyCalibration || null;
    reviews.forEach((r) => { cal = updateCalibration(cal, r, meta); });
    appState.strategyCalibration = cal;
    sendCloudCopy(appState, reviews, meta, preds, isWet);
    return reviews;
  } catch (err) {
    console.warn("[strategy] review failed:", err?.message || err);
    return [];
  }
}

export function buildStrategyRows(reviews, meta, preds, isWet, userId, teamName) {
  return reviews.map((r) => {
    const pred = (isWet && preds[wetPlanKey(r.driver)]) || preds[r.driver];
    const { lapTimes, ...predicted } = pred?.predicted || {};
    return {
      user_id: userId,
      career_id: "main",
      season: meta.season,
      round: String(meta.round),
      circuit: meta.circuit,
      driver_name: r.driver,
      team_name: teamName,
      strategy_label: r.label,
      strategy_name: r.strategy?.name || null,
      strategy_type: r.strategy?.type || null,
      source: r.source,
      conditions: r.conditions.actual,
      predicted,
      actual: { finish: r.finish, pits: r.pits, time: r.time, stints: r.stints },
      finish_error: r.finish.error,
      followed_plan: r.pits.followed,
      verdict: r.verdict,
    };
  });
}

async function sendCloudCopy(appState, reviews, meta, preds, isWet) {
  if (disabled || appState?.isDemo || isOffline() || getCloudLoadStatus() !== "ok") return;
  try {
    const { data } = await supabase.auth.getSession();
    const userId = data?.session?.user?.id;
    if (!userId) return;
    const rows = buildStrategyRows(reviews, meta, preds, isWet, userId, appState?.team?.name || null);
    const res = await supabase.from(TABLE).upsert(rows, { onConflict: "user_id,career_id,season,round,driver_name" });
    const error = res?.error;
    if (error) {
      if (error.code === "42P01" || error.code === "PGRST205" || /does not exist|schema cache/i.test(error.message || "")) {
        disabled = true;
        console.info("[strategy] race_strategy_log table not found: run supabase/race_strategy.sql to enable the cloud log.");
      } else {
        console.warn("[strategy] cloud log failed:", error.message || error);
      }
    }
  } catch (err) {
    console.warn("[strategy] cloud log failed:", err?.message || err);
  }
}
