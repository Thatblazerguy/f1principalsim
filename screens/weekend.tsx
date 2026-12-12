import React, { useState, useEffect, useRef } from "react";
import { strategies } from "../data/strategies.js";
import { getTrackStrategyProfile } from "../data/strategyProfiles.js";
import { newRaceSeed } from "../game/raceEvents.js";
import { updateStandings } from "../game/standings.js";
import { recordRaceHistory } from "../game/raceHistory.js";
import { processGrandPrixAwards, processSeasonAwards } from "../game/awards/index.js";
import { processRaceDevelopment } from "../game/driverDevelopment.js";
import { logDevelopmentEntries } from "../lib/developmentLog.js";
import { state } from "../state.js";
import { ensureTeamState, gainTeamXP, gainTeamCarXP, getActiveDrivers } from "../utils/teamState.js";
import { processProjectCompletions } from "../utils/devProjects.js";
import { applyRoundCarDevelopmentAll } from "../utils/carDevelopment.js";
import { ensureFinanceState, generateRaceBonusChallenges, processFacilityProjects, processRaceFinance } from "../utils/financeSystem.js";
import { syncGame } from "../lib/supabaseApi.js";
import { getDriverHeadshotUrl } from "../data/drivers.js";
import { getTrackWetProbability } from "../utils/raceBalance.js";
import { validateFinalClassification } from "../utils/classificationValidator.js";
import {
  ensureSeasonTimeline,
  getRoundRaceDay,
  getDaysUntilRound,
  formatSeasonDate,
  getPendingUpgradeForPart,
  getNextUpgradeAvailability
} from "../utils/seasonTimeline.js";
import { generateWeekendContext, refreshPlayerSetupInContext } from "../utils/weekendForm.js";
import { SetupLab } from "../components/ui/SetupLab.tsx";
import { StrategyBuilder } from "../components/ui/StrategyBuilder.tsx";
import { StrategyRoom } from "../components/weekend/StrategyRoom.tsx";
import { useGeneratedStrategies } from "../components/weekend/useGeneratedStrategies.ts";
import { wetPlanKey, planFromLabel, driverProfile } from "../utils/strategyModel.js";
import { planLabel } from "../game/strategy/raceStrategy.js";
import { GrandPrixSummary } from "../components/strategy/GrandPrixSummary.tsx";
import { StrategyReviewPanel } from "../components/weekend/StrategyReviewPanel.tsx";
import { EngineerDesk } from "../components/engineer/EngineerDesk.tsx";
import { RaceDebriefPanel } from "../components/engineer/RaceDebriefPanel.tsx";
import { WEEKEND_OPEN_EVENT, publishWeekendState, takePendingWeekendSession, type WeekendViewState } from "../components/weekend/weekendBridge.ts";
import { buildPrediction } from "../game/strategy/strategyReview.js";
import { requestWhatIf } from "../game/strategy/strategyClient.js";
import { recordStrategyReviews } from "../lib/strategyLog.js";
import { ensureEngineeringState, getActiveComponent, COMPONENT_CATALOG, applyGridPenalties } from "../utils/engineeringSystem.js";
import { RACE_OBJECTIVES, generateUnifiedRaceWeekend, refreshRaceWeekendAfterQualifying, evaluateObjective } from "../utils/raceObjectives.js";
export { RACE_OBJECTIVES };
import { ObjectiveCardsList, FinishDistributionBar } from '../components/ui/ObjectiveCards.tsx';

import { mountLayout, HUB, glassCard, statCell, statLabel, statValue, btn, btnClass, sectionLabel, pageTitle, pageSubtitle, pill } from '../components/HubLayout.tsx';
import { RefreshCw, CloudRain, Sun, Wind, Activity, Award, ShieldAlert, Cpu, CheckCircle, AlertTriangle, MessageSquare, Flag, ArrowUpRight, ArrowDownRight, Minus, Timer, Zap, DollarSign } from "lucide-react";
import { motion, AnimatePresence } from 'framer-motion';
import { SlideUp, PageTransition } from '../components/ui/motion.tsx';
import { DetailedRaceReport } from "../components/ui/DetailedRaceReport.tsx";
import { DriverOfTheWeekReveal } from "../components/cards/DriverOfTheWeekReveal.tsx";
import { WeekendHeader, type WeekendView } from "../components/weekend/WeekendHeader.tsx";
import { OverviewBoard } from "../components/weekend/OverviewBoard.tsx";
import { SetupConsole } from "../components/weekend/SetupConsole.tsx";
import { CircuitMap } from "../components/weekend/CircuitMap.tsx";
import { CircuitStage } from "../components/drivers/CircuitStage.tsx";
import { buildTrackGeometry, analyseTrack } from "../components/drivers/trackGeometry.ts";
import { getTrackPath } from "../data/realTrackLayouts.js";
import { usePrefersReducedMotion } from "../components/driverToolsMotion.ts";
import { getSessionState, getCircuitIntel } from "../utils/weekendModel.js";
import { getCircuitFacts } from "../utils/driverProfileModel.js";
import { ensureSetupLab } from "../game/setup/setupLab.js";
import "../components/weekend/weekend.css";
import { ensureWeekend } from "../game/weekend/weekendState.js";
import { beginRace, completeGrandPrix, archiveWeekend, ensureContextDrivers } from "../game/weekend/sessionRunner.js";
import { SessionStage, PreviousWeekend } from "../components/session/SessionStage.tsx";
import { rollWeekendAvailability, applyWeekendSubstitutes, pendingPlayerAbsence } from "../game/driverAvailability.js";
import { planAiRookies, fp1Teams } from "../game/rookieFp1.js";
import { ensureDriverNumbers } from "../game/driverNumbers.js";
import { EmergencyNomination, WeekendLineupChanges } from "../components/availability/EmergencyNomination.tsx";

