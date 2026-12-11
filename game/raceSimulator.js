/**
 * raceSimulator.js  v3
 * ────────────────────
 * Lap-by-lap quick simulation of a full Grand Prix.
 *
 * Pace comes from game/paceModel.js (shared with the live race and the race
 * engineer): car ≈ two thirds of raw pace, driver ≈ one third, with tyre
 * management, consistency, racecraft and wet skill deciding the rest.
 *
 * Each lap, the whole field runs together so cars interact:
 *  - real tyre stints from each team's chosen strategy (compound offsets, wear, cliff)
 *  - fuel burn and track evolution
 *  - dirty air when following, and overtakes that need pace, racecraft and DRS
 *  - safety cars / VSCs that bunch the field and make pit stops cheap
 *  - mistakes from inconsistent drivers, start incidents, reliability failures
 */

import { state } from "../state.js";
import { applySessionWear } from "../utils/engineeringSystem.js";
import { strategies } from "../data/strategies.js";
import {
  makeRng, newRaceSeed, getRaceRules, decideRaceWeather, rollNeutralisations, inRange, DEFAULT_SC_WINDOW,
  rollStartIncidents, selectAIStrategy, rollRetirement, breaksCompoundRule, isClassified,
} from "./raceEvents.js";
import {
  buildPaceProfile,
  expectedLapTime,
  tyreLife,
  chooseNextCompound,
  parseStrategyCompounds,
  overtakeChance,
  dirtyAirPenalty,
  getOvertakingDifficulty,
  gaussian,
  attackSkill,
  defendSkill,
  withAiAggression,
  DRY_COMPOUNDS,
  pitLossOf,
  SC_PIT_FACTOR,
  VSC_PIT_FACTOR,
  COMPOUNDS,
} from "./paceModel.js";
import { parseCustomPitLaps, sanitizeCustomPitLaps, parseScWindow, strategyLabelFor } from "../utils/strategyModel.js";
import {
  QUICK_RACE_MODES, DEFAULT_APPROACH, FUEL_MODES, RISK_MODES, initialFuelDebt, fuelDelta,
  FUEL_SAVED_PER_SC_LAP, FUEL_SAVED_PER_VSC_LAP, wetnessAt, crossoverLapOf, mixedLapTime, isWetTyre,
  plannedPitDecision, scPitDecision, weatherPitDecision, windowFor, dryCompoundAfterRain,
  tyreForWetness, CROSSOVER_WETNESS,
} from "./strategy/raceStrategy.js";
import { raceIntelActive, decideAiRace } from "./ai/raceIntelligence.js";
import { makeSectorModel } from "./weekend/sectorModel.js";
import { createOrderState, issueOrder, lapEffects, applySwapLift, passAdjust, onPass, reviewLap } from "./strategy/teamOrders.js";

// ─── Utility ──────────────────────────────────────────────────────────────────

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

// ─── Objective modifiers (player only) ────────────────────────────────────────

/**
 * How hard the player's cars are driven. Pushing is quicker per lap but wears
 * the tyres faster (earlier cliff, more stops) and brings more mistakes and
 * component stress, so no objective is a free speed boost: it trades risk
 * against reward. `wear` scales tyre ageing per lap.
 */
const OBJECTIVE_MODS = {
  win:          { pace: -0.10, wear: 1.11, variance: 1.3, mistakes: 1.3, dnf: 1.2 },
  podium:       { pace: -0.05, wear: 1.055, variance: 1.15, mistakes: 1.15, dnf: 1.1 },
  points:       { pace: 0,     wear: 1.0,  variance: 1.0, mistakes: 1.0, dnf: 1.0 },
  conservative: { pace: 0.08,  wear: 0.93, variance: 0.75, mistakes: 0.7, dnf: 0.65 },
  gamble:       { pace: -0.03, wear: 1.03, variance: 1.8, mistakes: 1.25, dnf: 1.1 },
};

// ─── Strategy planning ────────────────────────────────────────────────────────

/** Turn a strategy label into a legal, condition-appropriate compound plan. */
function buildCompoundPlan(label, isWet) {
  if (isWet) {
    // A wet plan (intermediates / full wets) is used as written; anything else becomes intermediates
    const wet = parseStrategyCompounds(label).filter((c) => c === "Intermediate" || c === "Wet");
    return wet.length && wet.length === parseStrategyCompounds(label).length ? wet : ["Intermediate"];
  }
  let plan = parseStrategyCompounds(label).map((c) => (DRY_COMPOUNDS.includes(c) ? c : null));
  // Teams don't fit wet tyres on a dry track: swap them for sensible slicks
  plan = plan.map((c, i) => c || (i === 0 ? "Medium" : "Hard"));
  if (plan.length === 0) plan = ["Medium", "Hard"];
  if (new Set(plan).size < 2) plan.push(plan[0] === "Hard" ? "Medium" : "Hard");
  return plan;
}

/** Split the race into stints sized by each compound's life. Returns the pit laps. */
function planPitLaps(profile, plan, laps, jitter, rng) {
  if (plan.length < 2) return [];
  const lives = plan.map((c) => tyreLife(profile, c));
  const total = lives.reduce((a, b) => a + b, 0);
  const pits = [];
  let acc = 0;
  for (let i = 0; i < plan.length - 1; i++) {
    acc += lives[i];
    const lap = Math.round((acc / total) * laps + (rng() - 0.5) * 2 * jitter);
    pits.push(clamp(lap, 2 + i * 3, laps - 3));
  }
  return pits.sort((a, b) => a - b).filter((l, i, arr) => i === 0 || l - arr[i - 1] >= 3);
}

// ─── Battle tracking (Driver of the Week racecraft) ──────────────────────────

/**
 * Wheel-to-wheel record for one car, filled in from the overtaking model as
 * the race runs (no extra randomness, so the same seed still replays the same
 * race). A "defence" is a failed overtaking attempt against this car: the car
 * behind was close enough to try and the model said no. Consecutive attempts
 * by the same attacker (no more than BATTLE_GAP_LAPS apart) form one spell.
 * `deficit` is how much quicker the attacker's underlying pace was (s/lap).
 */
