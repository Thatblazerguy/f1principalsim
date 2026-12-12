import { createAiTeams, reconcileRosters } from "./data/teams.js";
import { Team } from "./game/team.js";
import { Driver } from "./game/driver.js";
import { ensureDriverDev } from "./game/driverDevelopment.js";
import { ensureRatingState } from "./game/driverRatings.js";
import { ensureDriverAwards } from "./game/driverOfTheWeek.js";
import { ensureFinanceState } from "./utils/financeSystem.js";
import { ensureEngineeringState } from "./utils/engineeringSystem.js";
import { calendar } from "./data/calendar.js";
import { syncStandingsFromHistory } from "./utils/championshipModel.js";
import { ensureSponsorship } from "./game/sponsorship/registry.js";
import { ensureAllBranding, applyTeamBranding } from "./utils/teamBranding.js";
import { ensureDriverNumbers } from "./game/driverNumbers.js";

export const state = {
  team: null,
  aiTeams: createAiTeams(),
  season: { round: 1, year: 1, totalRounds: 24, currentDay: 1, rules: { sprints: true, weather: true, scFrequency: 'normal', failures: 'normal', aiAggressiveness: 'normal' }, calendar: [...calendar] },
  standings: { drivers: {}, teams: {} },
  bestFinishes: {},
  driverWins: {},
  driverPodiums: {},
  raceHistory: [],   // Array<RaceRecord> — grows every completed race
  signedSponsors: {},
  notifications: [],
  /** Current season's sponsor offers (max 3) */
  sponsorOffers: [],
  /** Unified Race Weekend state (single source of truth) */
  raceWeekend: null,
  /** Per-round weekend flow: qualifying must run before race. */
  weekendProgress: null,
  /** Team Finance & Operations System */
  finance: {
    cashFlow: [],
    raceReports: [],
    boardReviews: [],
    emergencyActions: [],
    facilityProjects: []
  },
  /** Driver Academy System */
  academy: {
    level: 1,
    reputation: 1,
    budget: 0,
    facilities: { simulator: 1, fitness: 1, coaching: 1, sportsPsychology: 1 },
    prospects: [],
    scouts: [],
    loanedOut: []
  }
};

// Top-level keys every career starts with; anything else (engineering, awards,
// setup lab, ...) belongs to one career and is dropped by resetState().
const BASE_STATE_KEYS = new Set([...Object.keys(state), 'isDemo']);

/**
 * Clear the in-memory career so another one can be loaded or started without
 * inheriting systems from the previous one.
 */
export function resetState() {
  for (const key of Object.keys(state)) {
    if (!BASE_STATE_KEYS.has(key)) delete state[key];
  }
  hydrateState({});
}

export function resetAiTeams() {
  state.aiTeams = createAiTeams();
}

/**
 * Returns a serialized string of the entire active state.
 */
export function getSerializedState() {
  return JSON.stringify(state);
}

// Helper to reliably restore Class methods stripped by JSON serialization
function hydrateClass(obj, clazz) {
  if (obj) {
    Object.setPrototypeOf(obj, clazz.prototype);
    if (clazz === Driver) {
      if (obj.careerTimeline === undefined || obj.careerTimeline === null) {
        obj.careerTimeline = [];
      }
      if (obj.morale === undefined) obj.morale = 75;
      if (obj.hiddenTraits === undefined) {
        obj.hiddenTraits = {
          workEthic: 60 + Math.floor(Math.random() * 30),
          professionalism: 60 + Math.floor(Math.random() * 30),
          pressureResistance: 55 + Math.floor(Math.random() * 35),
        };
      }
      // Older saves: add overtaking/defending and the development record
      ensureDriverDev(obj);
      // Older saves: neutral form, original potential = potential at load
      ensureRatingState(obj);
    }
  }
  return obj;
}

/**
 * Parses and reconstructs the game state from raw JSON payload.
 * Restores the Team and nested Driver class methods deeply.
 */
