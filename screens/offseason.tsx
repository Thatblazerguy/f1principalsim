import React, { useState, useEffect } from 'react';
import { constructorEntries } from "../utils/championshipModel.js";
import { state } from "../state.js";
import { drivers, getDriverHeadshotUrl } from "../data/drivers.js";
import { renderDashboard } from "./dashboard.tsx";
import { getTeamRoster, getActiveDrivers, setTeamActiveDrivers, ensureTeamState } from "../utils/teamState.js";
import { rotateSponsorOffers } from "../utils/sponsorDeals.js";
import { ensureSponsorship, expireContracts, releaseAllPlayerContracts, runAiSponsorMarket } from "../game/sponsorship/registry.js";
import { snapshotSeasonLivery } from "../utils/teamBranding.js";
import { syncGame } from "../lib/supabaseApi.js";
import { getRoundRaceDay } from "../utils/seasonTimeline.js";
import { runSeasonEnd, applySeasonRollover, processEndOfSeasonFinancials } from "../game/seasonRollover.js";
import { ensureDriverNumbers, applyChampionNumber, pendingChampionDecision } from "../game/driverNumbers.js";
import { ChampionNumberOne } from "../components/numbers/ChampionNumberOne.tsx";
import { ceremonyPending, seasonAwards } from "../game/awards/index.js";
import { SeasonAwardsCeremony } from "../components/awards/AwardsUI.tsx";
import { SeasonFinale, finaleSeen, markFinaleSeen } from "../components/season/SeasonFinale.tsx";
import { mountLayout, HUB, glassCard, statCell, btn, btnClass, sectionLabel, pageTitle, pageSubtitle, statLabel, statValue, pill } from '../components/HubLayout.tsx';
import { ShieldCheck, TrendingUp, Users, DollarSign, Activity, AlertCircle, ChevronRight, Target, CheckCircle, Zap, Star } from "lucide-react";
import { motion } from 'framer-motion';
import { SlideUp } from '../components/ui/motion.tsx';
import { SeasonSetup } from '../components/ui/SeasonSetup.tsx';

function removeDriverFromTeam(team: any, driverName: string) {
  ensureTeamState(team);
  team.drivers = team.drivers.filter((driver: any) => driver.name !== driverName);
  if (team.reserveDriver?.name === driverName) {
    team.reserveDriver = null;
  }
}

function addDriverToTeam(team: any, driver: any) {
  ensureTeamState(team);
  if (team.drivers.length < 2) {
    team.drivers.push(driver);
    return "main";
  }
  if (!team.reserveDriver) {
    team.reserveDriver = driver;
    return "reserve";
  }
  return null;
}

function getAllAssignedDriverNames() {
  const names = new Set();
  if (state.team) {
    getTeamRoster(state.team).forEach((driver: any) => names.add(driver.name));
  }
  state.aiTeams.forEach((team: any) => {
    ensureTeamState(team);
    team.drivers.forEach((driver: any) => names.add(driver.name));
  });
  return names;
}

function findAiTeamByDriver(driverName: string) {
  return state.aiTeams.find((team: any) => team.drivers.some((driver: any) => driver.name === driverName));
}

function getFreeTalentPool(excludedNames = new Set()) {
  const assigned = getAllAssignedDriverNames();
  return drivers.filter((driver: any) => (driver.category === "FREE" || driver.category === "F2") && !assigned.has(driver.name) && !excludedNames.has(driver.name));
}

function getWeightedRandomReplacement(excludedNames = new Set()) {
  const pool = getFreeTalentPool(excludedNames);
  if (!pool.length) return null;
  const weightedPool = pool.flatMap((driver: any) => Array.from({ length: Math.max(1, Math.round(driver.market / 8)) }, () => driver));
  return weightedPool[Math.floor(Math.random() * weightedPool.length)];
}

// Keep track of used names when filling multiple seats to avoid duplicates
const globalFillExclusions = new Set();

function fillAiSeat(team: any) {
  if (team.drivers.length >= 2) return;
  const replacement = getWeightedRandomReplacement(globalFillExclusions);
  if (replacement) {
    addDriverToTeam(team, replacement);
    globalFillExclusions.add(replacement.name);
    // Clear the global exclusions after a short delay in case it's needed again
    setTimeout(() => globalFillExclusions.delete(replacement.name), 1000);
  }
}

function getPoachCost(driver: any, oldTeam: any) {
  const baseCost = Math.round(driver.salary * 1.8 + driver.market * 0.18);
  const teamPremium = oldTeam ? Math.max(4, Math.round(oldTeam.carPerformance / 18)) : 0;
  return baseCost + teamPremium;
}

function getPoachChance(driver: any, oldTeam: any) {
  const s = state as any;
  const carDelta = oldTeam ? (s.team!.carPerformance - oldTeam.carPerformance) / 40 : 0;
  const levelBoost = (s.team!.level || 1) * 0.03;
  const marketResistance = driver.market / 180;
  const ageFactor = driver.age >= 32 ? 0.12 : driver.age <= 23 ? -0.05 : 0;
  const chance = 0.42 + carDelta + levelBoost + ageFactor - marketResistance;
  return Math.max(0.18, Math.min(0.82, chance));
}

function getOffseasonCandidates() {
  const playerDrivers = new Set(getTeamRoster(state.team!).map((driver: any) => driver.name));
  const aiDrivers = state.aiTeams.flatMap((team: any) => team.drivers);
  const allAvailableDrivers = drivers.filter((driver: any) => !playerDrivers.has(driver.name));

  return [...aiDrivers, ...allAvailableDrivers]
    .filter((driver: any, index, array) => array.findIndex((entry: any) => entry.name === driver.name) === index)
    .sort((a: any, b: any) => b.market - a.market || b.pace - a.pace);
}

