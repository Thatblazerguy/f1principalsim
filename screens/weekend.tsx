import React, { useState, useEffect } from "react";
import { constructorEntries } from "../utils/championshipModel.js";
import { strategies } from "../data/strategies.js";
import { getTrackStrategyProfile } from "../data/strategyProfiles.js";
import { newRaceSeed } from "../game/raceEvents.js";
import { RaceControl, liveRaceRound } from "./RaceControl.tsx";
import { updateStandings } from "../game/standings.js";
import { recordRaceHistory } from "../game/raceHistory.js";
import { processDriverOfTheWeek } from "../game/driverOfTheWeek.js";
import { processRaceDevelopment } from "../game/driverDevelopment.js";
import { logDevelopmentEntries } from "../lib/developmentLog.js";
import { state } from "../state.js";
import { ensureTeamState, gainTeamXP, gainTeamCarXP, getActiveDrivers } from "../utils/teamState.js";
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
  simulateNextDay,
  canSimulateNextDay,
  getPendingUpgradeForPart,
  getNextUpgradeAvailability
} from "../utils/seasonTimeline.js";
import { generateWeekendContext, refreshPlayerSetupInContext } from "../utils/weekendForm.js";
import { SetupLab } from "../components/ui/SetupLab.tsx";
import { StrategyBuilder } from "../components/ui/StrategyBuilder.tsx";
import { StrategyRoom } from "../components/weekend/StrategyRoom.tsx";
import { useGeneratedStrategies } from "../components/weekend/useGeneratedStrategies.ts";
import { wetPlanKey, planFromLabel, driverProfile } from "../utils/strategyModel.js";
import { StrategyReviewPanel } from "../components/weekend/StrategyReviewPanel.tsx";
import { EngineerDesk } from "../components/engineer/EngineerDesk.tsx";
import { RaceDebriefPanel } from "../components/engineer/RaceDebriefPanel.tsx";
import { buildPrediction } from "../game/strategy/strategyReview.js";
import { requestWhatIf } from "../game/strategy/strategyClient.js";
import { recordStrategyReviews } from "../lib/strategyLog.js";
import { ensureEngineeringState, getActiveComponent, COMPONENT_CATALOG, applyGridPenalties } from "../utils/engineeringSystem.js";
import { RACE_OBJECTIVES, generateUnifiedRaceWeekend, refreshRaceWeekendAfterQualifying, evaluateObjective } from "../utils/raceObjectives.js";
export { RACE_OBJECTIVES };
import { ObjectiveCardsList, FinishDistributionBar } from '../components/ui/ObjectiveCards.tsx';

