/**
 * Save slots: any number of careers, each kept either on this device or in the
 * cloud (Supabase, when signed in).
 *
 *   Device saves  index in `f1-slots`, each career in `f1-slot:<id>`
 *                 (files in the Mac app, localStorage in the browser)
 *   Cloud saves   table `game_saves` (supabase/save_slots.sql). Until that
 *                 table exists, the single save in `user_game_state` still
 *                 shows up as one cloud save ("legacy" mode).
 *                 Every cloud write also keeps a copy on the device
 *                 (`f1-cloudcache:<id>`), so a failed upload never loses progress.
 *
 * The career being played is the "active slot"; syncGame() writes to it.
 * Careers from before slots existed are imported on first use and the old
 * data is left in place.
 */

import { supabase } from "./supabaseClient.js";
import { saveStore } from "./desktop.js";
import { compactSave, readSaveKey, writeSaveKey, loadGame } from "../utils/storage.js";
import { getSerializedState, hydrateState, resetState, state } from "../state.js";

const INDEX_KEY = "f1-slots";
const LAST_SLOT_KEY = "f1-last-slot";
const PENDING_KEY = "f1-pending-slot";
const slotKey = (id) => `f1-slot:${id}`;
const cloudCacheKey = (id) => `f1-cloudcache:${id}`;
export const MAX_SLOTS_PER_PLACE = 20;

/** @typedef {{ teamName?: string, color?: string, season?: number, round?: number, totalRounds?: number, points?: number, position?: number }} SaveSummary */
/** @typedef {{ id: string, location: 'local'|'cloud', name: string, summary: SaveSummary, updatedAt: string|null, legacy?: boolean }} SaveSlot */

/* ── Summary shown on each save card ─────────────────────────────────────── */

export function summarize(appState = state) {
  const team = appState?.team;
  if (!team) return {};
  let points;
  let position;
  try {
    const table = appState.standings?.teams || {};
    const pts = (name) => {
      const v = table[name];
      return typeof v === "number" ? v : Number(v?.points) || 0;
    };
    const names = [team.name, ...(appState.aiTeams || []).map((t) => t.name)];
    const sorted = [...names].sort((a, b) => pts(b) - pts(a));
    points = pts(team.name);
    position = sorted.indexOf(team.name) + 1 || undefined;
  } catch { /* summary is cosmetic */ }
  return {
    teamName: team.name,
    color: team.color,
    season: appState.season?.year || 1,
    round: appState.season?.round || 1,
    totalRounds: appState.season?.totalRounds || 24,
    points,
    position,
  };
}

/* ── Device saves ────────────────────────────────────────────────────────── */

function readIndex() {
  try {
    const list = JSON.parse(saveStore.get(INDEX_KEY) || "null");
    return Array.isArray(list) ? list : null;
  } catch {
    return null;
  }
}

function writeIndex(list) {
  saveStore.set(INDEX_KEY, JSON.stringify(list));
}

