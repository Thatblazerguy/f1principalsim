import { supabase } from './supabaseClient.js';
import { isDesktop } from './desktop.js';
import { saveActiveSlot, getActiveSlot, getLastSaveResult, onSaveResult } from './saveSlots.js';
import { syncTeamIdentity } from './identitySync.js';
import { syncDriverRegistry } from './driverRegistrySync.js';
import { state as gameState } from '../state.js';

/**
 * =======================
 * AUTHENTICATION
 * =======================
 */

// Sign up a new user
export async function signUpUser(email, password, username) {
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      data: {
        username: username,
      }
    }
  });
  return { data, error };
}

// Log in an existing user
export async function loginUser(email, password) {
  const { data, error } = await supabase.auth.signInWithPassword({
    email,
    password,
  });
  return { data, error };
}

// Log out the current user
export async function logoutUser() {
  // The Mac app always starts offline; on the web, signing out ends "play offline" too.
  if (!isDesktop) localStorage.removeItem("f1-play-offline");
  const { error } = await supabase.auth.signOut();
  return { error };
}

// Get the active session state
export async function getCurrentUserSession() {
  const isOffline = localStorage.getItem("f1-play-offline") === "true";
  if (isOffline) {
    return { session: { user: { id: "offline-user", email: "local@offline.com" } }, error: null };
  }

  try {
    const { data, error } = await supabase.auth.getSession();
    return { session: data?.session, error };
  } catch (err) {
    console.error("Supabase getSession failed, assuming no active cloud session:", err);
    return { session: null, error: err };
  }
}

/**
 * =======================
 * GAME STATE MANAGEMENT
 * =======================
 * Careers live in save slots (lib/saveSlots.js): any number on this device,
 * and any number in the cloud when signed in.
 */

/**
 * Save the career being played to its save slot (device or cloud). Every
 * screen calls this after changing the game.
 */
export async function syncGame() {
  const res = await saveActiveSlot();
  // Cloud careers also mirror the sponsor registry and branding (best effort, never awaited by the game).
  if (!res?.error && !res?.skipped) {
    syncTeamIdentity(gameState, getActiveSlot());
    // Race numbers, #1 decisions, substitutes and rookie outings (supabase/driver_registry.sql)
    syncDriverRegistry(gameState, getActiveSlot());
  }
  return res;
}

/**
 * 'ok' while a cloud career is open, so cloud-only extras (development and
 * strategy logs) are written only alongside a cloud save.
 */
export const getCloudLoadStatus = () => (getActiveSlot()?.location === "cloud" ? "ok" : "unknown");
export { getLastSaveResult, onSaveResult };

/**
 * =======================
 * REALTIME EXAMPLE
 * =======================
 */

// Listen to race result insertions in real-time (e.g. for a live multiplayer scoreboard)
export function subscribeToLiveRaceResults(callback) {
  const subscription = supabase
    .channel('public:race_results')
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'race_results' }, payload => {
      callback(payload.new);
    })
    .subscribe();

  return subscription;
}