const BATTLE_GAP_LAPS = 2;
function newBattle() {
  return { attempts: 0, pressureLaps: 0, lastPressureLap: 0, passes: 0, passQuality: 0, passOdds: [], lostOnTrack: 0, spells: [], open: {} };
}
function closeSpell(car, attacker, held) {
  const sp = car.battle.open[attacker];
  if (!sp) return;
  delete car.battle.open[attacker];
  if (sp.attempts < 2 && held) return; // a single look is not a battle
  car.battle.spells.push({
    by: attacker, from: sp.from, to: sp.to, attempts: sp.attempts,
    deficit: +(sp.deficitSum / sp.attempts).toFixed(3), held, pos: sp.pos,
  });
}
function recordDefence(def, att, lap, deficit, pos) {
  const b = def.battle;
  b.attempts += 1;
  if (b.lastPressureLap !== lap) { b.pressureLaps += 1; b.lastPressureLap = lap; }
  const name = att.driver.name;
  const sp = b.open[name];
  if (sp && lap - sp.to > BATTLE_GAP_LAPS) closeSpell(def, name, true);
  const cur = b.open[name];
  if (cur) { cur.to = lap; cur.attempts += 1; cur.deficitSum += deficit; }
  else b.open[name] = { from: lap, to: lap, attempts: 1, deficitSum: deficit, pos };
}
/** Close spells nobody has renewed for a while (the attacker dropped back or pitted). */
function expireSpells(cars, lap) {
  cars.forEach((c) => {
    for (const [name, sp] of Object.entries(c.battle.open)) if (lap - sp.to > BATTLE_GAP_LAPS) closeSpell(c, name, true);
  });
}
/** Compact battle stats for the race result. */
function battleSummary(c) {
  const b = c.battle;
  for (const name of Object.keys(b.open)) closeSpell(c, name, true);
  return {
    attempts: b.attempts, pressureLaps: b.pressureLaps,
    passes: b.passes, passQuality: +b.passQuality.toFixed(3), passOdds: b.passOdds, lostOnTrack: b.lostOnTrack,
    spells: b.spells,
  };
}

function positionsOf(cars) {
  const racing = cars.filter((c) => !c.retired).sort((a, b) => a.cum - b.cum);
  const out = racing.slice();
  cars.filter((c) => c.retired).sort((a, b) => b.lapTimes.length - a.lapTimes.length).forEach((c) => out.push(c));
  const map = new Map();
  out.forEach((c, i) => map.set(c.driver.name, i + 1));
  return map;
}

// ─── Player race controls (quick race pit wall) ───────────────────────────────

/**
 * In-race settings the player can change from the quick race pit wall
 * (defined with the rest of race management in strategy/raceStrategy.js).
 * Pace mode trades lap time against mistakes and some tyre wear; tyre
 * management trades lap time against tyre wear only. Both stack on the
 * race objective (OBJECTIVE_MODS).
 */
export { QUICK_RACE_MODES };

/** Recompute a car's per-lap modifiers from its objective, modes and risk tolerance. */
function applyModes(c) {
  const pm = QUICK_RACE_MODES.pace[c.paceMode] || QUICK_RACE_MODES.pace.Balanced;
  const tm = QUICK_RACE_MODES.tyres[c.tyreMode] || QUICK_RACE_MODES.tyres.Normal;
  c.stratPace = c.obj.pace + pm.pace + tm.pace;
  c.wearRate = c.obj.wear * pm.wear * tm.wear;
  c.mistakeMult = c.obj.mistakes * pm.mistakes * (c.risk?.mistakes ?? 1);
}

/** A confirmed strategy's tyres made legal for the conditions the race starts in. */
function legalStrategyPlan(sp, isWet, sprint) {
  let comps = (sp.compounds || []).filter((c) => COMPOUNDS[c]);
  if (!comps.length) comps = ["Medium", "Hard"];
  if (sprint) return [isWet ? (isWetTyre(comps[0]) ? comps[0] : "Intermediate") : (isWetTyre(comps[0]) ? "Medium" : comps[0])];
  if (isWet) return [isWetTyre(comps[0]) ? comps[0] : "Intermediate", ...comps.slice(1).filter((c) => !isWetTyre(c))];
  comps = comps.map((c, i) => (isWetTyre(c) ? (i === 0 ? "Medium" : "Hard") : c));
  if (new Set(comps).size < 2) comps.push(comps[0] === "Hard" ? "Medium" : "Hard");
  return comps;
}

// ─── Main Simulation ──────────────────────────────────────────────────────────

/**
 * QuickRaceSim — the quick simulation as a lap-by-lap stepper.
 *
 * `new QuickRaceSim(...)` sets up the field, grid and start exactly as the
 * one-shot simulation always did; `step()` runs one lap; `finish()` applies
 * post-race rules and returns { finishers, replayData }. Player commands
 * (pace mode, tyre management, box calls, pit-lap changes) take effect from
 * the next lap. Commands are logged with the lap they were given on, so the
 * same seed plus the same command log replays the same race (that is how an
 * interrupted race resumes after a page refresh).
 *
 * @param {Array}  teams                   All teams (player first, then AI)
 * @param {object} track                   Calendar track object
 * @param {number} laps                    Race distance in laps
 * @param {Array}  [qualifyingGrid=null]   Pre-sorted qualifying grid
 * @param {object} [playerSelectedStrategies={}]  Player driver name → strategy id
 * @param {object} [weekendContext=null]   Pre-calculated performance context
 * @param {string} [selectedObjective]     Player's race objective id
 * @param {object} [options]               { seed, sprint, mlTeams, strategy } — the same seed replays the same race;
 *                                         sprint: short race, no mandatory stop;
 *                                         strategy: the confirmed pre-race strategy (strategy/raceStrategy.js
 *                                         snapshotStrategy): per-driver plans and the race's weather;
 *                                         mlTeams: Set of team names whose AI uses the race-intelligence
 *                                         models (evaluation only; default: every AI team)
 */
