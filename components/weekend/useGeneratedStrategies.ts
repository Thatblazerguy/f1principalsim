import { useEffect, useMemo, useState } from 'react';
import { buildStrategyInputs, raceWeatherOutlook } from '../../game/strategy/strategyInputs.js';
import { requestStrategies } from '../../game/strategy/strategyClient.js';

export type Conditions = 'dry' | 'wet';

export interface GeneratedSet {
  /** Generator inputs per driver (serialisable; also used for what-if runs). */
  inputs: Record<string, any>;
  /** generateStrategies() result per driver, null while running. */
  results: Record<string, any | null>;
  errors: Record<string, string>;
}

export interface GeneratedStrategies {
  dry: GeneratedSet | null;
  wet: GeneratedSet | null;
  /** Conditions the race will be run in, when known (after qualifying). */
  knownWet: boolean | null;
  rainProbability: number;
  loading: boolean;
}

/** Wet contingency plans are generated when rain is possible but not yet known. */
const WET_PLAN_THRESHOLD = 0.05;

/**
 * Runs the strategy generator for each race driver, off the main thread.
 * Inputs are rebuilt from game state each render (cheap); a JSON key of them
 * drives the effect, so the generator only reruns when something that
 * changes its answer changes (grid, setup, weather, count…).
 */
export function useGeneratedStrategies({ appState, teams, track, drivers, grid, weekendContext, count = 4, enabled = true }: {
  appState: any; teams: any[]; track: any; drivers: any[]; grid?: any[] | null; weekendContext?: any; count?: number; enabled?: boolean;
}): GeneratedStrategies {
  const outlook = raceWeatherOutlook(track, weekendContext, appState);
  const wantDry = outlook.isWet !== true;
  const wantWet = outlook.isWet === true || (outlook.isWet == null && outlook.rainProbability >= WET_PLAN_THRESHOLD);

  const build = (isWet: boolean) => {
    const inputs: Record<string, any> = {};
    drivers.forEach((d) => {
      try {
        inputs[d.name] = buildStrategyInputs({ appState, teams, track, totalLaps: track.laps, driverName: d.name, grid, weekendContext, isWet, playerTeamName: teams[0]?.name });
      } catch (err) {
        console.warn('[strategy] could not build inputs for', d.name, err);
      }
    });
    return inputs;
  };
  const dryInputs = enabled && wantDry ? build(false) : null;
  const wetInputs = enabled && wantWet ? build(true) : null;
  const key = useMemo(() => JSON.stringify([dryInputs, wetInputs, count]), [JSON.stringify(dryInputs), JSON.stringify(wetInputs), count]); // eslint-disable-line react-hooks/exhaustive-deps

  const [state, setState] = useState<{ key: string; dry: GeneratedSet | null; wet: GeneratedSet | null }>({ key: '', dry: null, wet: null });

  useEffect(() => {
    let alive = true;
    const blank = (inputs: Record<string, any> | null): GeneratedSet | null =>
      inputs ? { inputs, results: Object.fromEntries(Object.keys(inputs).map((n) => [n, null])), errors: {} } : null;
    setState({ key, dry: blank(dryInputs), wet: blank(wetInputs) });
    const run = (cond: Conditions, inputs: Record<string, any> | null) => {
      if (!inputs) return;
      Object.entries(inputs).forEach(([name, inp]) => {
        requestStrategies(inp, { count })
          .then((res) => {
            if (!alive) return;
            setState((prev) => {
              const set = prev[cond];
              if (prev.key !== key || !set) return prev;
              return { ...prev, [cond]: { ...set, results: { ...set.results, [name]: res } } };
            });
          })
          .catch((err) => {
            if (!alive) return;
            console.warn('[strategy] generation failed for', name, err);
            setState((prev) => {
              const set = prev[cond];
              if (prev.key !== key || !set) return prev;
              return { ...prev, [cond]: { ...set, errors: { ...set.errors, [name]: String(err?.message || err) } } };
            });
          });
      });
    };
    run('dry', dryInputs);
    run('wet', wetInputs);
    return () => { alive = false; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const current = state.key === key ? state : { dry: null, wet: null };
  const pendingIn = (s: GeneratedSet | null) => !!s && Object.keys(s.inputs).some((n) => !s.results[n] && !s.errors[n]);
  return {
    dry: current.dry,
    wet: current.wet,
    knownWet: outlook.isWet,
    rainProbability: outlook.rainProbability,
    loading: state.key !== key || pendingIn(current.dry) || pendingIn(current.wet),
  };
}
