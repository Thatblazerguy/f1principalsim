import React, { useState } from 'react';
import { state } from "../state.js";
import { drivers } from "../data/drivers.js";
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
import { ceremonyPending } from "../game/awards/index.js";
import { SeasonAwardsCeremony } from "../components/awards/AwardsUI.tsx";
import { SeasonFinale, finaleSeen, markFinaleSeen } from "../components/season/SeasonFinale.tsx";
import { mountLayout, HUB, glassCard } from '../components/HubLayout.tsx';
import { AlertCircle, X } from "lucide-react";
import { OffseasonHub } from "../components/offseason/OffseasonHub.tsx";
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
    const [view, setView] = useState<'finale' | 'awards' | 'champion' | 'report' | 'setup'>(() => (finaleSeen(s, awardSeason) ? afterFinale() : 'finale'));
    const [flashMessage, setFlashMessage] = useState(initialFlashMessage);
    const [keepSponsors, setKeepSponsors] = useState<boolean | null>(null);
    const [rosterTick, setRosterTick] = useState(0);
    // The hub remounts after a signing or release; keep the tab the player was on
    const [tab, setTab] = useState<'review' | 'lineup' | 'market'>('review');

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

    // Transfer quote: buy-out and acceptance chance for a contracted driver, salary for a free agent
    const quote = (d: any) => {
      const team = findAiTeamByDriver(d.name) || null;
      return { team, cost: team ? getPoachCost(d, team) : d.salary, chance: team ? getPoachChance(d, team) : null };
    };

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
      setTab('lineup');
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
      setTab('lineup');
      setRosterTick(t => t + 1);
    };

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
      <>
        <OffseasonHub
          key={rosterTick}
          appState={s}
          report={seasonReport}
          roster={roster}
          activeNames={active.map((d: any) => d.name)}
          candidates={candidates}
          quote={quote}
          scoutNotes={getScoutReport}
          advisorNotes={advisorNotes}
          keepSponsors={keepSponsors}
          onSponsors={setKeepSponsors}
          onRelease={handleRelease}
          onSign={handleSign}
          onSetup={() => setView('setup')}
          onReplayFinale={() => setView('finale')}
          onReplayAwards={() => setView('awards')}
          initialTab={tab}
        />
        {flashMessage && (
          <div role="status" style={{ position: 'fixed', bottom: '96px', right: '32px', zIndex: 1000, maxWidth: '400px' }}>
            <SlideUp>
              <div style={{ ...glassCard({ padding: '16px' }), display: 'flex', alignItems: 'center', gap: '12px', boxShadow: '0 8px 24px rgba(0,0,0,0.4)' }}>
                <AlertCircle size={16} strokeWidth={1.5} color={HUB.textMuted} style={{ flexShrink: 0 }} />
                <p style={{ fontSize: '14px', color: HUB.textPrimary, margin: 0, fontWeight: 400, lineHeight: 1.4, flex: 1 }}>{flashMessage}</p>
                <button type="button" onClick={() => setFlashMessage('')} aria-label="Dismiss" style={{ background: 'none', border: 0, color: HUB.textMuted, cursor: 'pointer', padding: 2 }}><X size={14} /></button>
              </div>
            </SlideUp>
          </div>
        )}
      </>
    );
  };

  mountLayout(root, 'offseason', <OffseasonPage />, () => renderOffseason(root, initialFlashMessage));
}
