/**
 * Live pit-wall engine version of eval-race-intel.mjs: paired races in
 * game/LiveRaceEngine.js, half the AI teams on the race-intelligence models,
 * against the same seed with every team on the original rule-based AI.
 *
 *   node scripts/eval-race-intel-live.mjs [races=120]
 */
import { state, resetAiTeams } from '../state.js';
import { calendar } from '../data/calendar.js';
import { LiveRaceEngine } from '../game/LiveRaceEngine.js';

const N = Number(process.argv[2] || 120);
const STEP = 0.5; // seconds of race time per tick (the UI's skip-ahead uses similar steps)
resetAiTeams();
const teams = state.aiTeams;
state.season = { ...(state.season || {}), year: 1, rules: { weather: true } };

const names = teams.map((t) => t.name);
const halves = [new Set(names.filter((_, i) => i % 2 === 0)), new Set(names.filter((_, i) => i % 2 === 1))];

function run(track, seed, mlTeams) {
  const e = new LiveRaceEngine(teams, track, track.laps, null, {}, null, { seed, mlTeams });
  let guard = 0;
  while (!e.raceCompleted && guard++ < 400000) e.tick(STEP);
  return { results: e.getResults(), wet: e.isWet };
}

const deltas = [];
let mlStops = 0, ruleStops = 0, cars = 0, mlDsq = 0, ruleDsq = 0;
for (let i = 0; i < N; i++) {
  const track = calendar[i % calendar.length];
  const seed = 5000 + i;
  const mlSet = halves[i % 2];
  const base = run(track, seed, new Set());
  const ml = run(track, seed, mlSet);
  if (ml.wet) continue;
  const pos = (res) => new Map(res.map((r, k) => [r.driver.name, k + 1]));
  const pb = pos(base.results), pm = pos(ml.results);
  let d = 0, n = 0;
  for (const r of ml.results) {
    if (!mlSet.has(r.team.name)) continue;
    const b = base.results.find((x) => x.driver.name === r.driver.name);
    d += pm.get(r.driver.name) - pb.get(r.driver.name); n++;
    mlStops += r.stops ?? 0; ruleStops += b.stops ?? 0; cars++;
    if (r.disqualified) mlDsq++;
    if (b.disqualified) ruleDsq++;
  }
  deltas.push(d / n);
}

const mean = deltas.reduce((a, b) => a + b, 0) / deltas.length;
const se = Math.sqrt(deltas.reduce((a, x) => a + (x - mean) ** 2, 0) / (deltas.length - 1)) / Math.sqrt(deltas.length);
console.log(`\nLive engine: ${deltas.length} paired dry races`);
console.log(`Position change of ML-run cars: ${mean >= 0 ? '+' : ''}${mean.toFixed(3)} places/car (SE ${se.toFixed(3)}; negative = better)`);
console.log(`Better / worse / same: ${deltas.filter((x) => x < 0).length} / ${deltas.filter((x) => x > 0).length} / ${deltas.filter((x) => x === 0).length}`);
console.log(`Stops per car: ML ${(mlStops / cars).toFixed(2)} vs rule-based ${(ruleStops / cars).toFixed(2)}`);
console.log(`Disqualifications: ML ${mlDsq} vs rule-based ${ruleDsq}\n`);