import { mountLayout, HUB, glassCard, statCell, statLabel, statValue, btn, btnClass, sectionLabel, pageTitle, pageSubtitle, pill } from '../components/HubLayout.tsx';
import { CloudRain, Sun, Wind, ChevronRight, Activity, Award, ShieldAlert, Cpu, CheckCircle, AlertTriangle, MessageSquare, Flag, ArrowUpRight, ArrowDownRight, Minus, Timer, Zap, DollarSign } from "lucide-react";
import { motion, AnimatePresence } from 'framer-motion';
import { SlideUp, PageTransition } from '../components/ui/motion.tsx';
import { PreRaceBriefingModal } from "../components/ui/PreRaceBriefingModal.tsx";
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
import { beginRace, completeGrandPrix, archiveWeekend } from "../game/weekend/sessionRunner.js";
import { SessionStage, PreviousWeekend } from "../components/session/SessionStage.tsx";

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
  const canAdvanceDay = canSimulateNextDay(s);
  const activeDrivers = getActiveDrivers(s.team!);
  const teams = [
    // Flagged so the sim applies the player's engineering upgrades to this copy of the team.
    { ...s.team!, drivers: activeDrivers, isPlayerTeam: true },
    ...s.aiTeams
  ];
  ensureFinanceState(s);
  const weekendProgress: any = round ? ensureWeekend(s, round) : null;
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
  const [resultsData, setResultsData] = useState<{ metric: string, res: any[], grid: any[] | null, replayData?: any, objectiveId?: string, track?: any, award?: any, strategyReviews?: any[] } | null>(null);
  const [raceIsWet, setRaceIsWet] = useState<boolean | null>(
    weekendProgress?.isWet !== undefined ? weekendProgress.isWet : (raceWeekend?.weather.isWet ?? null)
  );
  // A race still running (e.g. after a theme switch remounts this screen) reopens in race control
  const [liveRaceMode, setLiveRaceMode] = useState(() => !!round && !raceAlreadyRun && liveRaceRound() === round.round);
  const [showBriefingModal, setShowBriefingModal] = useState<'quick_sim' | 'race_control' | null>(null);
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
  const generated = useGeneratedStrategies({
    appState: s, teams, track: round, drivers: activeDrivers, grid: weekendProgress?.grid, weekendContext: weekendProgress?.weekendContext,
    count: stratCount,
    enabled: Boolean(round && weekendProgress && activeDrivers.length && !raceAlreadyRun && (view === 'prep' || showBriefingModal)),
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
        strategyReviews: weekendProgress.strategyReviews,
      });
    }
  }, [weekendProgress?.raceComplete, weekendProgress?.finalClassification]);

  const advanceDay = async () => {
    const tick = simulateNextDay(state);
    if (!tick.advanced) return;
    await syncGame();
    const completedText = tick.completedUpgrades.length
      ? ` Upgrade complete: ${tick.completedUpgrades.map((entry: any) => entry.part).join(", ")}.`
      : "";
    const completedFacilities = tick.completedFacilities || [];
    const facilityText = completedFacilities.length
      ? ` Facility complete: ${completedFacilities.map((entry: any) => entry.name).join(", ")}.`
      : "";
    renderWeekend(root, `Advanced to Day ${s.season.currentDay}.${completedText}${facilityText}`);
  };

  // Sprint weekends (calendar flag + the season's sprint setting)
  const sprintWeekend = Boolean(round?.sprint) && s.season.rules?.sprints !== false;

  /**
   * Open a session on the session view: practice, qualifying and the sprint
   * run there (components/session); `null` opens the next one to run.
   */
  const openSession = (id: string | null = null) => {
    if (!raceWindowOpen) {
      setStatusMessage(`Race weekend opens on ${raceDateLabel}. Simulate ${daysUntilRace} more day${daysUntilRace === 1 ? "" : "s"} first.`);
      return;
    }
    setSessionView(id);
    setView('session');
    window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
  };

  const openBriefingModal = (mode: 'quick_sim' | 'race_control') => {
    if (!raceWindowOpen) {
      setStatusMessage(`Race weekend opens on ${raceDateLabel}. Simulate ${daysUntilRace} more day${daysUntilRace === 1 ? "" : "s"} first.`);
      return;
    }
    if (weekendProgress?.raceComplete) {
      setStatusMessage("This Grand Prix race has already been completed. Simulate days to progress the calendar.");
      return;
    }
    if (!weekendProgress?.qualifyingComplete) {
      setStatusMessage("Qualifying must be completed before opening the pre-race briefing.");
      return;
    }
    if (sprintWeekend && !weekendProgress.sprintComplete) {
      setStatusMessage("It's a sprint weekend: run the sprint before the Grand Prix.");
      return;
    }
    setShowBriefingModal(mode);
  };

  const startSimulationMode = async (objectiveId: string) => {
    const mode = showBriefingModal;
    setShowBriefingModal(null);
    if (weekendProgress) {
      weekendProgress.selectedObjective = objectiveId;
      // Store full objective object + finish distribution for post-race evaluation
      const objDef = raceWeekend?.objectives?.find((o: any) => o.id === objectiveId);
      if (objDef) {
        weekendProgress.selectedObjectiveData = { ...objDef, finishDistribution: raceWeekend?.finishDistribution };
      }
    }

    if (mode === 'quick_sim') {
      // The quick race runs lap by lap on the pit wall (components/session/QuickRaceWall.tsx)
      if (weekendCtx) beginRace(s, weekendCtx, 'RACE', { objective: objectiveId, mode: 'quick' });
      setSessionView('RACE');
      setView('session');
      setStatusMessage(`${round!.name}: cars on the grid. Run the race from the pit wall.`);
      syncGame();
    } else if (mode === 'race_control') {
      if (weekendCtx) beginRace(s, weekendCtx, 'RACE', { objective: objectiveId, mode: 'control' });
      syncGame();
      setLiveRaceMode(true);
    }
  };

  const handleRaceComplete = async (finalClassification: any, replayData: any) => {
    setLiveRaceMode(false);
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
      const dotwAward = processDriverOfTheWeek(state, s.raceHistory[s.raceHistory.length - 1]);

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
      
      setResultsData({ metric: 'time', res, grid: weekendProgress?.grid || null, replayData, objectiveId: objId, track: round, award: dotwAward, strategyReviews });
      setView('results');
      validateFinalClassification(finalClassification, standingsBefore, s.standings, historyRecord);

      setStatusMessage(`${round!.name} complete. Net finance result: ${financeReport.netProfit >= 0 ? "+" : ""}$${financeReport.netProfit}M. Car XP is now ${s.team!.carXP}/100. Day simulation is now unlocked.`);
      await syncGame();
    } catch (error: any) {
      setStatusMessage(`Race processing failed. ${error.message}`);
    }
    setLoading(false);
  };

  /** A quick race finished on the pit wall: same post-race processing as race control. */
  const handleQuickRaceFinish = async (sim: any) => {
    const { finishers, replayData } = sim.finish();
    finishers.forEach((f: any) => Object.freeze(f));
    await handleRaceComplete(Object.freeze({ results: Object.freeze(finishers) }), replayData);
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

  if (liveRaceMode && round && weekendProgress?.grid) {
    return (
      <RaceControl
        teams={teams}
        track={round}
        laps={round.laps}
        qualifyingGrid={weekendProgress.grid}
        selectedStrategies={weekendProgress.selectedStrategies}
        selectedObjective={weekendProgress.selectedObjective}
        weekendContext={weekendProgress.weekendContext}
        onRaceComplete={handleRaceComplete}
      />
    );
  }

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

  // Rival for the pre-race briefing (unchanged)
  const sortedTeams = constructorEntries(s);
  const rivals = sortedTeams.filter((t: any) => t[0] !== s.team!.name).map((t: any) => ({ name: t[0], points: t[1] })).slice(0, 3);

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
        loading={loading} canAdvanceDay={canAdvanceDay}
        onOpenSession={openSession} activeSessionId={activeView === 'session' ? shownSession?.id ?? null : null}
        onQuickSim={() => openBriefingModal('quick_sim')} onRaceControl={() => openBriefingModal('race_control')}
        onAdvanceDay={advanceDay} statusMessage={statusMessage}
      />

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
              onChanged={() => { setWeekendTick((n) => n + 1); if (typeof weekendProgress?.isWet === 'boolean') setRaceIsWet(weekendProgress.isWet); }}
              onStatus={(m: string) => { if (m) setStatusMessage(m); }}
              onContinue={() => { setSessionView(null); window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' }); }}
              onShowResults={(id: string) => { setSessionView(id); window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' }); }}
              onStartGrandPrix={(mode: 'quick_sim' | 'race_control') => openBriefingModal(mode)}
              onOpenRaceControl={() => setLiveRaceMode(true)}
              onGrandPrixFinish={handleQuickRaceFinish}
              raceControlLive={liveRaceMode}
            />
          )}

          {activeView === 'results' && !resultsData && s.previousWeekend && <PreviousWeekend s={s} />}

          {activeView === 'results' && resultsData && (
            <div className="wk-results" key={resultsData.metric}>{renderResults()}</div>
          )}
        </motion.div>
      </AnimatePresence>

      {/* Pre-Race Briefing Modal Overlay */}
        <PreRaceBriefingModal
          isOpen={showBriefingModal !== null}
          mode={showBriefingModal}
          onClose={() => setShowBriefingModal(null)}
          onConfirm={startSimulationMode}
          selectedObjective={briefingSelectedObjective}
          setSelectedObjective={setBriefingSelectedObjective}
          raceWeekend={raceWeekend}
          briefingData={(() => {
            // From the strategy generator: the locked plan's prediction, else the recommended strategy
            const lead = activeDrivers[0]?.name;
            const set = raceIsWet ? generated.wet : generated.dry;
            const strats = lead ? set?.results?.[lead]?.strategies || [] : [];
            const locked = lead ? weekendProgress?.selectedStrategies?.[raceIsWet ? wetPlanKey(lead) : lead] : null;
            const pick = strats.find((x: any) => x.label === locked) || strats.find((x: any) => x.recommended) || null;
            const pred = lead ? weekendProgress?.strategyPredictions?.[raceIsWet ? wetPlanKey(lead) : lead] : null;
            const mean = pick?.sim?.meanFinish ?? pred?.predicted?.meanFinish ?? null;
            return {
              expectedFinish: mean != null ? `P${Math.round(mean)}` : '–',
              confidence: pick ? Math.round(pick.confidence.value * 100) : null,
              rivalTeam: rivals[0]?.name || 'Rivals',
              isWet: raceIsWet,
              strategyType: pick ? `${pick.letter} · ${pick.name}` : locked ? String(locked).split('(')[0].trim() : 'Not generated yet',
              startTyre: pick?.plan?.compounds?.[0] || pred?.plan?.compounds?.[0] || '–',
            };
          })()}
        />

    </div>
  );
};

export function renderWeekend(root: HTMLElement, flashMessage = "") {
  mountLayout(root, 'weekend', <WeekendPage root={root} initialFlashMessage={flashMessage} />, () => renderWeekend(root, flashMessage));
}