export class QuickRaceSim {
  constructor(
    teams,
    track,
    laps,
    qualifyingGrid = null,
    playerSelectedStrategies = {},
    weekendContext = null,
    selectedObjective = 'points',
    options = {}
  ) {
    playerSelectedStrategies = playerSelectedStrategies || {};
    const roundStrategies = track.round ? (strategies[track.round] || []) : [];
    this.track = track;
    this.laps = laps;
    this.options = options;
    this.selectedObjective = selectedObjective;

    // ── Seed, rules and race-wide conditions (shared with the live race) ──────
    const seed = options.seed ?? weekendContext?.raceSeed ?? newRaceSeed();
    const rng = makeRng(seed);
    const rules = getRaceRules(state);
    const isWet = decideRaceWeather(track, weekendContext, rules, rng);
    const difficulty = getOvertakingDifficulty(track);
    const { scRange, vscRange } = rollNeutralisations(laps, rules, rng, track);
    const useML = raceIntelActive(state) && !options.sprint; // sprints have no mandatory stop
    Object.assign(this, { seed, rng, rules, isWet, difficulty, scRange, vscRange, useML });

    // ── Confirmed pre-race strategy (Race Strategy Room) ─────────────────────
    // Races without one (older saves, races already under way) run exactly as before.
    const strat = options.strategy || null;
    const change = strat?.weather?.change || null;
    const changeFits = change && ((change.kind === "rain" && !isWet) || (change.kind === "drying" && isWet));
    this.strategyMode = Boolean(strat);
    this.weather = changeFits && !options.sprint ? { startWet: isWet, change } : null;
    this.crossoverLap = this.weather ? crossoverLapOf(this.weather, laps) : null;
    this.wetNow = isWet;
    this.wetness = isWet ? 1 : 0;
    const stratRng = makeRng(`${seed}:strategy`);

    // ── Build the field ───────────────────────────────────────────────────────
    const cars = teams.flatMap((team) =>
      team.drivers.map((driver) => {
        let chosenStrat = null;
        const playerPick = strategyLabelFor(playerSelectedStrategies, driver.name, isWet);
        if (playerPick) {
          chosenStrat = roundStrategies.find((s) => s.id === playerPick) || { label: String(playerPick), winModifier: 0.05, riskModifier: 0.01 };
        } else if (roundStrategies.length > 0) {
          chosenStrat = selectAIStrategy(roundStrategies, team, rng, rules);
        }
        const isPlayer = Boolean(team.isPlayerTeam) || playerPick !== undefined;
        // Strategy labels used to carry a raw "winModifier" pace bonus; pace now
        // comes only from the tyre plan itself. The risk of a gamble stays.
        const riskMod = chosenStrat?.riskModifier ?? 0;
        const obj = isPlayer ? (OBJECTIVE_MODS[selectedObjective] || OBJECTIVE_MODS.points) : OBJECTIVE_MODS.points;

        let profile = buildPaceProfile({ team, driver, track, isWet, weekendContext, appState: state });
        if (!isPlayer && rules.aiAggression) {
          // Season setting: aggressive AI races harder (better attacks and defence) but errs more
          profile = withAiAggression(profile, rules);
        }
        // Changing weather: every car carries a dry and a wet profile and switches with the track
        let profiles = null;
        if (this.weather) {
          let other = buildPaceProfile({ team, driver, track, isWet: !isWet, weekendContext, appState: state });
          if (!isPlayer && rules.aiAggression) other = withAiAggression(other, rules);
          profiles = isWet ? { dry: other, wet: profile } : { dry: profile, wet: other };
        }
        const sp = isPlayer && strat ? strat.plans?.[driver.name] || null : null;
        const spApproach = sp ? { ...DEFAULT_APPROACH, ...(sp.approach || {}) } : null;
        const spRisk = spApproach ? RISK_MODES[spApproach.risk] || RISK_MODES.Normal : null;

        let plan;
        let pitLaps;
        let scWindow = DEFAULT_SC_WINDOW;
        if (sp) {
          // The confirmed plan, as chosen: compounds, pit laps and windows (made legal for the conditions)
          plan = legalStrategyPlan(sp, isWet, options.sprint);
          pitLaps = options.sprint || isWet ? [] : (sanitizeCustomPitLaps(sp.pitLaps, laps, plan.length) || planPitLaps(profile, plan, laps, 1, rng));
        } else {
          // Sprints are flat-out on one set: no mandatory stop, pick the tyre that lasts the distance
          plan = options.sprint
            ? [isWet ? "Intermediate" : (tyreLife(profile, "Soft") >= laps ? "Soft" : "Medium")]
            : buildCompoundPlan(chosenStrat?.label, isWet);
          // A custom plan from the weekend strategy workstation carries its own pit
          // laps (and, for a safety-car play, how far ahead a stop may come forward)
          const customPits = isPlayer && !options.sprint ? sanitizeCustomPitLaps(parseCustomPitLaps(chosenStrat?.label), laps, plan.length) : null;
          pitLaps = options.sprint ? [] : customPits || (isWet ? [] : planPitLaps(profile, plan, laps, isPlayer ? 1 : 3, rng));
          scWindow = (customPits && parseScWindow(chosenStrat?.label)) || DEFAULT_SC_WINDOW;
        }

        // Risky strategies can bite: a stop-go style time loss or a retirement
        const riskTriggered = rng() < riskMod;
        const riskOutcome = riskTriggered ? (rng() < 0.3 ? "DNF" : "+35s") : null;

        // Reliability (same model as the live race)
        const stress = (riskMod >= 0.05 ? 1.2 : 1.0) * obj.dnf * (spRisk?.dnf ?? 1);
        const failure = rollRetirement({ team, driver, isPlayer, laps, rules, stress, appState: state, rng, highRisk: riskMod >= 0.05 });
        let dnfLap = failure?.lap ?? null;
        let dnfReason = failure?.reason ?? null;
        if (riskOutcome === "DNF" && !dnfLap) {
          dnfLap = 1 + Math.floor(rng() * laps);
          dnfReason = "Collision damage";
        }

        const car = {
          driver,
          team,
          isPlayer,
          profile,
          profiles,
          plan,
          pitLaps,
          scWindow,
          planIdx: 0,
          compound: plan[0],
          tyreAge: 0,
          usedCompounds: [plan[0]],
          stints: [{ compound: plan[0], startLap: 1, endLap: null }],
          obj,
          paceMode: 'Balanced',
          tyreMode: 'Normal',
          boxRequest: null,
          stratPace: obj.pace,
          wearRate: obj.wear,
          mistakeMult: obj.mistakes,
          varianceMult: (1 + riskMod * 2) * obj.variance,
          riskOutcome,
          dnfLap,
          dnfReason,
          gridPos: 0,
          cum: 0,
          lapTimes: [],
          cumulativeTimes: [],
          sectorTimes: [],
          stops: 0,
          retired: false,
          mistakes: 0,
          overtakes: 0,
          battle: newBattle(),
          scStop: false,
          incident: 0,
          narrative: profile.narrative,
          mlCalls: [],
          stratCalls: [],
          instruction: null, // team orders: DEFEND | PUSH | MANAGE (strategy/teamOrders.js)
          wetThreshold: this.weather && !sp ? (this.weather.change.kind === "rain" ? 0.24 + stratRng() * 0.3 : 0.18 + stratRng() * 0.26) : null,
        };
        if (sp) {
          car.stratPlan = true;
          car.plannedSnapshot = { compounds: plan.slice(), pitLaps: pitLaps.slice() };
          car.windows = isWet || options.sprint ? null : (sp.windows || []).map((w) => ({ ...w }));
          car.scPolicy = sp.scPolicy || "window";
          car.wetCall = sp.wetCall || "Crossover";
          car.paceMode = QUICK_RACE_MODES.pace[spApproach.pace] ? spApproach.pace : "Balanced";
          car.tyreMode = QUICK_RACE_MODES.tyres[spApproach.tyres] ? spApproach.tyres : "Normal";
          car.fuelMode = FUEL_MODES[spApproach.fuel] ? spApproach.fuel : "Standard";
          car.fuelDebt = initialFuelDebt(car.fuelMode, laps);
          car.risk = spRisk;
          car.attackBonus = spRisk.attack;
          car.defendBonus = spRisk.defend;
          car.varianceMult *= spRisk.variance;
          // A used set (none new left of the starting compound) starts with laps on it
          if (sp.startAge > 0 && plan[0] === sp.compounds?.[0]) car.tyreAge = sp.startAge;
          applyModes(car);
        }
        return car;
      })
    );
    this.cars = cars;

    // ── Grid ──────────────────────────────────────────────────────────────────
    if (qualifyingGrid?.length) {
      cars.forEach((c) => {
        const idx = qualifyingGrid.findIndex((e) => e.driver?.name === c.driver.name);
        c.gridPos = idx < 0 ? qualifyingGrid.length : idx;
      });
    } else {
      // No qualifying session: grid by single-lap pace with a little noise
      [...cars]
        .map((c) => ({ c, k: c.profile.staticDelta + gaussian(rng) * 0.25 }))
        .sort((a, b) => a.k - b.k)
        .forEach(({ c }, i) => { c.gridPos = i; });
    }
    cars.forEach((c) => { c.cum = c.gridPos * 0.25; }); // staggered grid slots

    // ── Start ─────────────────────────────────────────────────────────────────
    const startIncidents = rollStartIncidents(cars.map((c) => ({ name: c.driver.name, gridPos: c.gridPos })), rng);
    cars.forEach((c) => {
      const launchSkill = 1 + (85 - c.profile.racecraft) * 0.03;
      c.launch = gaussian(rng) * 0.35 * Math.max(0.4, launchSkill);
      c.incident = startIncidents.get(c.driver.name) || 0;
    });

    this.snapshots = [];
    this.events = [];
    this.lap = 0;
    this.commandLog = [];
    this.result = null;
    // Team orders (own random stream: a race without orders runs exactly as before)
    this.orders = createOrderState(seed);
    // Sector splits use their own RNG so they never change the race
    this.sectorModel = makeSectorModel(track, teams);
    this.sectorRng = makeRng(`${seed}:sectors`);
  }