function updateBestFinishes(results: any[]) {
  const s = state as any;
  if (!s.driverWins) s.driverWins = {};
  if (!s.driverPodiums) s.driverPodiums = {};

  results.forEach((entry: any, idx: number) => {
    const finishPos = idx + 1;
    const name = entry.driver.name;

    if (entry.retired) return;
    const currentBest = s.bestFinishes[name];
    if (!currentBest || finishPos < currentBest) s.bestFinishes[name] = finishPos;

    if (finishPos === 1) s.driverWins[name] = (s.driverWins[name] || 0) + 1;
    if (finishPos <= 3) s.driverPodiums[name] = (s.driverPodiums[name] || 0) + 1;
  });
}

// AI insights generator based on circuit and state
const generateTrackInsights = (circuit: string, isWet: boolean | null, trackProfile: any) => {
  const insights = [];
  const c = circuit.toLowerCase();
  
  if (c.includes("monaco") || c.includes("singapore") || c.includes("madrid") || c.includes("baku") || c.includes("jeddah") || c.includes("marina bay")) {
    insights.push("Overtaking is extremely difficult. Qualifying position is critical.");
    insights.push("High probability of Safety Car deployments. Strategic flexibility is advised.");
  } else if (c.includes("monza") || c.includes("spa") || c.includes("vegas")) {
    insights.push("Low downforce circuit. Top speed and drag efficiency will dictate pace.");
    insights.push("Slipstream and DRS effectiveness are very high.");
  } else {
    insights.push("Standard track evolution expected throughout the weekend.");
    insights.push("Tyre degradation is predicted to be within nominal limits.");
  }

  if (isWet) {
    insights.push("Heavy rain forecast. Expect high degradation on intermediate compounds if the track dries.");
  }

  if (trackProfile && trackProfile.baseDegradation > 1.2) {
    insights.push("High tyre degradation detected. Multi-stop strategies are highly favorable.");
  }
  
  return insights;
};

// Returns track type classification
const getTrackTypeString = (circuit: string) => {
  const c = circuit.toLowerCase();
  if (c.includes("monaco") || c.includes("singapore") || c.includes("marina bay") || c.includes("jeddah") || c.includes("vegas") || c.includes("madrid") || c.includes("baku")) return "Street Circuit";
  if (c.includes("monza") || c.includes("spa")) return "Low Downforce";
  if (c.includes("suzuka") || c.includes("silverstone")) return "High Downforce";
  return "Permanent Circuit";
};

// RACE_OBJECTIVES is defined in utils/raceObjectives.js and re-exported above.

