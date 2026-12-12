import "./tailwind.css";
import { renderLanding } from "./screens/landing.tsx";
import { syncDriversFromOpenF1, drivers } from "./data/drivers.js";
import { state, resetAiTeams } from "./state.js";
import { reconcileRosters } from "./data/teams.js";
import { Team } from "./game/team.js";
import { ensureFinanceState } from "./utils/financeSystem.js";
import { ensureEngineeringState } from "./utils/engineeringSystem.js";
import { calendar } from "./data/calendar.js";
import { connectRaceIntelService } from "./game/ai/raceIntelService.js";
import { initDesktop } from "./lib/desktop.js";
import { openSlot, takePendingSlot } from "./lib/saveSlots.js";
import { ensureSponsorship } from "./game/sponsorship/registry.js";
import { ensureAllBranding, applyTeamBranding } from "./utils/teamBranding.js";
import { ensureDriverNumbers } from "./game/driverNumbers.js";

function setupDemoState() {
  resetAiTeams();
  const team = new Team("Scuderia Ferrari HP", 84, 94);
  team.powerUnit = "Ferrari";
  team.specs = { aero: 95, chassis: 94, reliability: 93, ovr: 94 };
  const d1 = drivers.find(d => d.name === "Charles Leclerc") || drivers[0];
  const d2 = drivers.find(d => d.name === "Lewis Hamilton") || drivers[1];
  if (d1) team.signDriver(d1);
  if (d2) team.signDriver(d2);
  state.team = team;
  reconcileRosters(state.team, state.aiTeams); // AI Ferrari can't keep Leclerc/Hamilton too
  state.season.round = 1;
  state.season.calendar = [...calendar];
  // Throwaway team: syncGame() must never save this over the player's real save.
  state.isDemo = true;
  ensureFinanceState(state);
  ensureEngineeringState(state);
  ensureDriverNumbers(state);
  ensureSponsorship(state);
  ensureAllBranding(state);
  applyTeamBranding(state.team);
}

/** Dev-only deep links (`?screen=weekend`) that open a screen with a demo team. */
const DEMO_SCREENS = {
  hub:         async (root) => (await import("./screens/dashboard.tsx")).renderDashboard(root),
  dashboard:   async (root) => (await import("./screens/dashboard.tsx")).renderDashboard(root),
  engineering: async (root) => (await import("./screens/engineering.tsx")).renderEngineering(root),
  academy:     async (root) => (await import("./screens/academy.tsx")).renderAcademy(root),
  drivers:     async (root) => (await import("./screens/myDrivers.tsx")).renderMyDrivers(root),
  myDrivers:   async (root) => (await import("./screens/myDrivers.tsx")).renderMyDrivers(root),
  weekend:     async (root) => (await import("./screens/weekend.tsx")).renderWeekend(root),
  calendar:    async (root) => (await import("./screens/calendar.tsx")).renderCalendar(root),
  fia:         async (root) => (await import("./fia/FIADashboard.tsx")).renderFIADashboard(root),
  history:     async (root) => (await import("./screens/history.tsx")).renderHistory(root),
  standings:   async (root) => (await import("./screens/leaderboard.tsx")).renderLeaderboard(root),
  finance:     async (root) => (await import("./screens/finance.tsx")).renderFinance(root),
  myteam:      async (root) => (await import("./screens/myTeam.tsx")).renderMyTeam(root),
  sponsors:    async (root) => (await import("./screens/sponsors.tsx")).renderSponsors(root),
  setup:       async (root) => (await import("./screens/setup.tsx")).renderSetup(root),
  numbers:     async (root) => (await import("./screens/driverNumbers.tsx")).renderDriverNumbers(root),
};

async function boot() {
  // Mac app: offline play, save files, window chrome, updater (no-op on the web)
  await initDesktop();
  // Optional Python race-intelligence service: fetched in the background, never blocks start-up
  connectRaceIntelService();
  await syncDriversFromOpenF1();
  const root = document.getElementById("app");
  const params = new URLSearchParams(window.location.search);
  const screen = params.get("screen");

  // In-app navigation never updates the URL, so a leftover ?screen= would send
  // every reload (including Vite hot reloads) back to that screen with demo data.
  // Read it once, then drop it.
  if (screen) {
    params.delete("screen");
    const query = params.toString();
    window.history.replaceState(null, "", window.location.pathname + (query ? `?${query}` : "") + window.location.hash);
  }

  // Switching careers reloads the page (so nothing from the previous career
  // stays in memory) and asks for the chosen save here.
  const pending = takePendingSlot();
  if (pending) {
    try {
      const next = await openSlot(pending);
      if (next === "dashboard") (await import("./screens/dashboard.tsx")).renderDashboard(root);
      else (await import("./screens/setup.tsx")).renderSetup(root);
    } catch (err) {
      console.error("Could not open the chosen save:", err);
      (await import("./screens/saves.tsx")).renderSaves(root);
    }
    return;
  }

  const openDemo = import.meta.env.DEV && screen ? DEMO_SCREENS[screen] : null;
  if (!openDemo) {
    renderLanding(root);
    return;
  }

  setupDemoState();
  await openDemo(root);
}

boot();