  get finished() {
    return this.lap >= this.laps;
  }

  /** Current neutralisation: "SC" | "VSC" | null, for the lap just run. */
  get neutralisation() {
    const lap = Math.max(1, this.lap);
    return inRange(this.scRange, lap) ? "SC" : inRange(this.vscRange, lap) ? "VSC" : null;
  }

  carOf(name) {
    return this.cars.find((c) => c.driver.name === name) || null;
  }

  /**
   * Player command, effective from the next lap. Returns true if applied.
   *  PACE  Push | Balanced | Conserve       TYRES  Attack | Normal | Preserve
   *  BOX   compound (pit at the end of the next lap)   CANCEL_BOX
   *  PIT_LAP  lap number for the next planned stop     NEXT_COMPOUND  compound for the next stop
   *  ORDER  team order: HOLD | SWAP | RACE | DEFEND | PUSH | MANAGE | CLEAR (strategy/teamOrders.js)
   */
  command(driverName, cmd, value, { log = true } = {}) {
    const c = this.carOf(driverName);
    if (!c || !c.isPlayer || c.retired || this.finished) return false;
    const lapsLeft = this.laps - this.lap;
    let ok = true;
    if (cmd === 'PACE' && QUICK_RACE_MODES.pace[value]) c.paceMode = value;
    else if (cmd === 'TYRES' && QUICK_RACE_MODES.tyres[value]) c.tyreMode = value;
    else if (cmd === 'BOX' && lapsLeft > 1) c.boxRequest = value || chooseNextCompound(c.profile, lapsLeft, c.usedCompounds, { lap: this.lap, totalLaps: this.laps });
    else if (cmd === 'CANCEL_BOX') c.boxRequest = null;
    else if (cmd === 'PIT_LAP') {
      const target = clamp(Math.round(Number(value)), this.lap + 1, this.laps - 2);
      if (!Number.isFinite(target)) ok = false;
      else if (c.pitLaps.length) c.pitLaps[0] = target;
      else c.pitLaps = [target];
      c.pitLaps.sort((a, b) => a - b);
    } else if (cmd === 'ORDER') {
      ok = issueOrder(this, c, value);
    } else if (cmd === 'NEXT_COMPOUND' && value) {
      c.plan = c.plan.slice(0, c.planIdx + 1).concat([value], c.plan.slice(c.planIdx + 2));
    } else ok = false;
    if (!ok) return false;
    applyModes(c);
    if (log) this.commandLog.push({ lap: this.lap, driver: driverName, cmd, value: value ?? null });
    return true;
  }

  /** Re-apply a logged command list (same seed) up to `toLap`, for resuming an interrupted race. */
  replay(commandLog = [], toLap = 0) {
    const queue = [...commandLog].sort((a, b) => a.lap - b.lap);
    let qi = 0;
    const applyDue = () => {
      while (qi < queue.length && queue[qi].lap <= this.lap) {
        const c = queue[qi++];
        this.command(c.driver, c.cmd, c.value);
      }
    };
    while (this.lap < toLap && !this.finished) {
      applyDue();
      this.step();
    }
    applyDue();
    return this;
  }