export const WeekendPage = ({ root, initialFlashMessage }: { root: HTMLElement, initialFlashMessage: string }) => {
  const s = state as any;
  ensureTeamState(s.team!);
  ensureSeasonTimeline(s);
  
  const activeCalendar = s.season.calendar || [];
  const totalRounds = activeCalendar.length;
  const round = s.season.round <= totalRounds ? activeCalendar[s.season.round - 1] : null;
  const currentDay = s.season.currentDay;
  const raceDay = round ? getRoundRaceDay(round.round) : null;
  const raceDateLabel = round ? formatSeasonDate(s.season.year || 1, raceDay!) : "";
  const daysUntilRace = round ? getDaysUntilRound(round.round, currentDay) : 0;
  const raceWindowOpen = Boolean(round) && daysUntilRace === 0;
  const contractedActive = getActiveDrivers(s.team!);
  ensureFinanceState(s);
  const weekendProgress: any = round ? ensureWeekend(s, round) : null;
  // Driver availability is rolled once per round as the track opens; an absent
  // driver's replacement then drives every session of the weekend.
  const availabilityKey = round ? `${s.season.year || 1}:${round.round}` : '';
  const availabilityFresh = Boolean(round && raceWindowOpen && !s.driverAvailability?.rolled?.[availabilityKey]);
  if (round && raceWindowOpen) {
    const started = Object.values(weekendProgress?.sessions || {}).some((r: any) => r?.status);
    rollWeekendAvailability(s, round.round, { sessionsStarted: started });
  }
  const teams = round ? applyWeekendSubstitutes(s, round.round, [
    // Flagged so the sim applies the player's engineering upgrades to this copy of the team.
    { ...s.team!, drivers: contractedActive, isPlayerTeam: true },
    ...s.aiTeams
  ]) : [{ ...s.team!, drivers: contractedActive, isPlayerTeam: true }, ...s.aiTeams];
  // The cars as they'll race this weekend (a stand-in replaces an absent driver)
  const activeDrivers = teams[0].drivers;
  const pendingAbsence = round ? pendingPlayerAbsence(s, round.round) : null;
  if (round && raceWindowOpen) {
    // AI teams plan their rookie FP1 outings; everyone in a car gets a race number
    if (!weekendProgress?.sessions?.FP1?.status) planAiRookies(s, round.round, teams);
    const fp1 = fp1Teams(s, round.round, teams);
    const extra = [...teams, ...fp1].flatMap((t: any) => (t.drivers || []).map((d: any) => ({ driver: d, team: t.name, isPlayer: t.isPlayerTeam || t.name === s.team?.name })));
    ensureDriverNumbers(s, { extra, autoPlayer: true });
  }
  // Context for the session runner (game/weekend/sessionRunner.js)
  const weekendCtx = round && weekendProgress ? { round, teams, wp: weekendProgress } : null;

  // Generate or retrieve unified race weekend state (single source of truth!)
  if (!s.raceWeekend || s.raceWeekend.round !== s.season.round) {
    s.raceWeekend = generateUnifiedRaceWeekend(s.team);
  }
  const raceWeekend = s.raceWeekend;
  
  if (round && weekendProgress && !weekendProgress.weekendContext && raceWindowOpen) {
    weekendProgress.weekendContext = generateWeekendContext(teams, round, s.raceHistory || [], s);
  }
  // Seeds for the weekend's sessions: the same seed replays the same qualifying / race
  if (weekendProgress && weekendProgress.qualiSeed == null) weekendProgress.qualiSeed = newRaceSeed();
  if (weekendProgress?.weekendContext && weekendProgress.weekendContext.raceSeed == null) {
    weekendProgress.weekendContext.raceSeed = newRaceSeed();
  }

  const raceNeedsQuali = Boolean(round && weekendProgress && !weekendProgress.qualifyingComplete);
  const raceAlreadyRun = Boolean(round && weekendProgress?.raceComplete);
  const raceLocked = !raceWindowOpen || raceAlreadyRun || !weekendProgress?.qualifyingComplete;

  const trackProfile = round ? getTrackStrategyProfile(round.circuit) : null;

  const [loading, setLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState(initialFlashMessage);
  const [resultsData, setResultsData] = useState<{ metric: string, res: any[], grid: any[] | null, replayData?: any, objectiveId?: string, track?: any, award?: any, youngAward?: any, strategyReviews?: any[], standingsBefore?: any, standingsAfter?: any } | null>(null);
  // Post-race processing runs once per Grand Prix, even if the finish is confirmed twice
  const raceProcessing = useRef(false);
  const [briefingSelectedObjective, setBriefingSelectedObjective] = useState(
    weekendProgress?.selectedObjective || (raceWeekend?.recommendedObjective?.id) || RACE_OBJECTIVES[1].id
  );
  const sessionRunning = Boolean(weekendProgress && Object.values(weekendProgress.sessions || {}).some((r: any) => r?.status === 'in_progress'));
  const [view, setView] = useState<WeekendView>(() => (weekendProgress?.raceComplete ? 'results' : raceWindowOpen ? (sessionRunning ? 'session' : 'prep') : 'overview'));
  // Session shown on the session view (null = the next one to run)
  const [sessionView, setSessionView] = useState<string | null>(null);
  const [, setWeekendTick] = useState(0);
  const [practiceRun, setPracticeRun] = useState<boolean>(() => Boolean(weekendProgress?.practiceComplete));
  const [selectedSector, setSelectedSector] = useState<number | null>(null);
  const reduced = usePrefersReducedMotion();

  // ── AI strategy generator (runs in a worker; only while strategy is on screen) ──
  const [stratCount, setStratCount] = useState<number>(() => Number(weekendProgress?.strategyCount) || 4);
  const [stratDriver, setStratDriver] = useState<string>(() => activeDrivers[0]?.name || '');
  const [injectedPlan, setInjectedPlan] = useState<{ name: string; plan: any; nonce: number } | null>(null);
  const [editorPlans, setEditorPlans] = useState<Record<string, any>>({});
  const [wetLabels, setWetLabels] = useState<Record<string, string | undefined>>(() =>
    Object.fromEntries(activeDrivers.map((d: any) => [d.name, weekendProgress?.selectedStrategies?.[wetPlanKey(d.name)]])));
  // Plans the strategy room changed while Setup and strategy was closed: pick them up on return
  useEffect(() => {
    if (view !== 'prep' || !weekendProgress) return;
    setWetLabels(Object.fromEntries(activeDrivers.map((d: any) => [d.name, weekendProgress.selectedStrategies?.[wetPlanKey(d.name)]])));
  }, [view]); // eslint-disable-line react-hooks/exhaustive-deps
  const syncTimer = useRef<any>(null);
  /** The strategy room wrote its plans to the shared selectedStrategies: save soon. */
  const plansSynced = () => {
    clearTimeout(syncTimer.current);
    syncTimer.current = setTimeout(() => { syncGame(); }, 800);
  };
  useEffect(() => () => clearTimeout(syncTimer.current), []);
  const generated = useGeneratedStrategies({
    appState: s, teams, track: round, drivers: activeDrivers, grid: weekendProgress?.grid, weekendContext: weekendProgress?.weekendContext,
    count: stratCount,
    enabled: Boolean(round && weekendProgress && activeDrivers.length && !raceAlreadyRun && view === 'prep'),
  });
  const generatedDry = generated.dry ? generated.dry.results : null;

  /**
   * Snapshot what was predicted for a locked plan, for the post-race review.
   * A generated strategy brings its own simulation; a hand-edited plan gets a
   * what-if run on the same simulated races (stored when it finishes).
   */
  const storePrediction = (key: string, driverName: string, label: string, isWet: boolean, strategy: any = null) => {
    if (!weekendProgress || !round) return;
    try {
      const set = isWet ? generated.wet : generated.dry;
      const inputs = set?.inputs?.[driverName];
      const driver = activeDrivers.find((d: any) => d.name === driverName);
      const profile = inputs?.field?.find((f: any) => f.id === driverName)?.profile
        || (!isWet && driver ? driverProfile({ team: teams[0], driver, track: round, weekendContext: weekendProgress.weekendContext, appState: s }) : null);
      if (!profile) return;
      const plan = planFromLabel(label, profile, round.laps);
      if (!plan) return;
      const match = strategy || set?.results?.[driverName]?.strategies?.find((x: any) => x.label === label) || null;
      const meta = { season: s.season.year ?? 1, round: round.round, circuit: round.circuit };
      const make = (st: any, source: string) => buildPrediction({ driverName, label, plan, profile, totalLaps: round.laps, isWet, strategy: st, source, meta });
      weekendProgress.strategyPredictions = { ...(weekendProgress.strategyPredictions || {}), [key]: make(match, match ? 'generated' : 'edited') };
      if (!match && inputs) {
        requestWhatIf(inputs, plan, {}).then((wi: any) => {
          // Only if the plan is still the locked one
          if (!wi?.legal || weekendProgress.selectedStrategies?.[key] !== label) return;
          weekendProgress.strategyPredictions = { ...weekendProgress.strategyPredictions, [key]: make(wi, 'edited') };
          syncGame();
        }).catch(() => { /* prediction stays clean-air only */ });
      }
    } catch (err) {
      console.warn('[strategy] could not store prediction', err);
    }
  };

  // A freshly rolled weekend (absences, AI rookie plans, numbers) is saved at once,
  // so reloading can't roll it again.
  useEffect(() => { if (availabilityFresh) syncGame(); }, [availabilityFresh]);

  useEffect(() => {
    if (weekendProgress && weekendProgress.round === s.season.round && weekendProgress.raceComplete) {
      console.log("REPAIRING CORRUPTED STATE: Race is complete but round was not incremented.");
      s.season.round += 1;
      syncGame().then(() => {
        renderWeekend(root, "Successfully progressed to the next round.");
      });
    }
  }, [s.season.round, weekendProgress, root]);

  useEffect(() => {
    if (weekendProgress?.raceComplete && weekendProgress?.finalClassification) {
      setResultsData({
        metric: 'time',
        res: weekendProgress.finalClassification.results,
        grid: weekendProgress.grid,
        // Weekly awards for this round, from the save
        award: (s.driverAwards?.history || []).find((h: any) => (h.type || 'dotw') === 'dotw' && h.season === (s.season.year || 1) && h.round === weekendProgress.round) || null,
        youngAward: (s.driverAwards?.history || []).find((h: any) => h.type === 'ydotw' && h.season === (s.season.year || 1) && h.round === weekendProgress.round) || null,
        strategyReviews: weekendProgress.strategyReviews,
        standingsBefore: weekendProgress.sessions?.RACE?.result?.standingsBefore || null,
        standingsAfter: weekendProgress.sessions?.RACE?.result?.standingsAfter || null,
      });
    }
  }, [weekendProgress?.raceComplete, weekendProgress?.finalClassification]);

  // Sprint weekends (calendar flag + the season's sprint setting)
  const sprintWeekend = Boolean(round?.sprint) && s.season.rules?.sprints !== false;

  /**
   * Open a session on the session view: practice, qualifying and the sprint
   * run there (components/session); `null` opens the next one to run.
   */
  const openSession = (id: string | null = null) => {
    if (pendingAbsence) {
      setStatusMessage(`${pendingAbsence.driver} can't race this weekend. Nominate a replacement before the first session.`);
      return;
    }
    if (!raceWindowOpen) {
      setStatusMessage(`Race weekend opens on ${raceDateLabel}. Simulate ${daysUntilRace} more day${daysUntilRace === 1 ? "" : "s"} first.`);
      return;
    }
    setSessionView(id);
    setView('session');
    window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
  };

  /** Open the Grand Prix: its Race Strategy Room on the session view (after qualifying, and the sprint on sprint weekends). */
  const openGrandPrix = () => {
    if (!raceWindowOpen) {
      setStatusMessage(`Race weekend opens on ${raceDateLabel}. Simulate ${daysUntilRace} more day${daysUntilRace === 1 ? "" : "s"} first.`);
      return;
    }
    if (weekendProgress?.raceComplete) {
      setStatusMessage("This Grand Prix race has already been completed. Simulate days to progress the calendar.");
      return;
    }
    if (!weekendProgress?.qualifyingComplete) {
      setStatusMessage("Qualifying must be completed before the race strategy room opens.");
      return;
    }
    if (sprintWeekend && !weekendProgress.sprintComplete) {
      setStatusMessage("It's a sprint weekend: run the sprint before the Grand Prix.");
      return;
    }
    openSession('RACE');
  };

  // ── Bottom bar bridge (components/weekend/weekendBridge.ts) ──
  // The hub's bottom bar holds the weekend's one "next" button: it asks this
  // screen to open a session, and reads back what this screen shows.
  const openFromBar = (id: string) => (id === 'RACE' ? openGrandPrix() : openSession(id));
  const openFromBarRef = useRef(openFromBar);
  openFromBarRef.current = openFromBar;
  const barState = useRef<WeekendViewState>({ view: null, sessionId: null, sig: '' });
  useEffect(() => {
    const pendingId = takePendingWeekendSession();
    if (pendingId) openFromBarRef.current(pendingId);
    const on = (e: Event) => openFromBarRef.current((e as CustomEvent).detail?.sessionId);
    window.addEventListener(WEEKEND_OPEN_EVENT, on);
    return () => window.removeEventListener(WEEKEND_OPEN_EVENT, on);
  }, []);
  useEffect(() => { publishWeekendState(barState.current); });
  useEffect(() => () => publishWeekendState({ view: null, sessionId: null, sig: '' }), []);

  /**
   * Start the Grand Prix with the strategies confirmed in the Race Strategy
   * Room. The strategy snapshot is frozen into the race record by beginRace;
   * the labels also go into selectedStrategies for the strategy builder and
   * the post-race strategy review.
   */
  const startGrandPrix = async ({ objective, strategy, plans }: { objective: string; strategy: any; plans: Record<string, any> }) => {
    if (!weekendCtx || !weekendProgress || !round) return;
    weekendProgress.selectedObjective = objective;
    setBriefingSelectedObjective(objective);
    const objDef = raceWeekend?.objectives?.find((o: any) => o.id === objective);
    if (objDef) weekendProgress.selectedObjectiveData = { ...objDef, finishDistribution: raceWeekend?.finishDistribution };
    const wet = Boolean(strategy?.forecast?.startWet);
    Object.entries(plans || {}).forEach(([name, plan]: [string, any]) => {
      const label = planLabel(plan);
      weekendProgress.selectedStrategies[wet ? wetPlanKey(name) : name] = label;
      if (!wet) storePrediction(name, name, label, false);
    });
    beginRace(s, weekendCtx, 'RACE', { objective, mode: 'quick', strategy });
    setSessionView('RACE');
    setView('session');
    setStatusMessage(`${round.name}: strategies locked. Cars on the grid.`);
    await syncGame();
  };

  const handleRaceComplete = async (finalClassification: any, replayData: any) => {
    // Points, history and the championship are updated exactly once per Grand Prix
    if (raceProcessing.current || weekendProgress?.raceComplete) return;
    raceProcessing.current = true;
    setLoading(true);
    try {
      const res = finalClassification.results;
      gainTeamXP(s.team!, 25);
      gainTeamCarXP(s.team!, 20);

      const standingsBefore = JSON.parse(JSON.stringify(s.standings));

      s.standings = updateStandings(res, s.standings);
      updateBestFinishes(res);
      recordRaceHistory(round!.round, round!.name, round!.circuit, res, s.standings, state, replayData, weekendProgress?.grid);
      const devResult = processRaceDevelopment(state, s.raceHistory[s.raceHistory.length - 1], res);
      if (devResult.processed) logDevelopmentEntries(state, devResult.entries);
      const strategyReviews = recordStrategyReviews(state, weekendProgress, res, replayData, round);
      // Driver of the Week + Young Driver of the Week, from one scoring pass (game/awards)
      const { dotw: dotwAward, ydotw: youngAward } = processGrandPrixAwards(state, s.raceHistory[s.raceHistory.length - 1]);

      const historyRecord = s.raceHistory[s.raceHistory.length - 1];

      if (weekendProgress) {
        weekendProgress.raceComplete = true;
        weekendProgress.finalClassification = finalClassification;
      }
      const objId = weekendProgress?.selectedObjective || 'points';
      const financeReport = processRaceFinance(state, historyRecord, round);
      if (weekendCtx) {
        completeGrandPrix(s, weekendCtx, res, replayData);
        archiveWeekend(s, weekendCtx);
      }
      applyRoundCarDevelopmentAll(state);
      s.season.round += 1;
      // After the final Grand Prix: the season awards are judged now, revealed in the offseason ceremony
      try { processSeasonAwards(state); } catch (err) { console.error("Season awards failed", err); }
      // Development projects arrive once their delivery round is reached
      try { processProjectCompletions(state); } catch (err) { console.error("Project completion failed", err); }
      
      setResultsData({ metric: 'time', res, grid: weekendProgress?.grid || null, replayData, objectiveId: objId, track: round, award: dotwAward, youngAward, strategyReviews, standingsBefore, standingsAfter: JSON.parse(JSON.stringify(s.standings)) });
      setView('results');
      validateFinalClassification(finalClassification, standingsBefore, s.standings, historyRecord);

      setStatusMessage(`${round!.name} complete. Net finance result: ${financeReport.netProfit >= 0 ? "+" : ""}$${financeReport.netProfit}M. Car XP is now ${s.team!.carXP}/100. Day simulation is now unlocked.`);
      await syncGame();
    } catch (error: any) {
      setStatusMessage(`Race processing failed. ${error.message}`);
      if (!weekendProgress?.raceComplete) raceProcessing.current = false;
    }
    setLoading(false);
  };

  /** The Grand Prix finished on the pit wall: full post-race processing. */
  const handleQuickRaceFinish = async (sim: any) => {
    const { finishers, replayData } = sim.finish();
    // Official classification: finishing order after post-race penalties, numbered
    const results = finishers.map((f: any, i: number) => Object.freeze({ ...f, position: i + 1 }));
    await handleRaceComplete(Object.freeze({ results: Object.freeze(results) }), replayData);
  };

  const renderResults = () => {
    if (!resultsData) return null;
    const { metric, res, grid, replayData, objectiveId, track: resultTrack } = resultsData;
    const title = metric === "bestLap" ? "Practice results" : metric === "lap" ? "Qualifying results" : metric === "gap" ? "Sprint results" : "Race results";
    const isRace = metric === "time";

    if (isRace) {
      const award = resultsData.award;
      const nextRoundName = award && award.appliesTo?.season === award.season ? activeCalendar[award.appliesTo.round - 1]?.name ?? null : null;
      return (
        <>
          <DriverOfTheWeekReveal award={award ?? null} appState={state} nextRoundName={nextRoundName} />
          {resultsData.youngAward && <DriverOfTheWeekReveal award={resultsData.youngAward} appState={state} nextRoundName={nextRoundName} kind="ydotw" />}
          <GrandPrixSummary results={res} grid={grid} replayData={replayData} playerTeam={s.team?.name} track={resultTrack || round}
            standingsBefore={resultsData.standingsBefore} standingsAfter={resultsData.standingsAfter} />
          <DetailedRaceReport results={res} grid={grid} objectiveId={objectiveId || 'points'} state={state} track={resultTrack || round} replayData={replayData} />
          <RaceDebriefPanel results={res} replayData={replayData} playerTeam={s.team?.name} grid={grid} />
          <StrategyReviewPanel reviews={resultsData.strategyReviews || []} calibration={(state as any).strategyCalibration} />
        </>
      );
    }

    return (
      <SlideUp>
        <motion.div 
           initial={{ opacity: 0, scale: 0.98 }}
           animate={{ opacity: 1, scale: 1 }}
           transition={{ type: "spring", bounce: 0, duration: 0.3 }}
           style={{ ...glassCard({ padding: '24px' }) }}>
           <h3 style={{ fontSize: '14px', fontFamily: HUB.fontBold, margin: '0 0 16px', color: HUB.textPrimary }}>{title}</h3>

           <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {res.map((r, i) => {
                const metricValue = metric && Number.isFinite(r[metric]) ? `${r[metric].toFixed(3)}s` : "";
                const status = r.retired ? "DNF" : metricValue;
                const isPlayerDriver = s.team && r.team && r.team.name === s.team.name;
                
                let deltaHtml = null;
                if (isRace && grid?.length) {
                  const qIdx = grid.findIndex((e: any) => e.driver.name === r.driver.name);
                  if (qIdx >= 0) {
                    const qualiPos = qIdx + 1;
                    const finishPos = i + 1;
                    const delta = qualiPos - finishPos;
                    deltaHtml = (
                      <span style={{ fontSize: '12px', fontFamily: HUB.fontMono, fontVariantNumeric: 'tabular-nums', color: delta > 0 ? HUB.positive : delta < 0 ? HUB.negative : HUB.textMuted, marginRight: '16px' }}>
                         Q{qualiPos} {delta > 0 ? `(+${delta})` : delta < 0 ? `(${delta})` : '(±0)'}
                      </span>
                    );
                  }
                }

                return (
                  <motion.div 
                     initial={{ opacity: 0, y: 5 }}
                     animate={{ opacity: 1, y: 0 }}
                     transition={{ duration: 0.2, delay: i * 0.02 }}
                     key={r.driver.name} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 16px', background: isPlayerDriver ? HUB.accentSoft : HUB.raised, border: `1px solid ${isPlayerDriver ? 'rgba(225,6,0,0.4)' : HUB.border}`, borderRadius: '8px' }}>
                     <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
                        <span style={{ fontSize: '14px', fontWeight: 400, fontFamily: HUB.fontBold, color: HUB.textPrimary, width: '30px' }}>P{i + 1}</span>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                           <img src={getDriverHeadshotUrl(r.driver)} alt={r.driver.name} style={{ width: '24px', height: '24px', borderRadius: '50%', objectFit: 'cover' }} loading="lazy" />
                           <span style={{ fontSize: '14px', fontWeight: 400, fontFamily: HUB.fontBold, color: HUB.textPrimary }}>{r.driver.name}</span>
                        </div>
                        <span style={{ fontSize: '12px', color: HUB.textMuted }}>{r.team.name}</span>
                     </div>
                     <div style={{ display: 'flex', alignItems: 'center' }}>
                        {deltaHtml}
                        <span style={{ fontSize: '13px', fontFamily: HUB.fontMono, fontVariantNumeric: 'tabular-nums', color: HUB.textPrimary }}>{status}</span>
                     </div>
                  </motion.div>
                );
              })}
           </div>
        </motion.div>
      </SlideUp>
    );
  };

  if (!round) {
    return (
      <div>
        <div style={{ marginBottom: '32px' }}>
          {sectionLabel('End of calendar')}
          {pageTitle('Season Complete')}
          {pageSubtitle('The championship is over. Head into the offseason to review results and confirm your lineup.')}
        </div>
        <button onClick={() => { import('./offseason.tsx').then(m => m.renderOffseason(root)) }} className={btnClass('primary')} style={btn('primary', 'md')}>Open offseason</button>
      </div>
    );
  }


  const rainProb = Math.round(getTrackWetProbability(`${round.name || ""} ${round.circuit || ""}`) * 100);
  const raceBonusChallenges = generateRaceBonusChallenges(s, round);
  const intel = getCircuitIntel(round);
  const geo = buildTrackGeometry(getTrackPath(round.name));
  const brakingCount = geo ? analyseTrack(geo as any, intel?.corners ?? null).braking.length : null;
  const setupRuns = ensureSetupLab(s).weekend?.runs || [];
  const session = getSessionState({ raceWindowOpen, daysUntilRace, weekendProgress, practiceRun, sprintWeekend });
  const shownSession = session.sessions.find((x: any) => x.id === (sessionView || session.nextSession?.id))
    || [...session.sessions].reverse().find((x: any) => x.status === 'completed') || null;
  const hasResults = Boolean(resultsData || s.previousWeekend);
  const activeView: WeekendView = view === 'session' && (!raceWindowOpen || raceAlreadyRun) ? (resultsData ? 'results' : 'overview') : view === 'results' && !hasResults ? 'overview' : (view === 'prep' || view === 'engineer') && raceAlreadyRun ? 'overview' : view;
  barState.current = {
    view: activeView,
    sessionId: activeView === 'session' ? shownSession?.id ?? null : null,
    sig: `${s.season.round}:${s.season.currentDay}:${session.sessions.map((x: any) => x.status).join(',')}`,
  };
  const engineerCtx = {
    ourTeam: teams[0], teams, track: round, appState: s, weekendContext: weekendProgress?.weekendContext || null,
    isWet: Boolean(weekendProgress?.isWet ?? raceWeekend?.weather?.isWet),
    roundStrategies: (strategies as any)[round.round] || null,
    remainingTracks: activeCalendar.filter((r: any) => r.round > round.round),
  };

  const onNavigate = async (screen: string, tab?: string) => {
    if (screen === 'prep') { setView('prep'); window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' }); return; }
    if (screen === 'engineering') { const m = await import('./engineering.tsx'); m.renderEngineering(root, tab); return; }
    if (screen === 'academy') { const m = await import('./academy.tsx'); m.renderAcademy(root); return; }
    if (screen === 'finance') { const m = await import('./finance.tsx'); m.renderFinance(root); return; }
    if (screen === 'drivers') { const m = await import('./myDrivers.tsx'); m.renderMyDrivers(root); return; }
  };

  const setupChanged = (message?: string) => {
    refreshPlayerSetupInContext(weekendProgress?.weekendContext, round, s);
    if (message) {
      setStatusMessage(message);
      syncGame();
    }
  };

  return (
    <div className="wk-root">
      {activeView === 'overview' && <CircuitStage facts={getCircuitFacts(round)} reduced={reduced} onOpen={() => onNavigate('prep')} />}

      <WeekendHeader
        round={round} intel={intel} year={s.season.year || 1} totalRounds={totalRounds}
        raceDateLabel={raceDateLabel} daysUntilRace={daysUntilRace} weather={raceWeekend?.weather}
        session={session} view={activeView} setView={setView} hasResults={hasResults}
        loading={loading}
        onOpenSession={openSession} activeSessionId={activeView === 'session' ? shownSession?.id ?? null : null}
        statusMessage={statusMessage}
      />

      {raceWindowOpen && <WeekendLineupChanges appState={s} round={round.round} teams={teams} />}
      {pendingAbsence && (
        <EmergencyNomination
          appState={s} event={pendingAbsence} round={round}
          onNominated={async (name: string) => {
            if (weekendCtx) ensureContextDrivers(s, { ...weekendCtx, teams: applyWeekendSubstitutes(s, round.round, [{ ...s.team!, drivers: contractedActive, isPlayerTeam: true }, ...s.aiTeams]) });
            setStatusMessage(`${name} will race in place of ${pendingAbsence.driver} at the ${round.name}. ${pendingAbsence.driver} returns once available.`);
            setWeekendTick((n) => n + 1);
            await syncGame();
          }}
        />
      )}

      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={activeView}
          className="wk-viewwrap"
          initial={reduced ? false : { opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={reduced ? undefined : { opacity: 0, y: -4, transition: { duration: 0.12 } }}
          transition={{ duration: 0.32, ease: [0.22, 1, 0.36, 1] }}
        >
          {activeView === 'overview' && (
            <OverviewBoard
              s={s} raceWeekend={raceWeekend} weekendProgress={weekendProgress} drivers={activeDrivers}
              session={session} daysUntilRace={daysUntilRace} raceWindowOpen={raceWindowOpen}
              selectedObjective={briefingSelectedObjective} onSelectObjective={setBriefingSelectedObjective}
              intel={intel} trackProfile={trackProfile} insights={generateTrackInsights(round.circuit, raceWeekend?.weather.isWet ?? null, trackProfile)}
              brakingCount={brakingCount} challenges={raceBonusChallenges} setupRuns={setupRuns} raceDay={raceDay}
              onNavigate={onNavigate} reduced={reduced}
            />
          )}

          {activeView === 'prep' && weekendProgress && activeDrivers.length > 0 && (() => {
            const raceRec = weekendProgress.sessions?.RACE;
            const raceLive = raceRec?.status === 'in_progress';
            const roomOpen = Boolean(weekendProgress.qualifyingComplete && (!sprintWeekend || weekendProgress.sprintComplete));
            return (
              <div className={`wk-syncbar ${roomOpen && !raceLive ? 'is-open' : ''}`} role="note">
                <RefreshCw size={14} strokeWidth={1.75} aria-hidden="true" />
                <p>
                  {raceLive
                    ? 'The Grand Prix is under way with the plans confirmed in the race strategy room. Locking here is off until the race ends; make calls from the pit wall.'
                    : roomOpen
                      ? 'The race strategy room is open. Plans locked here and plans set there are the same plan: changes in either place show in both.'
                      : 'Locked plans are shared with the race strategy room, which opens after qualifying with pit windows, safety-car calls and race management.'}
                </p>
              </div>
            );
          })()}
          {activeView === 'prep' && (
            <div className="wk-ws">
              {raceWindowOpen ? (
                <SetupConsole appState={s} track={round} drivers={activeDrivers} locked={Boolean(session.parcFerme)} onSetupChanged={setupChanged} />
              ) : (
                <section className="wk-col wk-setup" aria-labelledby="wk-setup-title">
                  <div className="wk-col-head"><h2 id="wk-setup-title" className="wk-panel-title"><span className="wk-code">01</span>Car setup</h2></div>
                  <p className="wk-empty">The car reaches the circuit on {raceDateLabel}. Setup work and test runs open then, {daysUntilRace} day{daysUntilRace === 1 ? '' : 's'} from now. Strategy can be planned now.</p>
                </section>
              )}

              <section className="wk-col wk-mapcol" aria-label="Circuit map">
                <CircuitMap intel={intel} weather={raceWeekend?.weather} selectedSector={selectedSector} onSelectSector={setSelectedSector} reduced={reduced} />
                <div className="wk-map-foot">
                  <div><span>Length</span><strong>{intel?.lengthKm ? `${intel.lengthKm} km` : '–'}</strong></div>
                  <div><span>Corners</span><strong>{intel?.corners ?? '–'}</strong></div>
                  <div><span>Race distance</span><strong>{intel?.lengthKm && round.laps ? `${(intel.lengthKm * round.laps).toFixed(1)} km` : '–'}</strong></div>
                  <div><span>Overtaking</span><strong>{intel?.overtaking != null ? `${intel.overtaking}/100` : '–'}</strong></div>
                  <p className="wk-map-foot-note">Corner positions and braking zones are estimated from the layout's shape; the start line marks where the layout begins.</p>
                </div>
              </section>

              {weekendProgress && activeDrivers.length > 0 ? (
                <StrategyBuilder
                  key={round.round}
                  variant="workstation"
                  appState={s}
                  track={round}
                  totalLaps={round.laps}
                  playerTeam={teams[0]}
                  drivers={activeDrivers}
                  teams={teams}
                  grid={weekendProgress.grid}
                  weekendContext={weekendProgress.weekendContext}
                  selectedStrategies={weekendProgress.selectedStrategies}
                  rainProbability={rainProb}
                  generated={generatedDry}
                  whatIfInputs={generated.dry?.inputs || null}
                  injected={injectedPlan}
                  activeDriver={stratDriver}
                  onActiveDriver={setStratDriver}
                  onPlansChange={setEditorPlans}
                  onLock={(labels: Record<string, string>) => {
                    if (weekendProgress.sessions?.RACE?.status === 'in_progress') {
                      setStatusMessage('The Grand Prix is under way with the plans confirmed in the race strategy room. Use the pit wall to change them.');
                      return;
                    }
                    Object.assign(weekendProgress.selectedStrategies, labels);
                    Object.entries(labels).forEach(([n, l]) => storePrediction(n, n, String(l), false));
                    setStatusMessage(`Strategy locked: ${Object.entries(labels).map(([n, l]) => `${String(n).split(' ').pop()} ${String(l).replace(/\s*->\s*/g, '–').replace('(Custom: pit ', '(pit ')}`).join(' · ')}.`);
                    syncGame();
                  }}
                />
              ) : (
                <section className="wk-col"><p className="wk-empty">Sign two race drivers to plan a strategy.</p></section>
              )}
            </div>
          )}
          {activeView === 'prep' && weekendProgress && activeDrivers.length > 0 && (generated.dry || generated.wet) && (
            <StrategyRoom
              generated={generated}
              drivers={activeDrivers}
              track={round}
              activeDriver={stratDriver}
              onActiveDriver={setStratDriver}
              editorPlans={editorPlans}
              wetLabels={wetLabels}
              count={stratCount}
              calibration={(s as any).strategyCalibration?.summary || null}
              onCount={(n) => { setStratCount(n); weekendProgress.strategyCount = n; }}
              onUseDry={(name, strat) => {
                setInjectedPlan({ name, plan: strat.plan, nonce: Date.now() });
                setStatusMessage(`${String(name).split(' ').pop()}: ${strat.letter} ${strat.name} loaded into the editor. Lock it in to race it.`);
              }}
              onUseWet={(name, strat) => {
                weekendProgress.selectedStrategies[wetPlanKey(name)] = strat.label;
                storePrediction(wetPlanKey(name), name, strat.label, true, strat);
                setWetLabels((prev) => ({ ...prev, [name]: strat.label }));
                setStatusMessage(`${String(name).split(' ').pop()}'s wet plan: ${strat.letter} ${strat.name}. Used only if the race starts wet.`);
                syncGame();
              }}
            />
          )}

          {activeView === 'engineer' && (
            <div className="wk-engineer">
              <EngineerDesk mode="pre" variant="page" pre={engineerCtx} />
            </div>
          )}

          {activeView === 'session' && weekendCtx && (
            <SessionStage
              key={shownSession?.id || 'none'}
              s={s} ctx={weekendCtx} session={shownSession} sessions={session.sessions} weather={raceWeekend?.weather}
              onChanged={() => setWeekendTick((n) => n + 1)}
              onStatus={(m: string) => { if (m) setStatusMessage(m); }}
              onShowResults={(id: string) => { setSessionView(id); window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' }); }}
              objectives={raceWeekend?.objectives || []}
              defaultObjective={briefingSelectedObjective}
              onStartGrandPrix={startGrandPrix}
              onGrandPrixFinish={handleQuickRaceFinish}
              onPlansSynced={plansSynced}
              onOpenSetup={() => { setView('prep'); window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' }); }}
            />
          )}

          {activeView === 'results' && !resultsData && s.previousWeekend && <PreviousWeekend s={s} />}

          {activeView === 'results' && resultsData && (
            <div className="wk-results" key={resultsData.metric}>{renderResults()}</div>
          )}
        </motion.div>
      </AnimatePresence>

    </div>
  );
};

export function renderWeekend(root: HTMLElement, flashMessage = "") {
  mountLayout(root, 'weekend', <WeekendPage root={root} initialFlashMessage={flashMessage} />, () => renderWeekend(root, flashMessage));
}