const newId = () => `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

/** First run with slots: turn the old single device save into slot one. */
function localIndex() {
  let list = readIndex();
  if (list) return list;
  list = [];
  const old = loadGame("offline-user");
  if (old?.team) {
    const id = newId();
    if (writeSaveKey(slotKey(id), old)) {
      list.push({ id, name: old.team.name || "My career", summary: summarize(old), updatedAt: old._savedAt || new Date().toISOString(), createdAt: new Date().toISOString() });
    }
  }
  writeIndex(list);
  return list;
}

/** @returns {SaveSlot} */
function toSlot(entry) {
  return { id: entry.id, location: /** @type {const} */ ("local"), name: entry.name, summary: entry.summary || {}, updatedAt: entry.updatedAt || null };
}

/** @returns {SaveSlot[]} */
export function listLocalSaves() {
  return localIndex()
    .map(toSlot)
    .sort((a, b) => (Date.parse(b.updatedAt || 0) || 0) - (Date.parse(a.updatedAt || 0) || 0));
}

function updateLocalEntry(id, patch) {
  const list = localIndex();
  const i = list.findIndex((e) => e.id === id);
  if (i === -1) return false;
  list[i] = { ...list[i], ...patch };
  writeIndex(list);
  return true;
}

/** @returns {SaveSlot} */
export function createLocalSave(name) {
  const list = localIndex();
  if (list.length >= MAX_SLOTS_PER_PLACE) throw new Error(`You can keep up to ${MAX_SLOTS_PER_PLACE} saves on this device.`);
  const entry = { id: newId(), name: name || "New career", summary: {}, updatedAt: null, createdAt: new Date().toISOString() };
  list.push(entry);
  writeIndex(list);
  return toSlot(entry);
}

/* ── Cloud saves ─────────────────────────────────────────────────────────── */

let cloudMode = "unknown"; // 'slots' | 'legacy' | 'unknown'

const isMissingTable = (error) =>
  !!error && (error.code === "42P01" || error.code === "PGRST205" ||
    /game_saves/i.test(error.message || "") && /(does not exist|could not find|schema cache)/i.test(error.message || ""));

/** The signed-in Supabase user, or null (no account, signed out, or offline). */
export async function getCloudUser() {
  try {
    const { data } = await supabase.auth.getSession();
    return data?.session?.user || null;
  } catch {
    return null;
  }
}

export const cloudSlotsReady = () => cloudMode === "slots";

async function readLegacyCloud(userId) {
  const { data, error } = await supabase.from("user_game_state").select("game_data, updated_at").eq("user_id", userId).maybeSingle();
  if (error) throw error;
  return data;
}

/** Copy the pre-slots cloud career into game_saves once, if this account has no cloud saves yet. */
async function importLegacyCloud(user) {
  const flag = `f1-cloud-imported:${user.id}`;
  try { if (localStorage.getItem(flag)) return false; } catch { /* ignore */ }
  const legacy = await readLegacyCloud(user.id).catch(() => null);
  const data = legacy?.game_data;
  let imported = false;
  if (data?.team) {
    const { error } = await supabase.from("game_saves").insert({
      user_id: user.id, name: data.team.name || "My career", summary: summarize(data), game_data: data,
      updated_at: legacy.updated_at || new Date().toISOString(),
    });
    imported = !error;
    if (error) console.error("Could not import the old cloud save:", error);
  }
  if (imported || !data?.team) {
    try { localStorage.setItem(flag, "1"); } catch { /* ignore */ }
  }
  return imported;
}

/**
 * List the signed-in user's cloud saves. Returns { slots, mode, error }.
 * mode 'legacy' means supabase/save_slots.sql has not been run yet.
 */
export async function listCloudSaves() {
  const user = await getCloudUser();
  if (!user) return { slots: [], mode: cloudMode, error: null, signedIn: false };
  try {
    const query = () => supabase.from("game_saves").select("id, name, summary, updated_at").order("updated_at", { ascending: false });
    let { data, error } = await query();
    if (isMissingTable(error)) {
      cloudMode = "legacy";
      const legacy = await readLegacyCloud(user.id);
      const save = legacy?.game_data;
      const slots = save?.team
        ? [{ id: "legacy", location: "cloud", name: save.team.name, summary: summarize(save), updatedAt: legacy.updated_at, legacy: true }]
        : [];
      return { slots, mode: cloudMode, error: null, signedIn: true, email: user.email };
    }
    if (error) throw error;
    cloudMode = "slots";
    if (!data.length && await importLegacyCloud(user)) ({ data, error } = await query());
    const slots = (data || []).map((r) => ({ id: r.id, location: "cloud", name: r.name, summary: r.summary || {}, updatedAt: r.updated_at }));
    return { slots, mode: cloudMode, error: null, signedIn: true, email: user.email };
  } catch (err) {
    return { slots: [], mode: cloudMode, error: err?.message || String(err), signedIn: true, email: user.email };
  }
}

/** @returns {Promise<SaveSlot>} */
export async function createCloudSave(name) {
  const user = await getCloudUser();
  if (!user) throw new Error("Sign in to save in the cloud.");
  if (cloudMode !== "slots") throw new Error("Multiple cloud saves need a one-time database update (supabase/save_slots.sql).");
  const { count } = await supabase.from("game_saves").select("id", { count: "exact", head: true });
  if ((count || 0) >= MAX_SLOTS_PER_PLACE) throw new Error(`You can keep up to ${MAX_SLOTS_PER_PLACE} cloud saves.`);
  const { data, error } = await supabase.from("game_saves").insert({ user_id: user.id, name: name || "New career" }).select("id, name, summary, updated_at").single();
  if (error) throw new Error(error.message);
  return { id: data.id, location: "cloud", name: data.name, summary: {}, updatedAt: null };
}

async function readCloudSave(slot) {
  const user = await getCloudUser();
  if (!user) throw new Error("Sign in to open cloud saves.");
  if (slot.legacy) {
    const row = await readLegacyCloud(user.id);
    return { data: row?.game_data || null, updatedAt: row?.updated_at || null };
  }
  const { data, error } = await supabase.from("game_saves").select("game_data, updated_at").eq("id", slot.id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("This cloud save no longer exists.");
  return { data: data.game_data, updatedAt: data.updated_at };
}

async function writeCloudSave(slot, saveObj, summary) {
  const user = await getCloudUser();
  if (!user) return { error: "Signed out: saved on this device only" };
  const now = new Date().toISOString();
  if (slot.legacy) {
    const { error } = await supabase.from("user_game_state").upsert({ user_id: user.id, game_data: saveObj, updated_at: now }, { onConflict: "user_id" });
    return { error: error?.message || null };
  }
  const { error } = await supabase.from("game_saves").update({ game_data: saveObj, summary, name: slot.name, updated_at: now }).eq("id", slot.id);
  return { error: error?.message || null };
}

/* ── Rename / delete / copy ──────────────────────────────────────────────── */

export async function renameSave(slot, name) {
  const clean = String(name || "").trim().slice(0, 60);
  if (!clean) throw new Error("Give the save a name.");
  if (slot.location === "local") {
    updateLocalEntry(slot.id, { name: clean });
  } else {
    if (slot.legacy) throw new Error("This cloud save can be renamed after the database update.");
    const { error } = await supabase.from("game_saves").update({ name: clean }).eq("id", slot.id);
    if (error) throw new Error(error.message);
  }
  if (active && active.id === slot.id && active.location === slot.location) active = { ...active, name: clean };
}

export async function deleteSave(slot) {
  if (active && active.id === slot.id && active.location === slot.location) throw new Error("This career is open. Open a different one before deleting it.");
  if (slot.location === "local") {
    writeIndex(localIndex().filter((e) => e.id !== slot.id));
    saveStore.remove(slotKey(slot.id));
  } else {
    if (slot.legacy) throw new Error("This cloud save can be deleted after the database update.");
    const { error } = await supabase.from("game_saves").delete().eq("id", slot.id);
    if (error) throw new Error(error.message);
    saveStore.remove(cloudCacheKey(slot.id));
  }
  forgetLastSlot(slot);
}

/** Copy a career to the other place (device -> cloud or cloud -> device). Returns the new slot. */
export async function copySave(slot, to) {
  const { data } = await readSlotData(slot);
  if (!data?.team) throw new Error("This save has no career in it yet.");
  const name = slot.name;
  if (to === "local") {
    const created = createLocalSave(name);
    if (!writeSaveKey(slotKey(created.id), data)) throw new Error("Not enough storage on this device.");
    updateLocalEntry(created.id, { summary: summarize(data), updatedAt: new Date().toISOString() });
    return created;
  }
  const created = await createCloudSave(name);
  const res = await writeCloudSave(created, compactSave(data), summarize(data));
  if (res.error) throw new Error(res.error);
  return created;
}

/* ── Loading and saving the career being played ─────────────────────────── */

/** @type {SaveSlot|null} */
let active = null;
let careerLoaded = false;

export const getActiveSlot = () => active;

function rememberLastSlot(slot) {
  try { localStorage.setItem(LAST_SLOT_KEY, JSON.stringify({ id: slot.id, location: slot.location, legacy: !!slot.legacy })); } catch { /* ignore */ }
}
function forgetLastSlot(slot) {
  try {
    const last = JSON.parse(localStorage.getItem(LAST_SLOT_KEY) || "null");
    if (last && last.id === slot.id && last.location === slot.location) localStorage.removeItem(LAST_SLOT_KEY);
  } catch { /* ignore */ }
}
export function getLastSlotRef() {
  try { return JSON.parse(localStorage.getItem(LAST_SLOT_KEY) || "null"); } catch { return null; }
}

const newer = (a, b) => (Date.parse(a || 0) || 0) > (Date.parse(b || 0) || 0);

/** Read a slot's career: { data, updatedAt, source }. For cloud saves the device copy wins if it is newer. */
async function readSlotData(slot) {
  if (slot.location === "local") {
    const data = readSaveKey(slotKey(slot.id));
    return { data, updatedAt: data?._savedAt || null, source: "device" };
  }
  const cached = readSaveKey(cloudCacheKey(slot.id));
  try {
    const cloud = await readCloudSave(slot);
    if (cached?.team && (!cloud.data?.team || newer(cached._savedAt, cloud.updatedAt))) {
      return { data: cached, updatedAt: cached._savedAt, source: "device copy (newer than the cloud)" };
    }
    return { data: cloud.data, updatedAt: cloud.updatedAt, source: "cloud" };
  } catch (err) {
    if (cached?.team) return { data: cached, updatedAt: cached._savedAt, source: "device copy (cloud unreachable)" };
    throw err;
  }
}

/**
 * Make `slot` the career being played. Returns 'dashboard' (career loaded) or
 * 'setup' (empty slot: start a new team). Throws if the save can't be read,
 * so a failed load never turns into a new career over the real one.
 */
export async function openSlot(slot) {
  const { data } = await readSlotData(slot);
  resetState();
  active = slot;
  careerLoaded = true;
  rememberLastSlot(slot);
  if (data?.team) {
    hydrateState(data);
    if (state.team) return "dashboard";
  }
  return "setup";
}

/** True once a career has been loaded in this page (switching then reloads for a clean slate). */
export const hasLoadedCareer = () => careerLoaded;

/** Ask the next page load to open this slot (or a new career in it). */
export function setPendingSlot(slot) {
  try { sessionStorage.setItem(PENDING_KEY, JSON.stringify(slot)); } catch { /* ignore */ }
}
export function takePendingSlot() {
  try {
    const raw = sessionStorage.getItem(PENDING_KEY);
    sessionStorage.removeItem(PENDING_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/* Save results, for a "Saved / Not saved" indicator. */
let lastSaveResult = { ok: true, at: null, where: null, error: null };
const saveListeners = new Set();
export const getLastSaveResult = () => lastSaveResult;
export function onSaveResult(listener) {
  saveListeners.add(listener);
  return () => saveListeners.delete(listener);
}
function reportSave(result) {
  lastSaveResult = { ...result, at: new Date().toISOString() };
  saveListeners.forEach((fn) => { try { fn(lastSaveResult); } catch { /* ignore */ } });
}

/** Write the current career to the active slot. */
export async function saveActiveSlot() {
  if (state.isDemo) return { data: null, error: null, skipped: "demo" };
  if (!active) {
    reportSave({ ok: false, where: null, error: "No save slot is open" });
    return { data: null, error: "no active slot", skipped: "no-slot" };
  }
  if (!state.team) return { data: null, error: null, skipped: "no-team" };

  const saveObj = compactSave(JSON.parse(getSerializedState()));
  const summary = summarize(state);
  const slot = active;

  if (slot.location === "local") {
    const ok = writeSaveKey(slotKey(slot.id), saveObj);
    if (ok) updateLocalEntry(slot.id, { summary, updatedAt: new Date().toISOString(), name: slot.name === "New career" ? state.team.name : slot.name });
    if (ok && slot.name === "New career") active = { ...slot, name: state.team.name };
    reportSave({ ok, where: ok ? "local" : null, error: ok ? null : "Storage is full" });
    return { data: ok ? { game_data: saveObj } : null, error: ok ? null : "local save failed" };
  }

  // Cloud: keep a device copy first, then upload.
  const cachedOk = writeSaveKey(cloudCacheKey(slot.id), saveObj);
  if (slot.name === "New career") active = { ...slot, name: state.team.name };
  const res = await writeCloudSave(active, saveObj, summary);
  reportSave({ ok: !res.error, where: res.error ? (cachedOk ? "local" : null) : "cloud", error: res.error });
  return { data: res.error ? null : { game_data: saveObj }, error: res.error };
}