async function startNextSeason(root: HTMLElement, keepSponsors: boolean, rules: any, newCalendar: any, setFlashMessage: (msg: string) => void) {
  const s = state as any;
  ensureTeamState(s.team!);
  const roster = getTeamRoster(s.team!);
  if (roster.length < 2) {
    setFlashMessage("You need at least two contracted drivers before starting the next season.");
    return;
  }

  const active = getActiveDrivers(s.team!);
  if (active.length < 2) {
    setTeamActiveDrivers(s.team!, roster.slice(0, 2).map((driver: any) => driver.name));
  }

  // Keep this season's livery in the team's history before anything changes.
  snapshotSeasonLivery(s, s.season.year || 1);

  // Sponsors: the player's choice first (release all, no buy-out at the
  // season boundary), then every contract that ends this season returns to
  // the pool (AI teams may renew theirs), then AI teams sign from what is left.
  ensureSponsorship(s, { seedAi: false });
  if (!keepSponsors) releaseAllPlayerContracts(s);
  expireContracts(s, (s.season.year || 1) + 1);

  // Development and progression for the season just finished. Runs BEFORE the
  // standings reset below so AI development, ATR and driver progression use
  // the final classification (count-back included). Synchronous, so it has
  // finished before syncGame() saves. Guarded to run once per season.
  applySeasonRollover(s, { upcomingCalendar: newCalendar });

  s.season = {
    round: 1,
    year: (s.season.year || 1) + 1,
    totalRounds: rules.totalRounds || 24,
    currentDay: getRoundRaceDay(1),
    rules: { ...rules },
    calendar: newCalendar
  };
  s.notifications = [];
  s.team!.pendingUpgrades = [];
  s.weekendProgress = null;
  s.standings = { drivers: {}, teams: {} };
  s.bestFinishes = {};
  s.driverWins = {};
  s.driverPodiums = {};

  const allDriversInPool = [...drivers];
  const getOvr = (d: any) => Math.round((d.pace + d.quali + d.racecraft + d.consistency) / 4);
  const usedDriverNames = getAllAssignedDriverNames();

  if (s.aiTeams) {
    // First, check and fix any AI teams that have duplicate drivers or drivers on player team
    s.aiTeams.forEach((aiTeam: any) => {
      ensureTeamState(aiTeam);
      // Filter out any drivers already on player team or other AI teams
      aiTeam.drivers = aiTeam.drivers.filter((d: any) => {
        if (usedDriverNames.has(d.name) && !s.team?.drivers.some(pd => pd.name === d.name) && !s.aiTeams.some(at => at !== aiTeam && at.drivers.some(td => td.name === d.name))) {
          // Keep if only in this team
          return true;
        }
        if (!usedDriverNames.has(d.name)) {
          // Add to used and keep
          usedDriverNames.add(d.name);
          return true;
        }
        // Remove if already used elsewhere
        return false;
      });
      // Check reserve driver too
      if (aiTeam.reserveDriver) {
        if (usedDriverNames.has(aiTeam.reserveDriver.name)) {
          aiTeam.reserveDriver = null;
        } else {
          usedDriverNames.add(aiTeam.reserveDriver.name);
        }
      }
    });

    // Now, fill any empty seats with available drivers
    s.aiTeams.forEach((aiTeam: any) => {
      ensureTeamState(aiTeam);
      const availableDrivers = allDriversInPool.filter((d: any) => 
        !usedDriverNames.has(d.name) && (d.category === "FREE" || d.category === "F2")
      ).sort((a: any, b: any) => getOvr(b) - getOvr(a));

      // Fill main seats first
      while (aiTeam.drivers.length < 2 && availableDrivers.length > 0) {
        const newDriver = availableDrivers.shift();
        aiTeam.drivers.push(newDriver);
        usedDriverNames.add(newDriver.name);
      }

      // Fill reserve seat
      if (!aiTeam.reserveDriver && availableDrivers.length > 0) {
        const newReserve = availableDrivers.shift();
        aiTeam.reserveDriver = newReserve;
        usedDriverNames.add(newReserve.name);
      }

      // Optional: Try to upgrade drivers if we have better available
      const available85Plus = availableDrivers.filter(d => getOvr(d) >= 85);
      if (available85Plus.length > 0) {
        const teamDrivers = [...aiTeam.drivers];
        teamDrivers.sort((a, b) => getOvr(a) - getOvr(b));
        const weakest = teamDrivers[0];
        if (weakest && getOvr(available85Plus[0]) > getOvr(weakest) + 2) {
          // Replace weakest driver with better available one
          aiTeam.drivers = aiTeam.drivers.filter(d => d.name !== weakest.name);
          usedDriverNames.delete(weakest.name);
          aiTeam.drivers.push(available85Plus[0]);
          usedDriverNames.add(available85Plus[0].name);
        }
      }
    });
  }

  // AI driver swaps (disabled for now to prevent duplicates, can re-enable with proper checks later)
  /*
  if (s.aiTeams && s.aiTeams.length > 1) {
    s.aiTeams.forEach((aiTeam: any, idx: number) => {
      if (Math.random() < 0.15) { 
        const otherTeamIdx = (idx + Math.floor(Math.random() * (s.aiTeams.length - 1)) + 1) % s.aiTeams.length;
        const otherTeam = s.aiTeams[otherTeamIdx];
        
        if (otherTeam && otherTeam.drivers && aiTeam.drivers) {
          const myDriver = aiTeam.drivers[Math.floor(Math.random() * aiTeam.drivers.length)];
          const theirDriver = otherTeam.drivers[Math.floor(Math.random() * otherTeam.drivers.length)];

          if (myDriver && theirDriver && Math.abs(getOvr(myDriver) - getOvr(theirDriver)) < 5) {
            aiTeam.drivers = aiTeam.drivers.map((d: any) => d.name === myDriver.name ? theirDriver : d);
            otherTeam.drivers = otherTeam.drivers.map((d: any) => d.name === theirDriver.name ? myDriver : d);
          }
        }
      }
    });
  }
  */

  // Race numbers for the new season: reservations that ran out are freed,
  // drivers who left the grid keep a claim on theirs, newcomers get one, and
  // last season's champion runs #1 if they claimed it.
  ensureDriverNumbers(s);
  applyChampionNumber(s);

  // New season: AI teams fill any open sponsor slots from the shared pool.
  runAiSponsorMarket(s);
  rotateSponsorOffers(s);

  await syncGame();
  renderDashboard(root);
}

