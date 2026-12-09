/**
 * strategyClient.js
 * ─────────────────
 * Promise API over the strategy worker, with a main-thread fallback where
 * workers are unavailable (tests, old browsers). Results are cached by their
 * inputs: the generator is deterministic, so the same inputs always give the
 * same answer and a re-render never re-runs it.
 */
import { generateStrategies, evaluateWhatIf } from "./strategyGenerator.js";

let worker = null;
let workerFailed = false;
let nextId = 1;
const pending = new Map();
const cache = new Map();
const CACHE_MAX = 40;

function getWorker() {
  if (worker || workerFailed || typeof Worker === "undefined") return worker;
  try {
    worker = new Worker(new URL("./strategy.worker.js", import.meta.url), { type: "module" });
    worker.onmessage = (e) => {
      const { id, result, error } = e.data || {};
      const p = pending.get(id);
      if (!p) return;
      pending.delete(id);
      if (error) p.reject(new Error(error));
      else p.resolve(result);
    };
    worker.onerror = (e) => {
      // A worker that fails to load: run everything in-thread from now on
      workerFailed = true;
      worker = null;
      const waiting = [...pending.values()];
      pending.clear();
      waiting.forEach((p) => p.retry());
      e.preventDefault?.();
    };
  } catch (_) {
    workerFailed = true;
    worker = null;
  }
  return worker;
}

function runLocal(msg) {
  return new Promise((resolve, reject) => {
    // Yield a frame first so the loading state can paint
    setTimeout(() => {
      try {
        resolve(msg.kind === "generate" ? generateStrategies(msg.inputs, msg.config) : evaluateWhatIf(msg.inputs, msg.plan, msg.options));
      } catch (err) {
        reject(err);
      }
    }, 16);
  });
}

function run(msg) {
  const w = getWorker();
  if (!w) return runLocal(msg);
  return new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject, retry: () => runLocal(msg).then(resolve, reject) });
    w.postMessage({ id, ...msg });
  });
}

function cached(key, make) {
  if (cache.has(key)) return cache.get(key);
  const p = make().catch((err) => { cache.delete(key); throw err; });
  cache.set(key, p);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  return p;
}

const keyOf = (...parts) => JSON.stringify(parts);

/** Generate strategies (cached per inputs + config). */
export function requestStrategies(inputs, config = {}) {
  return cached(keyOf("g", inputs, config), () => run({ kind: "generate", inputs, config }));
}

/** Simulate a player-edited plan on the same races as the generated set (cached). */
export function requestWhatIf(inputs, plan, options = {}) {
  return cached(keyOf("w", inputs, plan, options), () => run({ kind: "whatIf", inputs, plan, options }));
}
