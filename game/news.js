/**
 * Paddock news: press-style articles the game writes about the player's team.
 *
 * Two announcement kinds open a career:
 *   - "takeover": a new Team Principal takes charge of an existing constructor
 *   - "new-team": a brand-new constructor is entered for the championship
 *
 * Articles are stored newest-first in state.news (capped) and can be re-read
 * from the hub's activity feed.
 */

const MAX_NEWS = 40;
export const SEASON_BASE_YEAR = 2025; // season.year 1 is the 2026 season

export const OUTLETS = ["Paddock Press", "Grid Wire", "Pit Lane Post", "The Apex Report"];

/** Home country of each grid team, used for the dateline and team nationality. */
export const TEAM_HOMES = {
  Mercedes: { city: "Brackley", code: "DE" },
  Ferrari: { city: "Maranello", code: "IT" },
  McLaren: { city: "Woking", code: "GB" },
  "Red Bull Racing": { city: "Milton Keynes", code: "AT" },
  Haas: { city: "Kannapolis", code: "US" },
  Alpine: { city: "Enstone", code: "FR" },
  "Racing Bulls": { city: "Faenza", code: "IT" },
  Williams: { city: "Grove", code: "GB" },
  Audi: { city: "Hinwil", code: "DE" },
  Cadillac: { city: "Fishers", code: "US" },
  "Aston Martin": { city: "Silverstone", code: "GB" },
};

const pick = (arr, rng) => arr[Math.floor(rng() * arr.length) % arr.length];
const seasonLabel = (year) => SEASON_BASE_YEAR + (Number(year) || 1);
const lastName = (name) => String(name || "").trim().split(/\s+/).pop() || name;
const ordinal = (n) => {
  const s = ["th", "st", "nd", "rd"], v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
};

/** Budget handed to a new principal, scaled by how strong the team already is. */
export function takeoverBudget(team) {
  const ovr = team?.specs?.ovr ?? team?.carPerformance ?? 80;
  if (ovr >= 91) return 420;
  if (ovr >= 86) return 320;
  if (ovr >= 80) return 240;
  return 200;
}

/** Where the board expects the team to finish: its rank on the grid by car rating. */
export function boardTarget(team, allTeams) {
  const ovr = (t) => t?.specs?.ovr ?? t?.carPerformance ?? 0;
  const ranked = [...allTeams].sort((a, b) => ovr(b) - ovr(a));
  const rank = ranked.findIndex((t) => t.name === team.name) + 1 || ranked.length;
  return { rank, label: ordinal(rank), of: ranked.length };
}

/** What the team is expected to do, by how strong the car is. */
export function expectationFor(team) {
  const ovr = team?.specs?.ovr ?? team?.carPerformance ?? 80;
  if (ovr >= 91) return { id: "title", label: "Fight for the championship", short: "Title contender" };
  if (ovr >= 86) return { id: "podium", label: "Lead the midfield and chase podiums", short: "Podium hunter" };
  if (ovr >= 80) return { id: "points", label: "Score regular points", short: "Points fighter" };
  return { id: "rebuild", label: "Rebuild and climb the order", short: "Rebuild project" };
}

const principalLabel = (name) => (name && name.trim() ? name.trim() : "The new Team Principal");

/**
 * Article for a principal taking charge of an existing team.
 * @param {{ team: any, principal?: string, year?: number, day?: number, allTeams?: any[], rng?: () => number }} o
 */
export function buildTakeoverArticle({ team, principal = "", year = 1, day = 1, allTeams = [], rng = Math.random }) {
  const who = principalLabel(principal);
  const named = !!principal.trim();
  const surname = named ? lastName(principal) : "the new principal";
  const season = seasonLabel(year);
  const home = TEAM_HOMES[team.name] || { city: "the factory" };
  const exp = expectationFor(team);
  const target = allTeams.length ? boardTarget(team, allTeams) : null;
  const [d1, d2] = (team.drivers || []).map((d) => d.name);
  const lineup = d1 && d2 ? `${d1} and ${d2}` : d1 || "the current race drivers";

  const headlines = {
    title: [`${who} handed the keys at ${team.name} with the title in reach`, `${team.name} name ${who} as Team Principal for ${season} title push`],
    podium: [`${team.name} turn to ${who} to break into the front-runners`, `New era at ${team.name}: ${who} takes charge`],
    points: [`${who} takes over at ${team.name} with points the first goal`, `${team.name} confirm ${who} as new Team Principal`],
    rebuild: [`${who} takes on the ${team.name} rebuild`, `${team.name} hand ${who} the job of turning the team around`],
  };
  const quotes = {
    title: `This team knows how to win. My job is to take away anything that slows us down. We're here for the championship, nothing less.`,
    podium: `The car has a strong base and the people here are hungry. I want us fighting at the front every weekend, not just on the good ones.`,
    points: `We'll be honest about where we are. Points every weekend first, then we build from there. I believe in this group.`,
    rebuild: `Nobody is pretending this is a quick fix. We have a plan, we have time, and I want everyone in ${home.city} to own it with me.`,
  };

  const body = [
    `${team.name} have confirmed ${named ? principal.trim() : "a new Team Principal"} as the team's leader for the ${season} season, ending weeks of speculation in ${home.city} about who would take charge.`,
    `${named ? surname : "The new principal"} inherits a car rated ${Math.round(team.specs?.ovr ?? team.carPerformance)} overall, running ${team.powerUnit || "customer"} power, with ${lineup} retained in the race seats${team.reserveDriver ? ` and ${team.reserveDriver.name} on reserve duty` : ""}.`,
    target
      ? `The board's brief is clear: ${exp.label.toLowerCase()}. Insiders say the target is at least ${target.label} in the Constructors' Championship, which is where the car sits on paper among the ${target.of} teams.`
      : `The board's brief is clear: ${exp.label.toLowerCase()}.`,
    `Staff were briefed at the factory this morning. The first job for ${surname} is the pre-season build, before the team heads to the opening round.`,
  ];

  return {
    id: `news-takeover-${Date.now().toString(36)}`,
    kind: "takeover",
    outlet: pick(OUTLETS, rng),
    kicker: "Team Principal",
    dateline: home.city,
    season,
    day,
    year,
    headline: pick(headlines[exp.id], rng),
    standfirst: `${team.name} turn to new leadership ahead of the ${season} season. The brief: ${exp.label.toLowerCase()}.`,
    body,
    quote: { text: quotes[exp.id], by: named ? `${principal.trim()}, Team Principal` : `${team.name} Team Principal` },
    facts: [
      { label: "Team", value: team.name },
      { label: "Power unit", value: team.powerUnit || "Customer" },
      { label: "Car rating", value: String(Math.round(team.specs?.ovr ?? team.carPerformance)) },
      target ? { label: "Board target", value: `${target.label} or better` } : { label: "Goal", value: exp.short },
    ],
    teamName: team.name,
    color: team.branding?.primary || team.color || "#E10600",
    principal: principal.trim(),
  };
}