export function hydrateState(payload) {
  try {
    const rawData = typeof payload === 'string' ? JSON.parse(payload) : payload;
    state.isDemo = false; // a real save is loaded — saving is allowed again

    // Check if team exists to hydrate the native Team and Driver methods
    if (rawData.team) {
      hydrateClass(rawData.team, Team);
      if (rawData.team.drivers) rawData.team.drivers.forEach(d => hydrateClass(d, Driver));
      if (rawData.team.reserveDriver) hydrateClass(rawData.team.reserveDriver, Driver);
      state.team = rawData.team;
    } else {
      state.team = null;
    }

    state.aiTeams = rawData.aiTeams || createAiTeams();
    // Deep hydrate AI structure
    if (rawData.aiTeams) {
      for (const aiTeam of state.aiTeams) {
        hydrateClass(aiTeam, Team);
        if (aiTeam.drivers) aiTeam.drivers.forEach(d => hydrateClass(d, Driver));
        if (aiTeam.reserveDriver) hydrateClass(aiTeam.reserveDriver, Driver);
      }
    }

    state.season = rawData.season || { round: 1, year: 1, totalRounds: 24, currentDay: 1, rules: { sprints: true, weather: true, scFrequency: 'normal', failures: 'normal', aiAggressiveness: 'normal' }, calendar: [...calendar] };
    if (!state.season.rules) state.season.rules = { sprints: true, weather: true, scFrequency: 'normal', failures: 'normal', aiAggressiveness: 'normal' };
    if (!state.season.calendar) state.season.calendar = [...calendar].slice(0, state.season.totalRounds || 24);
    state.standings = rawData.standings || { drivers: {}, teams: {} };
    state.bestFinishes = rawData.bestFinishes || {};
    state.driverWins = rawData.driverWins || {};
    state.driverPodiums = rawData.driverPodiums || {};
    state.raceHistory = rawData.raceHistory || [];

    // ── Save migration: old saves have no driverWins/driverPodiums ──
    // If the loaded save has no tracking data, seed from bestFinishes as a
    // one-time best-effort estimate (P1 best = at least 1 win, P1-P3 = at least 1 podium).
    const isLegacySave = !rawData.driverWins && !rawData.driverPodiums;
    if (isLegacySave && state.bestFinishes) {
      for (const [driverName, bestPos] of Object.entries(state.bestFinishes)) {
        if (bestPos === 1) {
          state.driverWins[driverName] = state.driverWins[driverName] || 1;
          state.driverPodiums[driverName] = state.driverPodiums[driverName] || 1;
        } else if (bestPos <= 3) {
          state.driverPodiums[driverName] = state.driverPodiums[driverName] || 1;
        }
      }
    }
    state.signedSponsors = rawData.signedSponsors || {};
    state.notifications = rawData.notifications || [];
    state.sponsorOffers = rawData.sponsorOffers || [];
    state.raceWeekend = rawData.raceWeekend || null;
    state.weekendProgress = rawData.weekendProgress || null;
    state.finance = rawData.finance || {
      cashFlow: [],
      raceReports: [],
      boardReviews: [],
      emergencyActions: [],
      facilityProjects: []
    };

    // Hydrate Academy State
    state.academy = rawData.academy || {
      level: 1,
      reputation: 1,
      budget: 0,
      facilities: { simulator: 1, fitness: 1, coaching: 1, sportsPsychology: 1 },
      prospects: [],
      scouts: [],
      loanedOut: []
    };
    
    if (state.academy.prospects) state.academy.prospects.forEach(d => hydrateClass(d, Driver));
    if (state.academy.loanedOut) state.academy.loanedOut.forEach(d => hydrateClass(d, Driver));
    if (state.academy.scouts) {
      state.academy.scouts.forEach(s => {
        if (s.prospect) hydrateClass(s.prospect, Driver);
      });
    }
    // Restore every other saved system (engineering, setup lab, ...) that the
    // explicit assignments above don't cover, so a reload doesn't wipe it.
    const HANDLED = new Set(['team', 'aiTeams', 'season', 'standings', 'bestFinishes', 'driverWins', 'driverPodiums',
      'raceHistory', 'signedSponsors', 'notifications', 'sponsorOffers', 'raceWeekend', 'weekendProgress', 'finance', 'academy', 'isDemo', '_savedAt']);
    for (const [key, value] of Object.entries(rawData)) {
      if (!HANDLED.has(key) && value !== undefined) state[key] = value;
    }

    // Repair saves where a driver ended up on two teams.
    reconcileRosters(state.team, state.aiTeams);
    // Race numbers: older saves are seeded from the numbers the grid already shows
    ensureDriverNumbers(state);

    ensureFinanceState(state);
    ensureEngineeringState(state);
    // Awards store: older saves keep their Driver of the Week history and gain the new fields
    ensureDriverAwards(state);

    // Sponsor registry: migrate old five-slot saves, rebuild the one-team-per-
    // sponsor index (resolving any duplicates) and give AI teams sponsors the
    // first time. Then team identity (colours, livery) for every team.
    if (state.team) {
      const { conflicts } = ensureSponsorship(state);
      if (conflicts.length) console.info(`[sponsors] resolved ${conflicts.length} sponsor conflicts`, conflicts);
    }
    ensureAllBranding(state);
    applyTeamBranding(state.team);

    // Race results are the authoritative source for points: realign the stored
    // standings with them (fixes saves that drifted, e.g. points given to a DNF).
    const fixes = syncStandingsFromHistory(state);
    if (fixes.length) console.info(`[standings] realigned ${fixes.length} totals with race results`, fixes);

    return true;
  } catch (e) {
    console.error("Failed to hydrate loaded game state:", e);
    return false;
  }
}
