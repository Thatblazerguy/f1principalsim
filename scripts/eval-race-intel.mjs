/**
 * Does the race-intelligence AI race better than the rule-based AI?
 *
 *   node scripts/eval-race-intel.mjs [races=300]
 *
 * Paired quick-sim races: each seed is run twice, once with every AI team on
 * the original rule-based strategy and once with half the teams on the
 * race-intelligence models (data/raceIntelModel.js). Which half alternates by
 * seed. The score is the change in finishing position of the ML-run cars
 * against the same cars, same seed, rule-based (negative = places gained).
 */
import { state, resetAiTeams } from '../state.js';
import { calendar } from '../data/calendar.js';
import { simulateRaceEvent } from '../game/raceSimulator.js';
import { getRaceIntelStatus } from '../game/ai/raceIntelligence.js';

const N = Number(process.argv[2] || 300);
resetAiTeams();
const teams = state.aiTeams;
state.season = { ...(state.season || {}), year: 1, rules: { weather: true } };

const status = getRaceIntelStatus();
if (!status.available) {
  console.log('No race-intelligence model loaded: nothing to evaluate.');
  process.exit(0);
}

const names = teams.map((t) => t.name);
const halves = [new Set(names.filter((_, i) => i % 2 === 0)), new Set(names.filter((_, i) => i % 2 === 1))];
const deltas = [];
let mlStops = 0, ruleStops = 0, mlCars = 0, mlDsq = 0, ruleDsq = 0, mlWins = 0, ruleWins = 0;
const calls = {};

const posMap = (finishers) => new Map(finishers.map((f, i) => [f.driver.name, i + 1]));

for (let i = 0; i < N; i++) {
  const track = calendar[i % calendar.length];
  const seed = 1000 + i;
  const mlSet = halves[i % 2];
  const base = simulateRaceEvent(teams, track, track.laps, null, {}, null, 'points', { seed, mlTeams: new Set() });
  const ml = simulateRaceEvent(teams, track, track.laps, null, {}, null, 'points', { seed, mlTeams: mlSet });
  if (ml.replayData.weather === 'wet') continue; // the models only steer dry races
  const pb = posMap(base.finishers);
  const pm = posMap(ml.finishers);
  let raceDelta = 0, n = 0;
  for (const f of ml.finishers) {
    if (!mlSet.has(f.team.name)) continue;
    const b = base.finishers.find((x) => x.driver.name === f.driver.name);
    raceDelta += pm.get(f.driver.name) - pb.get(f.driver.name); n++;
    mlStops += f.stops; ruleStops += b.stops; mlCars++;
    if (f.disqualified) mlDsq++;
    if (b.disqualified) ruleDsq++;
    for (const c of f.strategyCalls || []) calls[c.kind] = (calls[c.kind] || 0) + 1;
  }
  if (mlSet.has(ml.finishers[0].team.name)) mlWins++;
  if (mlSet.has(base.finishers[0].team.name)) ruleWins++;
  deltas.push(raceDelta / n);
}

const mean = deltas.reduce((a, b) => a + b, 0) / deltas.length;
const sd = Math.sqrt(deltas.reduce((a, d) => a + (d - mean) ** 2, 0) / (deltas.length - 1));
const se = sd / Math.sqrt(deltas.length);
const better = deltas.filter((d) => d < 0).length, worse = deltas.filter((d) => d > 0).length;

console.log(`\nRace intelligence: ${status.source} model, ${status.data?.races} races / ${status.data?.laps} laps, trained ${status.trainedAt}`);
console.log(`${deltas.length} paired dry races (${N - deltas.length} wet skipped)\n`);
console.log(`Position change of ML-run cars vs same cars rule-based: ${mean >= 0 ? '+' : ''}${mean.toFixed(3)} places/car (SE ${se.toFixed(3)}; negative = better)`);
console.log(`Races where the ML half did better / worse / same: ${better} / ${worse} / ${deltas.length - better - worse}`);
console.log(`Wins for that half: ML ${mlWins} vs rule-based ${ruleWins}`);
console.log(`Stops per car: ML ${(mlStops / mlCars).toFixed(2)} vs rule-based ${(ruleStops / mlCars).toFixed(2)}`);
console.log(`Disqualifications (compound rule): ML ${mlDsq} vs rule-based ${ruleDsq}`);
console.log(`Strategy calls made by the models: ${Object.entries(calls).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}\n`);