/**
 * Article announcing a brand-new constructor.
 * @param {{ team: any, principal?: string, year?: number, day?: number, tierName?: string, gridSize?: number, rng?: () => number }} o
 */
export function buildNewTeamArticle({ team, principal = "", year = 1, day = 1, tierName = "", gridSize = 12, rng = Math.random }) {
  const named = !!principal.trim();
  const season = seasonLabel(year);
  const exp = expectationFor(team);
  const [d1, d2] = (team.drivers || []).map((d) => d.name);
  const lineup = d1 && d2 ? `${d1} and ${d2}` : d1 || "two drivers still to be named";

  const headlines = [
    `${team.name} confirmed as the grid's newest team for ${season}`,
    `The grid grows: ${team.name} enter Formula 1`,
    `${team.name} get the green light for ${season} with ${lineup}`,
  ];
  const quotes = {
    title: `We didn't come here to make up the numbers. We've built a car to win and we expect to be judged on that from race one.`,
    podium: `A new team has nothing to lose. We have a quick car and we want to give the established teams a headache.`,
    points: `Every team on this grid started somewhere. Our job this year is to score points and show we belong.`,
    rebuild: `We know we're starting at the back. That's fine. Watch how fast we learn.`,
  };

  const body = [
    `Formula 1 will have ${gridSize} teams in ${season} after ${team.name} completed their entry, with ${named ? principal.trim() : "a new Team Principal"} leading the project.`,
    `The team have signed ${lineup} for their debut season and will run ${team.powerUnit || "their own"} power units${team.engineProfile?.perk ? `, a deal the team say gives them ${team.engineProfile.perk.replace(/^[+-]/, (s) => (s === "+" ? "" : "minus ")).toLowerCase()}` : ""}.`,
    `${tierName ? `The car has been built to a ${tierName.toLowerCase()} specification, ` : ""}rated ${Math.round(team.specs?.ovr ?? team.carPerformance)} overall before a lap has been run. Rivals expect the newcomers to ${exp.label.toLowerCase()}.`,
    `With $${Math.round(team.budget)}M left in the bank after signings, ${named ? lastName(principal) : "the principal"} has room to develop the car through the year.`,
  ];

  return {
    id: `news-newteam-${Date.now().toString(36)}`,
    kind: "new-team",
    outlet: pick(OUTLETS, rng),
    kicker: "New entry",
    dateline: "Paris",
    season,
    day,
    year,
    headline: pick(headlines, rng),
    standfirst: `A new name joins the championship. ${team.name} will line up with ${lineup} in their first season.`,
    body,
    quote: { text: quotes[exp.id], by: named ? `${principal.trim()}, Team Principal` : `${team.name} Team Principal` },
    facts: [
      { label: "Team", value: team.name },
      { label: "Power unit", value: team.powerUnit || "In-house" },
      { label: "Car rating", value: String(Math.round(team.specs?.ovr ?? team.carPerformance)) },
      { label: "Budget", value: `$${Math.round(team.budget)}M` },
    ],
    teamName: team.name,
    color: team.branding?.primary || team.color || "#E10600",
    principal: principal.trim(),
  };
}

/** Store an article (newest first) and log it in the activity feed. */
export function publishNews(state, article) {
  if (!Array.isArray(state.news)) state.news = [];
  state.news.unshift(article);
  if (state.news.length > MAX_NEWS) state.news = state.news.slice(0, MAX_NEWS);
  if (!Array.isArray(state.notifications)) state.notifications = [];
  state.notifications.unshift({ day: article.day ?? state.season?.currentDay ?? 1, message: `${article.outlet}: ${article.headline}`, articleId: article.id });
  return article;
}

export function findNews(state, id) {
  return (state.news || []).find((a) => a.id === id) || null;
}