  /** Run one lap of the race. */
  step() {
    if (this.finished) return;
    const { cars, laps, track, rng, scRange, vscRange, difficulty, useML, isWet, snapshots, events, options } = this;
    const lap = ++this.lap;
    const sc = inRange(scRange, lap);
    const vsc = inRange(vscRange, lap);
    const posBefore = positionsOf(cars);

    // Retirements at the start of the lap
    cars.forEach((c) => {
      if (!c.retired && c.dnfLap === lap) {
        c.retired = true;
        c.stints[c.stints.length - 1].endLap = lap - 1;
        events.push({ type: 'DNF', driver: c.driver.name, team: c.team.name, lap, reason: c.dnfReason || 'Retired', pos: posBefore.get(c.driver.name) });
      }
    });

    // Neutralisations (events only; the windows were rolled at the start)
    if (scRange && lap === scRange[0]) events.push({ type: 'SAFETY_CAR', kind: 'SC', phase: 'deployed', lap, until: scRange[1] });
    if (scRange && lap === scRange[1] + 1) events.push({ type: 'SAFETY_CAR', kind: 'SC', phase: 'in', lap });
    if (vscRange && lap === vscRange[0]) events.push({ type: 'SAFETY_CAR', kind: 'VSC', phase: 'deployed', lap, until: vscRange[1] });
    if (vscRange && lap === vscRange[1] + 1) events.push({ type: 'SAFETY_CAR', kind: 'VSC', phase: 'in', lap });

    // Changing weather: track wetness this lap, and the profile every car runs on
    const weather = this.weather;
    const w = weather ? wetnessAt(weather, lap) : (isWet ? 1 : 0);
    const wNext = weather ? wetnessAt(weather, lap + 1) : w;
    const peak = weather?.change?.peak ?? w;
    if (weather) {
      this.wetness = w;
      const wetNow = w >= 0.5;
      if (wetNow !== this.wetNow) {
        this.wetNow = wetNow;
        cars.forEach((c) => { if (c.profiles) c.profile = wetNow ? c.profiles.wet : c.profiles.dry; });
      }
      if (lap === weather.change.lap) events.push({ type: 'WEATHER', kind: weather.change.kind, lap, intensity: weather.change.intensity || null });
      if (lap === this.crossoverLap) events.push({ type: 'WEATHER', kind: 'crossover', lap, to: weather.change.kind === 'rain' ? 'wet' : 'dry' });
    }
    const restartLap = this.strategyMode && ((scRange && lap === scRange[1] + 1) || (vscRange && lap === vscRange[1] + 1));

    const order = cars.filter((c) => !c.retired).sort((a, b) => a.cum - b.cum);
    const lapsLeft = laps - lap;
    // Tyre life from the model for that tyre type (inters keep their wet-track life while the track dries)
    const lifeOf = (car, comp) => tyreLife(weather && car.profiles ? (isWetTyre(comp) ? car.profiles.wet : car.profiles.dry) : car.profile, comp);
    // Race order without the time lost in a stop made last lap (who is really ahead), for strategy calls
    const hasPlans = cars.some((c) => c.stratPlan);
    const adjCum = (x) => x.cum - (x.lastPit?.lap === lap - 1 ? x.lastPit.loss : 0);
    const adjOrder = hasPlans ? [...order].sort((a, b) => adjCum(a) - adjCum(b)) : null;
    // Does a tyre suit the conditions? With changing weather each car goes by its
    // own wet/dry call (set below), not the track-wide flag, so a routine stop
    // never fits a tyre the car's weather call would take straight off again.
    const wantsWet = (car) => (weather && car?.wantWet != null ? car.wantWet : this.wetNow);
    const condOk = (comp, car) => !comp || (wantsWet(car) ? isWetTyre(comp) : !isWetTyre(comp));
    const fitConditions = (car, comp, lapsToGo) => {
      if (!weather || condOk(comp, car)) return comp;
      if (car.wantWet) return isWetTyre(car.compound) ? car.compound : tyreForWetness(Math.max(w, CROSSOVER_WETNESS), peak) === "Wet" ? "Wet" : "Intermediate";
      return dryCompoundAfterRain(car.profiles?.dry || car.profile, null, lapsToGo, car.usedCompounds, lap, laps);
    };

    // 1. Each car's intended lap (pace, tyres, fuel, noise, mistakes, pit)
    order.forEach((c, i) => {
      const life = lifeOf(c, c.compound);
      let planned = c.pitLaps[0] === lap;
      const forced = c.tyreAge > life * 1.25 && lapsLeft > 3;
      // Under a safety car, stops are cheap: take them if one is due soon
      const nextPlanned = c.pitLaps[0];
      let scOpportunity = (sc || vsc) && lapsLeft > 5 && c.tyreAge >= 6 && (
        (nextPlanned && nextPlanned - lap <= c.scWindow) ||
        (!nextPlanned && c.tyreAge > life * 0.6 && lapsLeft > 8)
      );

      // Changing weather: switch tyres by the car's wet call (players) or temperament (AI)
      c.weatherTyre = weather
        ? weatherPitDecision({ compound: c.compound, w, wNext, peak, call: c.wetCall, threshold: c.stratPlan ? null : c.wetThreshold, lapsLeft })
        : null;
      if (weather) c.wantWet = isWetTyre(c.compound) ? c.weatherTyre !== 'dry' : Boolean(c.weatherTyre);

      // A car on a confirmed plan: its strategy decides the stop around the planned window
      let stratPit = false;
      c.pitReplace = false;
      c.pitReason = null;
      if (c.stratPlan && !options.sprint) {
        planned = false;
        scOpportunity = false;
        const holdForWeather = weather && !isWetTyre(c.compound) && w >= 0.2;
        if (!c.weatherTyre && !holdForWeather && !isWetTyre(c.compound) && lapsLeft > 2) {
          const target = c.pitLaps[0] ?? null;
          const win = windowFor(c.windows, target);
          const wearFrac = c.tyreAge / life;
          const nextComp = (condOk(c.plan[c.planIdx + 1], c) && c.plan[c.planIdx + 1]) || chooseNextCompound(c.profile, lapsLeft, c.usedCompounds, { lap, totalLaps: laps });
          const usedDry = new Set(c.usedCompounds.filter((x) => DRY_COMPOUNDS.includes(x)));
          const needsCompound = !isWet && !c.usedCompounds.some(isWetTyre) && usedDry.size < 2;
          if (sc || vsc) {
            const lossUnder = pitLossOf(c.profile) * (sc ? SC_PIT_FACTOR : VSC_PIT_FACTOR);
            const placesLost = order.slice(i + 1).filter((b) => b.cum - c.cum < lossUnder + 0.5).length;
            const d = scPitDecision({
              policy: c.scPolicy, lap, lapsLeft, tyreAge: c.tyreAge, wearFrac, nextStop: target, window: win,
              needsCompound, placesLost, freshCanFinish: tyreLife(c.profile, nextComp) * 1.1 >= lapsLeft,
            });
            if (d) { stratPit = true; c.pitReplace = d.replaces; c.pitReason = sc ? 'sc' : 'vsc'; }
          } else if (target != null) {
            const k = adjOrder.indexOf(c);
            const ah = k > 0 ? adjOrder[k - 1] : null;
            const bh = k < adjOrder.length - 1 ? adjOrder[k + 1] : null;
            const pitted = (x) => x.lastPit?.lap === lap - 1;
            const tOld = expectedLapTime(c.profile, { compound: c.compound, tyreAge: c.tyreAge + 1, lap, totalLaps: laps });
            const tNew = expectedLapTime(c.profile, { compound: nextComp, tyreAge: 1, lap, totalLaps: laps });
            const d = plannedPitDecision({
              lap, target, window: win, wearFrac, lapsLeft,
              undercutGain: Math.max(0, (tOld - tNew) * 2 - 0.4),
              ahead: ah ? { gap: adjCum(c) - adjCum(ah), pittedLastLap: pitted(ah), sameStops: ah.stops - (pitted(ah) ? 1 : 0) === c.stops } : null,
              behind: bh ? { gap: adjCum(bh) - adjCum(c), pittedLastLap: pitted(bh), sameStops: bh.stops - (pitted(bh) ? 1 : 0) === c.stops } : null,
            });
            if (d?.pit) { stratPit = true; c.pitReason = d.kind; }
            else if (d?.extend) {
              c.pitLaps[0] = lap + 1;
              c.stratCalls.push({ lap, kind: 'overcut' });
              events.push({ type: 'STRATEGY', driver: c.driver.name, team: c.team.name, lap, kind: 'overcut' });
            }
          }
        }
      }
      if (c.weatherTyre) c.pitReason = 'weather';
      // AI cars: the race-intelligence models can bring a stop forward
      // (undercut, cover, safety car) or hold a planned one for an overcut.
      let mlPit = false;
      if (useML && !c.isPlayer && !isWet && !(weather && w > 0) && lapsLeft > 2 && (!options.mlTeams || options.mlTeams.has(c.team.name))) {
        const ahead = order[i - 1] || null;
        const behind = order[i + 1] || null;
        const lifeOf = (x) => tyreLife(x.profile, x.compound);
        const lapOf = (x) => expectedLapTime(x.profile, { compound: x.compound, tyreAge: x.tyreAge, lap, totalLaps: laps });
        const myLap = lapOf(c);
        const d = decideAiRace({
          tyreAge: c.tyreAge, life, compound: c.compound, usedCompounds: c.usedCompounds,
          position: i + 1, field: order.length,
          nextStopIn: c.pitLaps.length ? c.pitLaps[0] - lap : null,
          stopsAfter: Math.max(0, c.pitLaps.length - 1),
          gapAhead: ahead ? c.cum - ahead.cum : null,
          gapBehind: behind ? behind.cum - c.cum : null,
          ahead: ahead ? { tyreAge: ahead.tyreAge, life: lifeOf(ahead), compound: ahead.compound, usedCompounds: ahead.usedCompounds, pitting: false, justPitted: ahead.lastPit?.lap === lap - 1, profile: ahead.profile, paceDelta: lapOf(ahead) - myLap } : null,
          behind: behind ? { tyreAge: behind.tyreAge, life: lifeOf(behind), compound: behind.compound, justPitted: behind.lastPit?.lap === lap - 1, profile: behind.profile, paceDelta: lapOf(behind) - myLap } : null,
          profile: c.profile,
        }, { lap, totalLaps: laps, sc, vsc, isWet, difficulty, trackTemp: track.trackTemp ?? 35 });
        if (d?.pit && ["undercut", "cover", "safety-car", "rule", "worn"].includes(d.kind) && c.tyreAge >= 4) {
          mlPit = true;
          c.mlCalls.push({ lap, kind: d.kind });
        } else if (d?.kind === "overcut" && planned && c.tyreAge < life * 0.9 && c.pitLaps[0] < laps - 4) {
          planned = false; // stay out one more lap and push on the clear track
          c.pitLaps[0] += 1;
          c.mlCalls.push({ lap, kind: "overcut" });
        }
      }
      // Changing weather: no routine stop for a tyre type the car is about to
      // leave (worn inters a few laps before slicks, or the reverse), unless the
      // tyre is gone
      if (weather && !c.weatherTyre && c.tyreAge < life * 1.6) {
        const soon = wetnessAt(weather, lap + 3);
        const leavingWet = isWetTyre(c.compound) && weather.change.kind === 'drying' && soon <= CROSSOVER_WETNESS + 0.08;
        const leavingDry = !isWetTyre(c.compound) && weather.change.kind === 'rain' && soon >= CROSSOVER_WETNESS - 0.08;
        if (leavingWet || leavingDry) { planned = false; scOpportunity = false; mlPit = false; stratPit = false; if (!c.boxRequest) c.pitReason = null; }
      }
      const forcedNow = forced && !(weather && !c.weatherTyre && c.tyreAge < life * 1.6 && (
        (isWetTyre(c.compound) && weather.change.kind === 'drying' && wetnessAt(weather, lap + 3) <= CROSSOVER_WETNESS + 0.08)
        || (!isWetTyre(c.compound) && weather.change.kind === 'rain' && wetnessAt(weather, lap + 3) >= CROSSOVER_WETNESS - 0.08)));
      // The player's box call from the pit wall
      const boxCall = Boolean(c.isPlayer && c.boxRequest);
      if (boxCall) c.pitReason = 'box';
      else if (forcedNow && !c.pitReason) c.pitReason = 'worn';
      c.pitting = (planned || forcedNow || scOpportunity || mlPit || boxCall || stratPit || Boolean(c.weatherTyre)) && lapsLeft > 1;
      if (c.pitting && c.stratPlan && c.pitReason && c.pitReason !== 'box') {
        c.stratCalls.push({ lap, kind: c.pitReason });
        if (c.pitReason !== 'planned') events.push({ type: 'STRATEGY', driver: c.driver.name, team: c.team.name, lap, kind: c.pitReason });
      }

      const lapState = { compound: c.compound, tyreAge: c.tyreAge, lap, totalLaps: laps };
      let t = (weather ? mixedLapTime(c.profiles, w, lapState) : expectedLapTime(c.profile, lapState)) + c.stratPace;
      if (c.fuelMode) t += fuelDelta(c.fuelMode, lap, laps, c.fuelDebt);
      if (restartLap && c.tyreAge > life * 0.6) t += 0.4; // old tyres are slow to come back in after a neutralisation
      // Team orders (push / manage / defend): neutral for every car without one
      const ofx = lapEffects(this, c, order, i, { sc, vsc, wet: weather ? w >= 0.36 : isWet, life });
      c.orderFx = ofx;
      t += ofx.pace;
      c.expT = t; // underlying pace this lap, before noise — what decides a pass
      t += clamp(gaussian(rng) * c.profile.noiseSigma * c.varianceMult, -3 * c.profile.noiseSigma, 3 * c.profile.noiseSigma);
      if (!sc && !vsc && rng() < c.profile.mistakeChance * c.mistakeMult * ofx.mistakes) {
        const loss = 0.6 + rng() * 1.9;
        t += loss;
        c.mistakes++;
        if (c.isPlayer || i < 10) events.push({ type: 'MISTAKE', driver: c.driver.name, team: c.team.name, lap, loss: +loss.toFixed(1) });
      }
      if (lap === 1 && c.incident) events.push({ type: 'INCIDENT', driver: c.driver.name, team: c.team.name, lap, loss: +c.incident.toFixed(1) });
      if (lap === 1) t += c.launch + c.incident + 1.5;
      if (sc) t = Math.max(t, c.profile.baseTime * 1.35);
      if (vsc) t *= 1.3;
      if (c.pitting) {
        c.pitLoss = pitLossOf(c.profile) * (sc ? SC_PIT_FACTOR : vsc ? VSC_PIT_FACTOR : 1) + rng() * 1.2;
        t += c.pitLoss;
      }
      c.t = t;
      c.startCum = c.cum;
      c.newCum = c.cum + t;
    });

    // Swap order: the lead car lifts once every car's lap (and pit call) is known
    if (this.orders.active) applySwapLift(this, order, { sc, vsc });

    // 2. Traffic: dirty air and overtakes (not under neutralisation)
    expireSpells(cars, lap);
    if (!sc && !vsc) {
      for (let i = 1; i < order.length; i++) {
        const c = order[i];
        if (c.pitting) continue;
        const ahead = order[i - 1];
        const gapStart = c.startCum - ahead.startCum;
        if (!ahead.pitting) {
          c.t += dirtyAirPenalty(gapStart, difficulty);
          c.newCum = c.startCum + c.t;
        }
        // Try to pass each car we'd otherwise run into, nearest first
        for (let j = i - 1; j >= 0; j--) {
          const a = order[j];
          if (a.pitting) continue;
          if (c.newCum >= a.newCum + 0.2) break;
          let p = overtakeChance({
            paceAdvantage: a.expT - c.expT,
            attackerRacecraft: attackSkill(c.profile),
            defenderRacecraft: defendSkill(a.profile),
            difficulty: lap === 1 ? difficulty * 0.6 : difficulty,
            drs: lap > 2 && (c.startCum - a.startCum) < 1.0,
            tyreAgeDelta: a.tyreAge - c.tyreAge,
          });
          // Risk tolerance on a confirmed plan: attack harder / defend harder
          if (c.attackBonus || a.defendBonus) p = clamp(p + (c.attackBonus || 0) - (a.defendBonus || 0), 0.02, 0.95);
          // Team orders: teammates holding station don't attack; a swap makes the lead car yield
          const ord = passAdjust(this, c, a, p);
          if (ord?.hold) {
            c.newCum = Math.max(c.newCum, a.newCum + 0.3 + this.orders.rng() * 0.3);
            break;
          }
          if (ord) p = ord.p;
          if (rng() < p) {
            if (c.newCum > a.newCum - 0.1) c.newCum = a.newCum - 0.1 - rng() * 0.2;
            if (ord) onPass(this, c, a, ord.swap);
            if (ord?.swap) {
              events.push({ type: 'OVERTAKE', driver: c.driver.name, team: c.team.name, victim: a.driver.name, victimTeam: a.team.name, lap, pos: j + 1, teamOrder: true });
            } else if (lap > 1) {
              c.overtakes++;
              c.battle.passes++;
              c.battle.passQuality += 1 - p; // a pass the model rated unlikely is worth more
              c.battle.passOdds.push(Math.round(p * 100) / 100);
              a.battle.lostOnTrack++;
              if (a.battle.open[c.driver.name]) a.battle.open[c.driver.name].to = lap;
              closeSpell(a, c.driver.name, false);
              if (c.isPlayer || a.isPlayer || j < 10) events.push({ type: 'OVERTAKE', driver: c.driver.name, team: c.team.name, victim: a.driver.name, victimTeam: a.team.name, lap, pos: j + 1 });
            }
          } else {
            c.newCum = a.newCum + 0.25 + rng() * 0.3;
            if (lap > 1) recordDefence(a, c, lap, a.expT - c.expT, j + 1);
            break;
          }
        }
        c.t = c.newCum - c.startCum;
      }
    }

    // 3. Safety car bunches the field (gaps shrink but order is kept)
    if (sc) {
      const byNew = [...order].sort((a, b) => a.newCum - b.newCum);
      for (let i = 1; i < byNew.length; i++) {
        const gap = byNew[i].newCum - byNew[i - 1].newCum;
        byNew[i].newCum = byNew[i - 1].newCum + Math.max(0.6, gap * 0.35);
      }
      byNew.forEach((c) => { c.t = c.newCum - c.startCum; });
    }

    // 4. Commit the lap
    order.forEach((c) => {
      c.cum = c.newCum;
      c.lapTimes.push(c.t);
      c.cumulativeTimes.push(c.cum);
      c.sectorTimes.push(this.sectorModel.split(c.t, c.team, this.sectorRng));
      c.tyreAge += (c.wearRate || 1) * (c.orderFx?.wear ?? 1);
      if (c.fuelDebt > 0 && (sc || vsc)) c.fuelDebt = Math.max(0, c.fuelDebt - (sc ? FUEL_SAVED_PER_SC_LAP : FUEL_SAVED_PER_VSC_LAP));
      if (c.pitting) {
        const from = c.compound;
        // This stop replaces the next planned one (even if we came in early)
        if (c.pitLaps.length && (c.pitReplace || c.pitLaps[0] <= lap + c.scWindow)) c.pitLaps.shift();
        c.pitLaps = c.pitLaps.filter((l) => l > lap + 3);
        const requested = c.isPlayer && c.boxRequest ? c.boxRequest : null;
        const planned = c.plan[c.planIdx + 1];
        const weatherNext = c.weatherTyre
          ? (c.weatherTyre === 'dry' ? dryCompoundAfterRain(c.profiles?.dry || c.profile, planned, laps - lap, c.usedCompounds, lap, laps) : c.weatherTyre)
          : null;
        const plannedOk = planned && condOk(planned, c) && (c.pitLaps.length > 0 || lifeOf(c, planned) * 1.15 >= laps - lap);
        const next = weatherNext
          || requested
          || (plannedOk
            ? planned
            : fitConditions(c, chooseNextCompound(c.profile, laps - lap, c.usedCompounds, { lap, totalLaps: laps }), laps - lap));
        if (requested && !weatherNext) {
          c.plan = c.plan.slice(0, c.planIdx + 1).concat([requested], c.plan.slice(c.planIdx + 2));
          c.boxRequest = null;
        } else if (next !== planned && (weatherNext || (planned && !condOk(planned, c)))) {
          // A tyre the conditions forced: keep the rest of the plan for later
          c.plan = c.plan.slice(0, c.planIdx + 1).concat([next], c.plan.slice(c.planIdx + 1));
          if (requested) c.boxRequest = null;
        }
        if (weatherNext) {
          c.pitLaps = [];
          if (isWetTyre(next)) c.windows = null;
        }
        c.planIdx++;
        c.stints[c.stints.length - 1].endLap = lap;
        c.stints.push({ compound: next, startLap: lap + 1, endLap: null });
        c.compound = next;
        c.usedCompounds.push(next);
        c.tyreAge = 0;
        c.stops++;
        // Stopped early (SC or forced) and the new set can't make the flag: plan another stop
        if (c.pitLaps.length === 0 && lifeOf(c, next) * 1.2 < laps - lap) {
          c.pitLaps = [lap + Math.round(lifeOf(c, next))];
        }
        if (sc || vsc) c.scStop = true;
        c.lastPit = { lap, from, to: next, loss: c.pitLoss, reason: c.pitReason || 'plan' };
        c.weatherTyre = null;
      }
    });

    // Team orders: swaps done or called off, retirements, pushing on dead tyres
    reviewLap(this, { sc, vsc, lifeOf });

    // 5. Snapshot + pit events
    const posAfter = positionsOf(cars);
    const lapSnapshot = { lap, time: lap * track.baseTime, cars: [] };
    cars.forEach((c) => {
      lapSnapshot.cars.push({
        id: c.driver.name,
        team: c.team.name,
        distance: c.retired ? c.lapTimes.length : lap,
        cumulativeTime: c.cum,
        retired: c.retired,
        pos: posAfter.get(c.driver.name),
        compound: c.compound,
        tyreAge: Math.round(c.tyreAge * 10) / 10,
        stops: c.stops,
      });
      if (c.lastPit && c.lastPit.lap === lap) {
        events.push({
          type: 'PIT_STOP',
          driver: c.driver.name,
          team: c.team.name,
          lap,
          time: (2.0 + rng() * 0.9).toFixed(2),
          oldPos: posBefore.get(c.driver.name),
          newPos: posAfter.get(c.driver.name),
          strategy: `${c.lastPit.from} → ${c.lastPit.to}${sc ? ' (SC)' : vsc ? ' (VSC)' : ''}`,
          reason: c.lastPit.reason,
        });
      }
    });
    lapSnapshot.cars.sort((a, b) => a.pos - b.pos);
    if (weather) lapSnapshot.wetness = Math.round(w * 100) / 100;
    snapshots.push(lapSnapshot);
  }