/**
 * End-of-season payouts and the player's report (official classification,
 * paid once per season). Kept for callers of the old name; the logic lives in
 * game/seasonRollover.js.
 */
export function processEndofSeasonFinancials(s: any) {
  const { report, changed } = processEndOfSeasonFinancials(s);
  if (changed) syncGame();
  return report;
}

// UI Components
let rolloverInFlight = false;

export function renderOffseason(root: HTMLElement, initialFlashMessage = "") {
  ensureTeamState(state.team!);

  // Season end runs here, once per navigation, never inside a React render:
  // prize money / TV rights / ATR by official classification, then the driver
  // market (contracts tick, moves, AI renewals). Each part is guarded per
  // season, so re-entering the offseason screen cannot pay or tick twice.
  const seasonEnd = runSeasonEnd(state as any);
  if (seasonEnd.changed) syncGame();
  const seasonReport = seasonEnd.report;

  const OffseasonPage = () => {
    const s = state as any;
    const awardSeason = s.season.year || 1;
    // The season awards ceremony plays once per completed season; the report can replay it
    // Season finale → awards ceremony → the champion's number 1 decision → season report
    const afterFinale = () => (ceremonyPending(s, awardSeason) ? 'awards' : pendingChampionDecision(s) ? 'champion' : 'report');
    const [view, setView] = useState<'finale' | 'awards' | 'champion' | 'report' | 'headquarters' | 'setup'>(() => (finaleSeen(s, awardSeason) ? afterFinale() : 'finale'));
    const [flashMessage, setFlashMessage] = useState(initialFlashMessage);
    const [keepSponsors, setKeepSponsors] = useState<boolean | null>(null);
    const [rosterTick, setRosterTick] = useState(0);

    const roster = getTeamRoster(s.team!);
    const active = getActiveDrivers(s.team!);
    const candidates = getOffseasonCandidates();

    const getOvr = (d: any) => Math.round((d.pace + d.quali + d.racecraft + d.consistency) / 4);

    // AI Scout Reports Generator
    const getScoutReport = (d: any) => {
       const notes = [];
       if (d.quali > 85) notes.push("Exceptional single-lap qualifying pace.");
       if (d.wet > 85) notes.push("Masterful wet-weather driving ability.");
       if (d.racecraft > 85) notes.push("Outstanding racecraft and overtaking capability.");
       if (d.age > 33) notes.push("Late career decline expected soon.");
       else if (d.age < 24 && getOvr(d) > 80) notes.push("Future world champion prospect.");
       if (d.tyre < 70) notes.push("Struggles with tyre management on long stints.");
       return notes.length > 0 ? notes : ["Solid, reliable midfielder."];
    };

    // Scouting Recommendation Stars
    const getScoutStars = (d: any) => {
       const ovr = getOvr(d);
       if (ovr >= 88) return 5;
       if (ovr >= 82) return 4;
       if (ovr >= 75) return 3;
       if (ovr >= 65) return 2;
       return 1;
    };

    // Derived Season Review Stats
    const sortedTeams = constructorEntries(s);
    const constPos = sortedTeams.findIndex(t => t[0] === s.team!.name) + 1;
    const teamPts = s.standings.teams[s.team!.name] || 0;
    
    // Sort AI teams by car level to determine expected finish
    const sortedAiByCar = [...s.aiTeams].sort((a, b) => b.carPerformance - a.carPerformance);
    const myCarRank = sortedAiByCar.filter(a => a.carPerformance > s.team!.carPerformance).length + 1;
    
    let seasonGrade = "C";
    if (constPos === 0) { seasonGrade = "N/A"; }
    else if (constPos < myCarRank) seasonGrade = "A+";
    else if (constPos === myCarRank) seasonGrade = constPos <= 3 ? "A" : "B";
    else if (constPos - myCarRank === 1) seasonGrade = "C";
    else seasonGrade = "D";

    // Engineer Review
    const upgradeCount = s.team!.upgradeHistory?.length || 0;
    const upgradeEfficiency = upgradeCount > 5 ? "Excellent" : upgradeCount > 2 ? "Average" : "Poor";
    const aeroReadiness = s.team!.car?.aero > 70 ? "Strong" : "Requires focus";

    // AI Advisor Notes
    const advisorNotes = [];
    if (roster.length < 2) advisorNotes.push("Urgent: we must sign a second driver to comply with regulations.");
    if (s.team!.budget > 50) advisorNotes.push("Finances are extremely healthy. We can afford a blockbuster signing.");
    else if (s.team!.budget < 10) advisorNotes.push("Budget is dangerously low. R&D next season will be severely restricted.");
    
    const teamPaceAvg = roster.reduce((acc: number, d: any) => acc + d.pace, 0) / (roster.length || 1);
    const teamTyreAvg = roster.reduce((acc: number, d: any) => acc + d.tyre, 0) / (roster.length || 1);
    if (teamTyreAvg < 75) advisorNotes.push("Our driver lineup's biggest weakness remains tyre degradation.");
    if (teamPaceAvg > 85) advisorNotes.push("We possess one of the strongest driver pairings on the grid.");

    const handleRelease = async (driverName: string) => {
      removeDriverFromTeam(s.team!, driverName);
      setTeamActiveDrivers(s.team!, getTeamRoster(s.team!).slice(0, 2).map((driver: any) => driver.name));
      await syncGame();
      setFlashMessage(`${driverName} has been released from the squad.`);
      setRosterTick(t => t + 1);
    };

    const handleSign = async (driver: any) => {
      if (getTeamRoster(s.team!).length >= 3) {
        setFlashMessage("Your roster is already full.");
        return;
      }
      const oldTeam = findAiTeamByDriver(driver.name);
      const moveCost = oldTeam ? getPoachCost(driver, oldTeam) : driver.salary;
      if (s.team!.budget < moveCost) {
        setFlashMessage(`You need $${moveCost}M to sign ${driver.name}.`);
        return;
      }

      if (oldTeam) {
        const poachChance = getPoachChance(driver, oldTeam);
        if (Math.random() > poachChance) {
          setFlashMessage(`${driver.name} rejected the approach and chose to stay at ${oldTeam.name}.`);
          return;
        }
        removeDriverFromTeam(oldTeam, driver.name);
        fillAiSeat(oldTeam);
      }

      s.team!.budget = parseFloat((s.team!.budget - moveCost).toFixed(1));
      addDriverToTeam(s.team!, driver);
      setTeamActiveDrivers(s.team!, getTeamRoster(s.team!).slice(0, 2).map((entry: any) => entry.name));
      await syncGame();
      setFlashMessage(oldTeam
        ? `${driver.name} has joined from ${oldTeam.name} for $${moveCost}M. Their former team signed a replacement from the talent pool.`
        : `${driver.name} has joined your team for $${moveCost}M.`);
      setRosterTick(t => t + 1);
    };

    const isChecklistComplete = roster.length >= 2 && keepSponsors !== null;

    if (view === 'finale') {
      return (
        <SeasonFinale appState={s} season={awardSeason} onDone={() => {
          const first = !finaleSeen(s, awardSeason);
          markFinaleSeen(s, awardSeason);
          syncGame();
          setView(first ? afterFinale() : 'report');
        }} />
      );
    }

    if (view === 'awards') {
      return (
        // Full-screen 3D awards night (a portal), so no page wrapper
        <SeasonAwardsCeremony appState={s} season={awardSeason} onDone={() => { syncGame(); setView(pendingChampionDecision(s) ? 'champion' : 'report'); }} />
      );
    }

    if (view === 'champion') {
      return <ChampionNumberOne appState={s} onDone={async () => { await syncGame(); setView('report'); }} />;
    }

    if (view === 'report') {
      const report = seasonReport;
      if (!report) return <div style={{ color: HUB.textPrimary, padding: '40px', fontFamily: HUB.fontSans }}>Generating end-of-season report…</div>;

      const totalPayout = report.prize + report.tvRights + report.sponsorTotal;

      return (
        <div style={{ paddingBottom: '80px', maxWidth: '1200px', margin: '0 auto' }}>
          <div style={{ marginBottom: '40px' }}>
            {pageTitle(`Season ${s.season.year || 1} report`)}
            {pageSubtitle('Detailed audit of constructors standings, team performance, F1 TV shares, and sponsor payouts.')}
            <button onClick={() => setView('finale')} className={btnClass('secondary')} style={btn('secondary', 'sm', { marginTop: '16px', marginRight: '8px' })}>
              Replay season {awardSeason} finale
            </button>
            {seasonAwards(s, awardSeason).length > 0 && (
              <button onClick={() => setView('awards')} className={btnClass('secondary')} style={btn('secondary', 'sm', { marginTop: '16px' })}>
                Season {awardSeason} awards: {seasonAwards(s, awardSeason).map((a: any) => a.driver).filter((n: string, i: number, arr: string[]) => arr.indexOf(n) === i).join(', ')}
              </button>
            )}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '24px', marginBottom: '24px' }}>
            {/* Card 1: Performance Evaluation */}
            <div style={{ ...glassCard(), display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <h3 style={{ fontSize: '16px', fontWeight: 400, fontFamily: HUB.fontBold, color: HUB.textPrimary, margin: 0, display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Target size={16} strokeWidth={1.5} color={HUB.textMuted} /> Car performance
              </h3>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ fontSize: '13px', color: HUB.textMuted }}>Constructor finish</span>
                  <span style={{ fontSize: '13px', color: HUB.textPrimary, fontWeight: 400, fontFamily: HUB.fontMono }}>P{report.position}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ fontSize: '13px', color: HUB.textMuted }}>Expected rank (car pace)</span>
                  <span style={{ fontSize: '13px', color: HUB.textPrimary, fontWeight: 400, fontFamily: HUB.fontMono }}>P{report.carRank}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: '13px', color: HUB.textMuted }}>Assessment</span>
                  <span style={{
                    fontSize: '13px',
                    fontWeight: 400, fontFamily: HUB.fontBold,
                    color: report.performanceEvaluation.includes('Overperformed') ? HUB.positive : 
                           report.performanceEvaluation.includes('Underperformed') ? HUB.negative : HUB.textPrimary
                  }}>
                    {report.performanceEvaluation}
                  </span>
                </div>
              </div>
            </div>

            {/* Card 2: ATR Handicap */}
            <div style={{ ...glassCard(), display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <h3 style={{ fontSize: '16px', fontWeight: 400, fontFamily: HUB.fontBold, color: HUB.textPrimary, margin: 0, display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Zap size={16} strokeWidth={1.5} color={HUB.textMuted} /> Aerodynamic testing allocation (ATR)
              </h3>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ fontSize: '13px', color: HUB.textMuted }}>Wind tunnel and CFD allocation</span>
                  <span style={{ fontSize: '13px', color: HUB.textPrimary, fontWeight: 400, fontFamily: HUB.fontMono }}>{Math.round(report.atrMultiplier * 100)}%</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ fontSize: '13px', color: HUB.textMuted }}>R&D rate vs baseline</span>
                  <span style={{
                    fontSize: '13px',
                    fontWeight: 400, fontFamily: HUB.fontBold,
                    color: report.atrMultiplier > 1.0 ? HUB.positive : report.atrMultiplier < 1.0 ? HUB.negative : HUB.textPrimary
                  }}>
                    {report.atrMultiplier >= 1.0 ? `+${Math.round((report.atrMultiplier - 1.0) * 100)}%` : `-${Math.round((1.0 - report.atrMultiplier) * 100)}%`}
                  </span>
                </div>
                <p style={{ fontSize: '12px', color: HUB.textFaint, margin: 0, lineHeight: 1.4 }}>
                  Under FIA regulations, lower-placed teams receive higher testing allocations to enable field convergence.
                </p>
              </div>
            </div>
          </div>

          {/* Card 3: Financial summary */}
          <div style={{ ...glassCard(), marginBottom: '24px' }}>
            <h3 style={{ fontSize: '16px', fontWeight: 400, fontFamily: HUB.fontBold, color: HUB.textPrimary, margin: '0 0 20px', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <DollarSign size={16} strokeWidth={1.5} color={HUB.textMuted} /> Season payouts
            </h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              
              <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: `1px solid ${HUB.border}`, paddingBottom: '12px' }}>
                <div>
                  <span style={{ fontSize: '14px', fontWeight: 400, fontFamily: HUB.fontBold, color: HUB.textPrimary, display: 'block' }}>F1 TV rights share</span>
                  <span style={{ fontSize: '11px', color: HUB.textMuted }}>Distribution based on team presence and standings (all teams)</span>
                </div>
                <span style={{ fontSize: '16px', fontWeight: 400, fontFamily: HUB.fontMono, color: HUB.positive }}>+${report.tvRights.toFixed(1)}M</span>
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: `1px solid ${HUB.border}`, paddingBottom: '12px' }}>
                <div>
                  <span style={{ fontSize: '14px', fontWeight: 400, fontFamily: HUB.fontBold, color: HUB.textPrimary, display: 'block' }}>Constructor prize money</span>
                  <span style={{ fontSize: '11px', color: HUB.textMuted }}>Based on final constructors standing (P{report.position}) (all teams)</span>
                </div>
                <span style={{ fontSize: '16px', fontWeight: 400, fontFamily: HUB.fontMono, color: HUB.positive }}>+${report.prize.toFixed(1)}M</span>
              </div>

              {report.sponsorDetails.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <div>
                      <span style={{ fontSize: '14px', fontWeight: 400, fontFamily: HUB.fontBold, color: HUB.textPrimary, display: 'block' }}>Sponsor renewal payouts</span>
                      <span style={{ fontSize: '11px', color: HUB.textMuted }}>Loyalty bonuses and target payouts based on contract satisfaction</span>
                    </div>
                    <span style={{ fontSize: '16px', fontWeight: 400, fontFamily: HUB.fontMono, color: HUB.positive }}>+${report.sponsorTotal.toFixed(1)}M</span>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', padding: '12px', background: HUB.raised, borderRadius: '8px' }}>
                    {report.sponsorDetails.map((sp: any, idx: number) => (
                      <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px' }}>
                        <span style={{ color: HUB.textMuted }}>{sp.slot}: {sp.name}</span>
                        <span style={{ color: HUB.textPrimary, fontWeight: 400, fontFamily: HUB.fontMono }}>+${sp.payout.toFixed(1)}M</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '12px', paddingTop: '12px' }}>
                <span style={{ fontSize: '18px', fontWeight: 400, fontFamily: HUB.fontBold, color: HUB.textPrimary }}>Total payouts</span>
                <span style={{ fontSize: '24px', fontWeight: 400, fontFamily: HUB.fontMono, color: HUB.positive }}>+${totalPayout.toFixed(1)}M</span>
              </div>
            </div>
          </div>

          <button
            onClick={() => setView('headquarters')}
            className={btnClass('primary')}
            style={btn('primary', 'md', { width: '100%' })}
          >
            Continue to offseason
          </button>
        </div>
      );
    }
    
    if (view === 'setup') {
      return (
        <SeasonSetup 
          onComplete={async (rules, newCalendar) => {
             // One rollover per click: a double submit would otherwise roll
             // the new season over too.
             if (rolloverInFlight) return;
             rolloverInFlight = true;
             try {
               await startNextSeason(root, keepSponsors!, rules, newCalendar, setFlashMessage);
             } finally {
               rolloverInFlight = false;
             }
          }} 
          initialRules={s.season.rules}
        />
      );
    }

    return (
      <div style={{ paddingBottom: '80px', maxWidth: '1200px', margin: '0 auto' }}>
        
        {/* Header */}
        <div style={{ marginBottom: '40px', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <div>
            {pageTitle('Offseason')}
            {pageSubtitle(`Review your performance and rebuild the team for Season ${(s.season.year || 1) + 1}.`)}
          </div>
          <div style={{ display: 'flex', gap: '16px' }}>
            <div style={statCell()}>{statLabel('Available budget')}{statValue(`$${(s.team!.budget || 0).toFixed(1)}M`, s.team!.budget > 20 ? HUB.textPrimary : HUB.warning)}</div>
          </div>
        </div>

        {flashMessage && (
          <div style={{ position: 'fixed', bottom: '32px', right: '32px', zIndex: 1000, maxWidth: '400px' }}>
            <SlideUp>
              <div style={{ ...glassCard({ padding: '16px' }), display: 'flex', alignItems: 'center', gap: '12px', boxShadow: '0 8px 24px rgba(0,0,0,0.4)' }}>
                <AlertCircle size={16} strokeWidth={1.5} color={HUB.textMuted} style={{ flexShrink: 0 }} />
                <p style={{ fontSize: '14px', color: HUB.textPrimary, margin: 0, fontWeight: 400, lineHeight: 1.4 }}>{flashMessage}</p>
              </div>
            </SlideUp>
          </div>
        )}

        {/* --- SECTION 1: SEASON REVIEW & AI ADVISOR --- */}
        <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: '24px', marginBottom: '40px' }}>
           
           {/* Season Review Hero */}
           <div style={{ ...glassCard(), position: 'relative', overflow: 'hidden' }}>
             <h3 style={{ fontSize: '16px', fontWeight: 400, fontFamily: HUB.fontBold, color: HUB.textPrimary, margin: '0 0 24px', display: 'flex', alignItems: 'center', gap: '8px' }}><Target size={16} strokeWidth={1.5} color={HUB.textMuted} /> Season {(s.season.year || 1)} Review</h3>
             
             <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '24px' }}>
               <div>
                  <span style={{ fontSize: '11px', color: HUB.textMuted, display: 'block' }}>Season grade</span>
                  <span style={{ fontSize: '28px', fontWeight: 400, fontFamily: HUB.fontBold, color: seasonGrade.includes('A') ? HUB.positive : seasonGrade === 'B' ? HUB.textPrimary : HUB.negative }}>{seasonGrade}</span>
               </div>
               <div>
                  <span style={{ fontSize: '11px', color: HUB.textMuted, display: 'block' }}>Constructors</span>
                  <span style={{ fontSize: '28px', fontWeight: 400, color: HUB.textPrimary, fontFamily: HUB.fontMono }}>{constPos > 0 ? `P${constPos}` : '-'}</span>
               </div>
               <div>
                  <span style={{ fontSize: '11px', color: HUB.textMuted, display: 'block' }}>Points</span>
                  <span style={{ fontSize: '28px', fontWeight: 400, color: HUB.textPrimary, fontFamily: HUB.fontMono }}>{teamPts}</span>
               </div>
               <div>
                  <span style={{ fontSize: '11px', color: HUB.textMuted, display: 'block' }}>Car pace rank</span>
                  <span style={{ fontSize: '28px', fontWeight: 400, color: HUB.textPrimary, fontFamily: HUB.fontMono }}>{myCarRank}</span>
               </div>
             </div>

           </div>

           {/* AI Advisor Panel */}
           <div style={{ ...glassCard(), display: 'flex', flexDirection: 'column' }}>
             <h3 style={{ fontSize: '16px', fontWeight: 400, fontFamily: HUB.fontBold, color: HUB.textPrimary, margin: '0 0 16px', display: 'flex', alignItems: 'center', gap: '8px' }}><Activity size={16} strokeWidth={1.5} color={HUB.textMuted} /> Board advisor</h3>
             <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '12px' }}>
                {advisorNotes.map((note, i) => (
                  <div key={i} style={{ display: 'flex', gap: '12px', alignItems: 'flex-start' }}>
                    <ChevronRight size={16} strokeWidth={1.5} color={HUB.textFaint} style={{ marginTop: '1px', flexShrink: 0 }} />
                    <p style={{ fontSize: '13px', color: HUB.textMuted, margin: 0, lineHeight: 1.4 }}>{note}</p>
                  </div>
                ))}
             </div>
           </div>
        </div>

        {/* --- SECTION 2: TEAM SUMMARY & ENGINEERING --- */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(12, 1fr)', gap: '24px', marginBottom: '40px' }}>
          
          <div style={{ gridColumn: 'span 8' }}>
            <h3 style={{ fontSize: '18px', fontWeight: 400, fontFamily: HUB.fontBold, color: HUB.textPrimary, margin: '0 0 16px', display: 'flex', alignItems: 'center', gap: '8px' }}><Users size={18} strokeWidth={1.5} color={HUB.textMuted} /> Driver roster</h3>
            {roster.length === 0 && <p style={{ fontSize: '14px', color: HUB.textMuted }}>No drivers under contract</p>}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              {roster.map((driver: any) => {
                const ovr = getOvr(driver);
                return (
                  <div key={driver.name} style={{ ...glassCard(), display: 'grid', gridTemplateColumns: 'auto 1fr auto', gap: '24px', alignItems: 'center' }}>
                    <img src={getDriverHeadshotUrl(driver)} alt={driver.name} style={{ width: '80px', height: '80px', borderRadius: '8px', objectFit: 'cover', border: `1px solid ${HUB.border}` }} loading="lazy" />
                    
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '8px' }}>
                        <h4 style={{ fontSize: '18px', fontWeight: 400, fontFamily: HUB.fontBold, color: HUB.textPrimary, margin: 0 }}>{driver.name}</h4>
                        <span style={{ ...pill(false) }}>Age {driver.age}</span>
                      </div>
                      <div style={{ display: 'flex', gap: '24px' }}>
                        <div><span style={{ fontSize: '11px', color: HUB.textMuted, display: 'block' }}>Salary</span><span style={{ fontSize: '14px', color: HUB.textPrimary, fontWeight: 400, fontFamily: HUB.fontMono }}>${driver.salary}M</span></div>
                        <div><span style={{ fontSize: '11px', color: HUB.textMuted, display: 'block' }}>Market value</span><span style={{ fontSize: '14px', color: HUB.textPrimary, fontWeight: 400, fontFamily: HUB.fontMono }}>${driver.market}M</span></div>
                        <div><span style={{ fontSize: '11px', color: HUB.textMuted, display: 'block' }}>Role</span><span style={{ fontSize: '14px', color: HUB.textPrimary, fontWeight: 400, fontFamily: HUB.fontBold }}>{active.find(d => d.name === driver.name) ? 'Active' : 'Reserve'}</span></div>
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '24px' }}>
                      <div style={{ textAlign: 'center' }}>
                         <span style={{ fontSize: '11px', color: HUB.textMuted, display: 'block', marginBottom: '4px' }}>OVR</span>
                         <span style={{ fontSize: '28px', color: HUB.textPrimary, fontWeight: 400, fontFamily: HUB.fontMono }}>{ovr}</span>
                      </div>
                      <button onClick={() => handleRelease(driver.name)} className={btnClass('danger')} style={btn('danger', 'sm')}>Release</button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div style={{ gridColumn: 'span 4', display: 'flex', flexDirection: 'column', gap: '24px' }}>
            <div style={{ ...glassCard() }}>
              <h3 style={{ fontSize: '16px', fontWeight: 400, fontFamily: HUB.fontBold, color: HUB.textPrimary, margin: '0 0 16px', display: 'flex', alignItems: 'center', gap: '8px' }}><TrendingUp size={16} strokeWidth={1.5} color={HUB.textMuted} /> Engineering review</h3>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                 <div style={{ display: 'flex', justifyContent: 'space-between' }}><span style={{ fontSize: '13px', color: HUB.textMuted }}>Car performance</span><span style={{ fontSize: '13px', color: HUB.textPrimary, fontWeight: 400, fontFamily: HUB.fontMono }}>{s.team!.carPerformance}</span></div>
                 <div style={{ display: 'flex', justifyContent: 'space-between' }}><span style={{ fontSize: '13px', color: HUB.textMuted }}>Upgrades this season</span><span style={{ fontSize: '13px', color: HUB.textPrimary, fontWeight: 400, fontFamily: HUB.fontMono }}>{upgradeCount}</span></div>
                 <div style={{ display: 'flex', justifyContent: 'space-between' }}><span style={{ fontSize: '13px', color: HUB.textMuted }}>R&D efficiency</span><span style={{ fontSize: '13px', color: upgradeEfficiency === 'Excellent' ? HUB.positive : upgradeEfficiency === 'Poor' ? HUB.warning : HUB.textPrimary, fontWeight: 400, fontFamily: HUB.fontBold }}>{upgradeEfficiency}</span></div>
                 <div style={{ display: 'flex', justifyContent: 'space-between' }}><span style={{ fontSize: '13px', color: HUB.textMuted }}>Aero platform</span><span style={{ fontSize: '13px', color: HUB.textPrimary, fontWeight: 400, fontFamily: HUB.fontBold }}>{aeroReadiness}</span></div>
              </div>
            </div>

            <div style={{ ...glassCard() }}>
              <h3 style={{ fontSize: '16px', fontWeight: 400, fontFamily: HUB.fontBold, color: HUB.textPrimary, margin: '0 0 16px', display: 'flex', alignItems: 'center', gap: '8px' }}><DollarSign size={16} strokeWidth={1.5} color={HUB.textMuted} /> Finances</h3>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                 <div style={{ display: 'flex', justifyContent: 'space-between' }}><span style={{ fontSize: '13px', color: HUB.textMuted }}>Current budget</span><span style={{ fontSize: '13px', color: HUB.textPrimary, fontWeight: 400, fontFamily: HUB.fontMono }}>${s.team!.budget.toFixed(1)}M</span></div>
                 <div style={{ display: 'flex', justifyContent: 'space-between' }}><span style={{ fontSize: '13px', color: HUB.textMuted }}>Driver salaries</span><span style={{ fontSize: '13px', color: HUB.negative, fontWeight: 400, fontFamily: HUB.fontMono }}>-${roster.reduce((sum: number, d: any) => sum + d.salary, 0)}M</span></div>
                 <div style={{ display: 'flex', justifyContent: 'space-between' }}><span style={{ fontSize: '13px', color: HUB.textMuted }}>Sponsor income projection</span><span style={{ fontSize: '13px', color: HUB.textPrimary, fontWeight: 400, fontFamily: HUB.fontBold }}>High</span></div>
              </div>
            </div>
          </div>

        </div>

        {/* --- SECTION 3: TRANSFER MARKET SCOUTING --- */}
        <div style={{ marginBottom: '40px' }}>
          <h3 style={{ fontSize: '18px', fontWeight: 400, fontFamily: HUB.fontBold, color: HUB.textPrimary, margin: '0 0 16px', display: 'flex', alignItems: 'center', gap: '8px' }}><ShieldCheck size={18} strokeWidth={1.5} color={HUB.textMuted} /> Scouting</h3>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: '16px' }}>
            {candidates.map((driver: any) => {
              const currentTeam = findAiTeamByDriver(driver.name);
              const rosterFull = roster.length >= 3;
              const poachCost = currentTeam ? getPoachCost(driver, currentTeam) : driver.salary;
              const canAfford = s.team!.budget >= poachCost;
              const ovr = getOvr(driver);
              const stars = getScoutStars(driver);
              const reportNotes = getScoutReport(driver);

              return (
                <div key={driver.name} style={{ ...glassCard(), display: 'flex', flexDirection: 'column', gap: '16px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                     <div style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
                        <img src={getDriverHeadshotUrl(driver)} alt={driver.name} style={{ width: '48px', height: '48px', borderRadius: '50%', objectFit: 'cover' }} loading="lazy" />
                        <div>
                           <h4 style={{ fontSize: '16px', fontWeight: 400, fontFamily: HUB.fontBold, color: HUB.textPrimary, margin: '0 0 2px' }}>{driver.name}</h4>
                           <p style={{ fontSize: '11px', color: HUB.textMuted, margin: 0 }}>{currentTeam ? `At ${currentTeam.name}` : "Free agent"} • Age {driver.age}</p>
                        </div>
                     </div>
                     <div style={{ textAlign: 'right' }}>
                        <span style={{ fontSize: '22px', fontWeight: 400, color: HUB.textPrimary, fontFamily: HUB.fontMono, display: 'block' }}>{ovr}</span>
                        <div style={{ display: 'flex', gap: '2px', marginTop: '2px' }}>
                          {Array.from({length: 5}).map((_, i) => (
                             <Star key={i} size={11} strokeWidth={1.5} color={i < stars ? HUB.textPrimary : HUB.borderMid} fill={i < stars ? HUB.textPrimary : 'transparent'} />
                          ))}
                        </div>
                     </div>
                  </div>

                  <div style={{ background: HUB.raised, padding: '12px', borderRadius: '8px' }}>
                     <p style={{ fontSize: '12px', color: HUB.textFaint, margin: '0 0 8px', fontWeight: 400, fontFamily: HUB.fontRegular }}>Scout report</p>
                     <ul style={{ margin: 0, paddingLeft: '16px', color: HUB.textMuted, fontSize: '12px', lineHeight: 1.4 }}>
                       {reportNotes.map((note, i) => <li key={i} style={{ marginBottom: '4px' }}>{note}</li>)}
                     </ul>
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 'auto' }}>
                     <div>
                        <span style={{ fontSize: '11px', color: HUB.textMuted, display: 'block' }}>Transfer fee</span>
                        <span style={{ fontSize: '14px', fontWeight: 400, color: canAfford ? HUB.textPrimary : HUB.negative, fontFamily: HUB.fontMono }}>${poachCost}M</span>
                     </div>
                     <button onClick={() => handleSign(driver)} disabled={rosterFull || !canAfford} className={btnClass('secondary')} style={btn('secondary', 'sm')}>
                       {rosterFull ? 'Roster full' : !canAfford ? 'Cannot afford' : 'Sign driver'}
                     </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* --- SECTION 4: PRE-SEASON CHECKLIST & LAUNCH --- */}
        <div style={{ ...glassCard() }}>
           <h3 style={{ fontSize: '18px', fontWeight: 400, fontFamily: HUB.fontBold, color: HUB.textPrimary, margin: '0 0 24px', display: 'flex', alignItems: 'center', gap: '8px' }}><CheckCircle size={18} strokeWidth={1.5} color={HUB.textMuted} /> Pre-season checklist</h3>
           
           <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', marginBottom: '32px' }}>
             
             {/* Checklist Item: Drivers */}
             <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '16px', background: HUB.raised, border: `1px solid ${roster.length >= 2 ? HUB.border : 'rgba(229,72,77,0.4)'}`, borderRadius: '8px' }}>
               <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                 {roster.length >= 2 ? <CheckCircle size={20} strokeWidth={1.5} color={HUB.positive} /> : <AlertCircle size={20} strokeWidth={1.5} color={HUB.negative} />}
                 <div>
                   <h4 style={{ fontSize: '14px', fontWeight: 400, fontFamily: HUB.fontBold, color: HUB.textPrimary, margin: '0 0 2px' }}>Driver lineup</h4>
                   <p style={{ fontSize: '12px', color: HUB.textMuted, margin: 0 }}>At least 2 contracted drivers are required to race</p>
                 </div>
               </div>
               <span style={{ fontSize: '14px', fontWeight: 400, fontFamily: HUB.fontBold, color: roster.length >= 2 ? HUB.positive : HUB.negative }}>{roster.length}/2</span>
             </div>

             {/* Checklist Item: Sponsors */}
             <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '16px', background: HUB.raised, border: `1px solid ${HUB.border}`, borderRadius: '8px' }}>
               <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                 {keepSponsors !== null ? <CheckCircle size={20} strokeWidth={1.5} color={HUB.positive} /> : <AlertCircle size={20} strokeWidth={1.5} color={HUB.textMuted} />}
                 <div>
                   <h4 style={{ fontSize: '14px', fontWeight: 400, fontFamily: HUB.fontBold, color: HUB.textPrimary, margin: '0 0 2px' }}>Sponsor obligations</h4>
                   <p style={{ fontSize: '12px', color: HUB.textMuted, margin: 0 }}>Keep current sponsors or seek new partners</p>
                 </div>
               </div>
               <div style={{ display: 'flex', gap: '8px' }}>
                 <button onClick={() => setKeepSponsors(true)} aria-pressed={keepSponsors === true} className="hub-btn" style={btn('secondary', 'sm', keepSponsors === true ? { backgroundColor: HUB.accentSoft, borderColor: 'rgba(225,6,0,0.4)' } : {})}>Keep current</button>
                 <button onClick={() => setKeepSponsors(false)} aria-pressed={keepSponsors === false} className="hub-btn" style={btn('secondary', 'sm', keepSponsors === false ? { backgroundColor: HUB.accentSoft, borderColor: 'rgba(225,6,0,0.4)' } : {})}>Seek new</button>
               </div>
             </div>

             {/* Checklist Item: Budget */}
             <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '16px', background: HUB.raised, border: `1px solid ${s.team!.budget >= 0 ? HUB.border : 'rgba(229,72,77,0.4)'}`, borderRadius: '8px' }}>
               <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                 {s.team!.budget >= 0 ? <CheckCircle size={20} strokeWidth={1.5} color={HUB.positive} /> : <AlertCircle size={20} strokeWidth={1.5} color={HUB.negative} />}
                 <div>
                   <h4 style={{ fontSize: '14px', fontWeight: 400, fontFamily: HUB.fontBold, color: HUB.textPrimary, margin: '0 0 2px' }}>Budget approval</h4>
                   <p style={{ fontSize: '12px', color: HUB.textMuted, margin: 0 }}>The team cannot start the season in debt</p>
                 </div>
               </div>
               <span style={{ fontSize: '14px', fontWeight: 400, color: s.team!.budget >= 0 ? HUB.positive : HUB.negative, fontFamily: HUB.fontMono }}>${s.team!.budget.toFixed(1)}M</span>
             </div>

           </div>

           <button 
             onClick={() => setView('setup')} 
             disabled={!isChecklistComplete || s.team!.budget < 0}
             className={btnClass('primary')}
             style={btn('primary', 'md', { width: '100%' })}>
             Continue to season setup
           </button>
        </div>
      </div>
    );
  };

  mountLayout(root, 'offseason', <OffseasonPage />, () => renderOffseason(root, initialFlashMessage));
}
