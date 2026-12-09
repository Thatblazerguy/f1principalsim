/**
 * strategy.worker.js
 * ──────────────────
 * Runs the strategy generator off the main thread. Messages:
 *   { id, kind: "generate", inputs, config }       → generateStrategies
 *   { id, kind: "whatIf", inputs, plan, options }   → evaluateWhatIf
 * Replies { id, result } or { id, error }.
 */
import { generateStrategies, evaluateWhatIf } from "./strategyGenerator.js";

self.onmessage = (e) => {
  const { id, kind, inputs, config, plan, options } = e.data || {};
  try {
    const result = kind === "generate" ? generateStrategies(inputs, config) : evaluateWhatIf(inputs, plan, options);
    self.postMessage({ id, result });
  } catch (err) {
    self.postMessage({ id, error: String(err?.message || err) });
  }
};
