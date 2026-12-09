import React, { useState } from 'react';
import { Team } from "../game/team.js";
import { drivers, getDriverHeadshotUrl } from "../data/drivers.js";
import { assignReplacementReserve, fillEmptySeats, reconcileRosters } from "../data/teams.js";
import { state, resetAiTeams } from "../state.js";
import { renderDashboard } from "./dashboard.tsx";
import { syncGame } from "../lib/supabaseApi.js";
import { getRoundRaceDay } from "../utils/seasonTimeline.js";
import { renderToAppRoot } from "../utils/reactRoot.tsx";
import { HUB } from "../components/HubLayout.tsx";
import { SeasonSetup } from "../components/ui/SeasonSetup.tsx";
import { CreateTeamView, type DriverLike } from "../components/setup/CreateTeamView.tsx";
import { ensureSponsorship } from "../game/sponsorship/registry.js";
import { ensureAllBranding, applyTeamBranding } from "../utils/teamBranding.js";

const teamTiers = [
  {
    id: "tier1", name: "Tier 1", tagline: "Frontrunners",
    why: "Championship contenders from day one. Fast everywhere, stable under pressure, and built to fight for wins immediately.",
    ovr: 94, specs: { aero: 95, chassis: 94, reliability: 93, ovr: 94 },
  },
  {
    id: "tier2", name: "Tier 2", tagline: "Podium hunters",
    why: "Strong enough to steal wins if the leaders wobble. Reliable, balanced, and always in the top-five conversation.",
    ovr: 90, specs: { aero: 90, chassis: 89, reliability: 90, ovr: 90 },
  },
  {
    id: "tier3", name: "Tier 3", tagline: "Midfield scrappers",
    why: "A proper points-fighting package. Driver quality and smart upgrades will decide whether you break into the upper midfield.",
    ovr: 86, specs: { aero: 84, chassis: 86, reliability: 87, ovr: 86 },
  },
  {
    id: "tier4", name: "Tier 4", tagline: "Backmarkers and project teams",
    why: "A long-build project. You start with clear weaknesses and have to develop your way into the fight.",
    ovr: 80, specs: { aero: 78, chassis: 79, reliability: 82, ovr: 80 },
  },
];

const engineProviders = [
  { id: "mercedes", name: "Mercedes", perk: "+5% reliability", price: 25, tradeoff: 'The "Safe" bet; fewer mechanical DNFs.', effects: { reliability: 5, performance: 1.2, retirementModifier: -0.003 } },
  { id: "ferrari", name: "Ferrari", perk: "+5% aero/drag", price: 28, tradeoff: 'The "Speed" bet; tighter car packaging.', effects: { aero: 5, performance: 1.5, qualifyingBoost: 0.5 } },
  { id: "rbpt", name: "RBPT-Ford", perk: "+3% chassis grip", price: 22, tradeoff: 'The "Agility" bet; better in low-speed corners.', effects: { chassis: 3, performance: 1.0, raceBoost: 0.35 } },
  { id: "audi", name: "Audi", perk: "+10% energy recovery", price: 20, tradeoff: 'The "Tech" bet; more battery power per lap.', effects: { performance: 0.9, qualifyingBoost: 0.25, raceBoost: 0.6 } },
  { id: "honda", name: "Honda", perk: "+5% top speed", price: 24, tradeoff: 'The "Power" bet; dominant on straights.', effects: { performance: 1.3, paceBoost: 0.45 } },
  { id: "custom", name: "Custom", perk: "-5% reliability", price: 0, tradeoff: "High risk: zero cost, but high DNF chance.", effects: { reliability: -5, performance: -0.6, retirementModifier: 0.004 } },
];

const budgetOptions = [
  { value: 150, label: "Low" },
  { value: 300, label: "Medium" },
  { value: 500, label: "High" },
  { value: 800, label: "Billionaire" },
];

const teamColourOptions = [
  { name: "Racing Red", hex: "#E10600" },
  { name: "Papaya", hex: "#FF8000" },
  { name: "Petrol Teal", hex: "#00A19B" },
  { name: "Azure", hex: "#2F6FEB" },
  { name: "Racing Green", hex: "#1F8A5B" },
  { name: "Gold", hex: "#C9A54A" },
  { name: "Silver", hex: "#AEB3B9" },
  { name: "Violet", hex: "#7C5CFF" },
];