  /** Run any remaining laps and return the result. */
  run() {
    while (!this.finished) this.step();
    return this.finish();
  }

  /** Post-race rules, classification and component wear. Idempotent. */
  finish() {
    if (this.result) return this.result;
    while (!this.finished) this.step();
    const { cars, laps, rng, events, isWet, options, track, selectedObjective, seed } = this;

    // ── Post-race ─────────────────────────────────────────────────────────────
    cars.forEach((c) => {
      const last = c.stints[c.stints.length - 1];
      if (last.endLap == null) last.endLap = c.lapTimes.length;
      if (!c.retired && c.riskOutcome === "+35s") {
        c.cum += 35 + rng() * 10;
        c.penalty = true;
      }
      // Sporting rules: two different dry compounds in a dry race, or disqualification
      if (!options.sprint && !c.retired && breaksCompoundRule(c.usedCompounds, isWet)) {
        c.disqualified = true;
        c.dnfReason = "Disqualified: did not use two dry compounds";
        events.push({ type: 'PENALTY', driver: c.driver.name, team: c.team.name, lap: laps, reason: c.dnfReason });
      }
      c.classified = !c.disqualified && (!c.retired || isClassified(c.lapTimes.length, laps));
      c.time = c.disqualified ? 199999 : c.retired ? 99999 - c.lapTimes.length * 10 - rng() : c.cum;
    });

    const finalFinishers = [...cars]
      .sort((a, b) => {
        const outA = a.retired || a.disqualified;
        const outB = b.retired || b.disqualified;
        if (outA !== outB) return outA ? 1 : -1;
        return a.time - b.time;
      })
      .map((c) => {
        const pits = c.stints.slice(1).map((s) => s.startLap - 1);
        const explanation = c.narrative
          || (c.penalty ? 'Time penalty' : null)
          || (c.incident ? 'Lap 1 incident' : null)
          || (c.scStop ? 'Cheap stop under the safety car' : null)
          || (c.mistakes >= 2 ? `${c.mistakes} driver errors` : null)
          || (c.overtakes >= 4 ? `${c.overtakes} overtakes` : null);
        return {
          driver: c.driver,
          team: c.team,
          isPlayer: c.isPlayer,
          gridPos: c.gridPos,
          time: c.time,
          retired: c.retired || Boolean(c.disqualified),
          disqualified: Boolean(c.disqualified),
          penalty: Boolean(c.penalty),
          classified: c.classified,
          dnfReason: c.retired || c.disqualified ? c.dnfReason : null,
          lapTimes: c.lapTimes,
          cumulativeTimes: c.cumulativeTimes,
          stops: c.stops,
          stints: c.stints,
          plannedPitLap: pits[0] ?? null,
          secondPitLap: pits[1] ?? null,
          tyreCompound: c.compound,
          overtakes: c.overtakes,
          battle: battleSummary(c),
          mistakes: c.mistakes,
          strategyCalls: c.mlCalls,
          plannedStrategy: c.plannedSnapshot || null,
          strategyDecisions: c.stratCalls || [],
          explanation,
        };
      });

    // ── Component wear ────────────────────────────────────────────────────────
    finalFinishers.forEach((f) => {
      const aggression = f.isPlayer && (selectedObjective === 'win' || selectedObjective === 'gamble') ? 1.2 : 0.9;
      applySessionWear(state, f.driver.name, track.speed || 1.0, aggression, true);
    });

    this.result = {
      finishers: finalFinishers,
      replayData: {
        totalLaps: laps,
        weather: isWet ? 'wet' : 'dry',
        seed,
        snapshots: this.snapshots,
        events,
        scLaps: this.scRange || [],
        vscLaps: this.vscRange || [],
        ...(this.weather ? { weatherChange: { ...this.weather.change }, crossoverLap: this.crossoverLap } : {}),
        ...(this.commandLog.length ? { commands: this.commandLog } : {}),
      },
    };
    return this.result;
  }
}

/**
 * simulateRaceEvent  v3 — the whole race in one call (see QuickRaceSim).
 * @returns {{ finishers: Array, replayData: object }}
 */
export function simulateRaceEvent(
  teams,
  track,
  laps,
  qualifyingGrid = null,
  playerSelectedStrategies = {},
  weekendContext = null,
  selectedObjective = 'points',
  options = {}
) {
  return new QuickRaceSim(teams, track, laps, qualifyingGrid, playerSelectedStrategies, weekendContext, selectedObjective, options).run();
}
