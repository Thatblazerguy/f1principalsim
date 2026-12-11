/**
 * awardDefinitions.js
 * ───────────────────
 * Every award in one table. The engine (game/awards/index.js) reads its
 * frequency, eligibility, reward and card edition from here, so a new award is
 * a new entry plus a scoring function, not a new system.
 *
 *   category    weekly | monthly | season
 *   frequency   grand-prix | calendar-month | season-end
 *   eligibility "all" (every classified F1 driver) or "young" (YOUNG_RULE)
 *   rewards     ratingBoost   temporary OVR on every rated attribute (strongest active boost counts, never summed)
 *               boostWeekends race weekends the rating boost covers (weekly awards)
 *               boostWindow   "next-calendar-month" (monthly award)
 *               devMult / devRounds   race-development multiplier for that many Grand Prix rounds
 *               ovr / potential       permanent, applied once at season rollover
 *               milestone     { every, potential }: every N awards in one season → +potential at rollover
 *   edition     the collectible card the award produces
 *   prestige    orders editions: the driver's main card shows their most prestigious relevant one
 */
import { DOTW_CONFIG } from "../driverOfTheWeek.js";

export const YOUNG_RULE = {
  /** Eligible when age is at most this… */
  maxAge: 23,
  /** …OR career F1 starts are fewer than this. */
  startsBelow: 35,
};

export const AWARDS = {
  dotw: {
    id: "dotw", name: "Driver of the Week", short: "DOTW", category: "weekly", frequency: "grand-prix",
    eligibility: "all",
    // The existing Driver of the Week module owns its reward values
    rewards: { ratingBoost: DOTW_CONFIG.boost, boostWeekends: DOTW_CONFIG.durationWeekends },
    edition: { id: "dotw", name: "In-Form" },
    badge: "DOTW", prestige: 50,
    blurb: "Best drive of the Grand Prix against expectations, across the whole grid.",
  },
  ydotw: {
    id: "ydotw", name: "Young Driver of the Week", short: "YDOTW", banner: "Young Talent DOTW", category: "weekly", frequency: "grand-prix",
    eligibility: "young",
    rewards: { ratingBoost: 1, boostWeekends: 1, devMult: 1.25, devRounds: 3, milestone: { every: 3, potential: 1 } },
    edition: { id: "ydotw", name: "Young Talent In-Form" },
    badge: "YDOTW", prestige: 40,
    blurb: "Best drive by a driver aged 23 or under, or with fewer than 35 starts.",
  },
  dotm: {
    id: "dotm", name: "Driver of the Month", short: "DOTM", category: "monthly", frequency: "calendar-month",
    eligibility: "all",
    rewards: { ratingBoost: 1, boostWindow: "next-calendar-month" },
    edition: { id: "dotm", name: "Monthly Performer" },
    badge: "DOTM", prestige: 60,
    blurb: "Most consistent performer against expectations across a calendar month.",
  },
  futurestar: {
    id: "futurestar", name: "Future Star", short: "FS", category: "season", frequency: "season-end",
    eligibility: "young",
    rewards: { ovr: 1, potential: 3, devMult: 1.5, devRounds: 6 },
    edition: { id: "futurestar", name: "Future Star" },
    badge: "FUTURE STAR", prestige: 80,
    blurb: "Best young or inexperienced driver of the season.",
  },
  doty: {
    id: "doty", name: "Driver of the Year", short: "DOTY", category: "season", frequency: "season-end",
    eligibility: "all",
    rewards: { ovr: 1, potential: 1 },
    edition: { id: "doty", name: "Driver of the Year" },
    badge: "DOTY", prestige: 90,
    blurb: "Best driver of the season, judged on far more than the championship table.",
  },
  wdc: {
    id: "wdc", name: "World Drivers' Champion", short: "WDC", banner: "World Champion", category: "season", frequency: "season-end",
    eligibility: "champion",
    rewards: { ovr: 2, potential: 4 },
    edition: { id: "champion", name: "World Champion" },
    badge: "WORLD CHAMPION", prestige: 100,
    blurb: "Winner of the World Drivers' Championship.",
  },
};

/** Season-end ceremony order: the biggest reveal last. */
export const CEREMONY_ORDER = ["futurestar", "doty", "wdc"];

export const awardDef = (type) => AWARDS[type || "dotw"] || null;

/** "+2 OVR next weekend · 1.25× development for 3 rounds" style summary of an award's rewards. */
export function rewardSummary(type) {
  const r = awardDef(type)?.rewards || {};
  const out = [];
  if (r.ratingBoost) out.push(`+${r.ratingBoost} OVR ${r.boostWindow ? "for the whole next month" : r.boostWeekends === 1 ? "next race weekend" : `for ${r.boostWeekends} weekends`}`);
  if (r.ovr) out.push(`+${r.ovr} permanent OVR`);
  if (r.potential) out.push(`+${r.potential} potential`);
  if (r.devMult) out.push(`${r.devMult}× development for ${r.devRounds} Grand Prix`);
  if (r.milestone) out.push(`every ${r.milestone.every} in a season: +${r.milestone.potential} potential`);
  return out;
}