export function renderSetup(root: HTMLElement) {
  const SetupPage = () => {
    const availableDrivers = drivers.filter(d => d.startupEligible).sort((a, b) => b.market - a.market || a.signingFee - b.signingFee);

    const [teamName, setTeamName] = useState('');
    const [budget, setBudget] = useState(300);
    const [teamColour, setTeamColour] = useState(teamColourOptions[0].hex);
    const [selectedTier, setSelectedTier] = useState(teamTiers[2]);
    const [selectedEngine, setSelectedEngine] = useState(engineProviders[5]);
    const [selectedDriverNames, setSelectedDriverNames] = useState<string[]>([]);
    const [loading, setLoading] = useState(false);
    const [errorMsg, setErrorMsg] = useState('');
    const [setupStep, setSetupStep] = useState<'team' | 'season'>('team');

    const toggleDriver = (name: string) => {
      setSelectedDriverNames(prev => {
        if (prev.includes(name)) return prev.filter(n => n !== name);
        if (prev.length >= 2) return prev;
        return [...prev, name];
      });
    };

    const selectedDrivers = selectedDriverNames.map(name => drivers.find(d => d.name === name)!).filter(Boolean);
    const totalSigningFees = selectedDrivers.reduce((sum, d) => sum + (d.signingFee ?? d.salary ?? 0), 0);
    const totalUpfrontCost = totalSigningFees + selectedEngine.price;
    const remainingBudget = budget - totalUpfrontCost;
    const canSubmit = teamName.trim() !== '' && selectedDriverNames.length === 2 && remainingBudget >= 0;

    const handleNext = () => {
      if (canSubmit) setSetupStep('season');
    };

    const handleCreate = async (rules: any, newCalendar: any) => {
      setLoading(true);
      try {
        resetAiTeams();

        selectedDrivers.forEach(driver => {
          const sourceTeam = state.aiTeams.find(team => 
            team.reserveDriver?.name === driver.name || 
            team.drivers.some((d: any) => d.name === driver.name)
          );
          if (!sourceTeam) return;

          if (sourceTeam.reserveDriver?.name === driver.name) {
            sourceTeam.reserveDriver = null;
          } else {
            sourceTeam.drivers = sourceTeam.drivers.filter((d: any) => d.name !== driver.name);
          }

          fillEmptySeats(state.aiTeams, sourceTeam.name, selectedDriverNames);
        });

        const team = new Team(teamName.trim(), remainingBudget, selectedTier.ovr + (selectedEngine.effects.performance || 0));
        team.powerUnit = selectedEngine.name;
        team.color = teamColour;
        team.specs = {
          ...selectedTier.specs,
          aero: selectedTier.specs.aero + (selectedEngine.effects.aero || 0),
          chassis: selectedTier.specs.chassis + (selectedEngine.effects.chassis || 0),
          reliability: selectedTier.specs.reliability + (selectedEngine.effects.reliability || 0),
          ovr: selectedTier.ovr + (selectedEngine.effects.performance || 0),
        };
        team.originTemplate = selectedTier.name;
        team.engineProfile = selectedEngine;
        team.pendingUpgrades = [];
        selectedDrivers.forEach(driver => team.signDriver(driver));

        state.team = team;
        reconcileRosters(state.team, state.aiTeams);
        state.season = { 
          round: 1, 
          year: 1, 
          totalRounds: rules.totalRounds, 
          currentDay: getRoundRaceDay(1),
          rules: { ...rules },
          calendar: newCalendar
        };
        state.standings = { drivers: {}, teams: {} };
        state.bestFinishes = {};
        state.signedSponsors = {};
        state.notifications = [];
        // A new team starts with no Driver of the Week history or active boosts
        state.driverAwards = { v: 1, history: [], boosts: [] };
        // Fresh sponsor registry: AI teams sign their partners from the shared
        // pool now; the player starts with every slot open.
        (state as any).sponsorship = undefined;
        (state as any).sponsorOffers = [];
        state.aiTeams.forEach((t: any) => { t.sponsorSlots = {}; t.sponsor = null; });
        ensureSponsorship(state);
        ensureAllBranding(state);
        applyTeamBranding(state.team);

        await syncGame();
        renderDashboard(root);
      } catch (err: any) {
        setErrorMsg(err.message);
        setLoading(false);
      }
    };

    if (setupStep === 'season') {
      return (
        <div style={{ backgroundColor: HUB.bg, color: HUB.textPrimary, minHeight: 'calc(100*var(--vh))', fontFamily: HUB.fontRegular, position: 'relative', overflowY: 'auto' }}>
           <SeasonSetup
              onComplete={handleCreate}
              teamSpecs={{
                aero: selectedTier.specs.aero + (selectedEngine.effects.aero || 0),
                chassis: selectedTier.specs.chassis + (selectedEngine.effects.chassis || 0),
                reliability: selectedTier.specs.reliability + (selectedEngine.effects.reliability || 0),
              }}
           />
        </div>
      );
    }

    return (
      <CreateTeamView
        teamName={teamName} onTeamName={setTeamName}
        budget={budget} budgetOptions={budgetOptions} onBudget={setBudget}
        teamColour={teamColour} colourOptions={teamColourOptions} onTeamColour={setTeamColour}
        tiers={teamTiers} selectedTier={selectedTier} onTier={setSelectedTier}
        engines={engineProviders} selectedEngine={selectedEngine} onEngine={e => setSelectedEngine(engineProviders.find(x => x.id === e.id) ?? engineProviders[5])}
        // Driver is a JS class, so TS can't see its fields; the view reads them structurally.
        drivers={availableDrivers as unknown as DriverLike[]} selectedDriverNames={selectedDriverNames} selectedDrivers={selectedDrivers as unknown as DriverLike[]} onToggleDriver={toggleDriver}
        headshotFor={getDriverHeadshotUrl}
        totalSigningFees={totalSigningFees} remainingBudget={remainingBudget}
        canSubmit={canSubmit} loading={loading} errorMsg={errorMsg} onNext={handleNext}
      />
    );
  };

  renderToAppRoot(root, <SetupPage />);
}
