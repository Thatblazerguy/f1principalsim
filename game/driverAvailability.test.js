import test from 'node:test';
import assert from 'node:assert/strict';
import { state, resetAiTeams } from '../state.js';
import { calendar } from '../data/calendar.js';
import { ensureFinanceState } from '../utils/financeSystem.js';
import { ensureEngineeringState } from '../utils/engineeringSystem.js';
import { generateWeekendContext } from '../utils/weekendForm.js';
import { syncStandingsFromHistory } from '../utils/championshipModel.js';
import { ensureWeekend, currentSession } from './weekend/weekendState.js';
import {
  beginPractice, finishPractice, beginQualifying, runQualiStage, confirmQualiStage, beginRace, createRaceSim, finishSprint, skipPractice,
} from './weekend/sessionRunner.js';
import {
  ensureDriverNumbers, numberStore, assignPlayerNumber, raceNumberOf, permanentNumberOf, availableNumbers, numberInfo,
  openChampionDecision, decideChampionNumber, pendingChampionDecision, applyChampionNumber, markChampionSeen, syncDriverNumbers, STATUS,
} from './driverNumbers.js';
import {
  rollWeekendAvailability, pendingPlayerAbsence, nominateSubstitute, substituteOptions, applyWeekendSubstitutes, eventsForRound,
} from './driverAvailability.js';
import {
  planAiRookies, fp1Teams, recordFp1Appearances, complianceFor, setPlayerRookie, playerFp1Check, eligibleRookies, assessSeasonCompliance, isRookie, enginePartners,
} from './rookieFp1.js';

const miami = calendar.find((t) => t.name === 'Miami Grand Prix');
const bahrain = calendar.find((t) => t.name === 'Bahrain Grand Prix');

function freshCareer({ teamName = 'Williams', round = bahrain } = {}) {
  resetAiTeams();
  const team = state.aiTeams.find((t) => t.name === teamName);
  state.aiTeams = state.aiTeams.filter((t) => t !== team);
  state.team = team;
  team.activeDrivers = team.drivers.map((d) => d.name);
  state.season = { year: 1, round: round.round, totalRounds: 24, currentDay: 1, calendar: [...calendar], rules: { weather: false } };
  state.standings = { drivers: {}, teams: {} };
  state.raceHistory = [];
  state.weekendProgress = null;
  state.raceWeekend = null;
  state.setupLab = undefined;
  state.finance = undefined;
  state.engineering = undefined;
  state.driverNumbers = undefined;
  state.driverAvailability = undefined;
  state.rookieFp1 = undefined;
  state.academy = { level: 1, prospects: [], scouts: [], loanedOut: [], facilities: {} };
  ensureFinanceState(state);
  ensureEngineeringState(state);
}

function weekendCtx(round) {
  const base = [{ ...state.team, drivers: state.team.drivers.slice(0, 2), isPlayerTeam: true }, ...state.aiTeams];
  const teams = applyWeekendSubstitutes(state, round.round, base);
  const wp = ensureWeekend(state, round);
  wp.qualiSeed = 4242;
  if (!wp.weekendContext) { wp.weekendContext = generateWeekendContext(teams, round, [], state); wp.weekendContext.raceSeed = 777; }
  return { round, teams, wp };
}

const always = () => 0; // rng: every roll hits
const never = () => 0.99;

// ─── Race numbers ────────────────────────────────────────────────────────────

test('numbers: the grid is seeded with unique numbers; #1 belongs to the reigning champion', () => {
  freshCareer({ teamName: 'Haas' });
  ensureDriverNumbers(state);
  const st = numberStore(state);
  const nums = Object.values(st.assignments).map((a) => a.number);
  assert.equal(new Set(nums).size, nums.length, 'no two drivers share a number');
  assert.ok(nums.every((n) => n >= 2 && n <= 99));
  assert.ok(!nums.includes(17), 'retired number never assigned');
  for (const t of state.aiTeams) for (const d of [...t.drivers, t.reserveDriver].filter(Boolean)) {
    assert.ok(permanentNumberOf(state, d.name), `${d.name} (AI) has a number`);
  }
  assert.equal(permanentNumberOf(state, 'Lando Norris'), 4);
  assert.equal(raceNumberOf(state, 'Lando Norris'), 1, 'reigning champion races #1 in the first season');
  assert.equal(raceNumberOf(state, 'Max Verstappen'), 3);
  assert.equal(numberInfo(state, 4).championHold, true, "champion's permanent number is held, not free");
  assert.ok(!availableNumbers(st).includes(4));
});

test('numbers: player picks only free numbers, once; provisional numbers can still change', () => {
  freshCareer();
  ensureDriverNumbers(state);
  const st = numberStore(state);
  const [a] = state.team.drivers;
  // Give the player a numberless reserve
  state.team.reserveDriver = { name: 'Test Junior', age: 19, pace: 70, quali: 70, racecraft: 70, consistency: 70, category: 'F2' };
  syncDriverNumbers(state);
  assert.equal(permanentNumberOf(state, 'Test Junior'), null, "player's driver waits to choose");
  assert.equal(assignPlayerNumber(state, 'Test Junior', 1).ok, false, '#1 is the champion\'s');
  assert.equal(assignPlayerNumber(state, 'Test Junior', 17).ok, false, 'retired');
  assert.equal(assignPlayerNumber(state, 'Test Junior', permanentNumberOf(state, 'Max Verstappen')).ok, false, 'taken');
  assert.equal(assignPlayerNumber(state, 'Test Junior', 100).ok, false, 'out of range');
  assert.equal(assignPlayerNumber(state, 'Max Verstappen', availableNumbers(st)[0]).ok, false, 'not our driver');
  const free = availableNumbers(st)[0];
  assert.equal(assignPlayerNumber(state, 'Test Junior', free).ok, true);
  assert.equal(permanentNumberOf(state, 'Test Junior'), free);
  assert.equal(assignPlayerNumber(state, 'Test Junior', availableNumbers(st)[0]).ok, false, 'permanent: no second change');
  assert.equal(assignPlayerNumber(state, a.name, availableNumbers(st)[0]).ok, false, 'seeded race driver keeps theirs');

  // Provisional number (given automatically when a session starts) can be replaced once by choice
  state.team.reserveDriver = { name: 'Second Junior', age: 19, category: 'F2' };
  syncDriverNumbers(state, { autoPlayer: true });
  const prov = st.assignments['Second Junior'];
  assert.ok(prov?.provisional);
  const pick = availableNumbers(st).at(-1);
  assert.equal(assignPlayerNumber(state, 'Second Junior', pick).ok, true);
  assert.equal(st.assignments['Second Junior'].provisional, false);
  assert.ok(!Object.values(st.assignments).some((x) => x.number === prov.number && x !== st.assignments['Second Junior']), 'old provisional number freed');
});

test('numbers: departed drivers keep a claim for two seasons, reclaim on return, then it lapses', () => {
  freshCareer();
  ensureDriverNumbers(state);
  const mercedes = state.aiTeams.find((t) => t.name === 'Mercedes');
  const russell = mercedes.drivers.find((d) => d.name === 'George Russell');
  const n = permanentNumberOf(state, 'George Russell');
  mercedes.drivers = mercedes.drivers.filter((d) => d !== russell);
  syncDriverNumbers(state);
  assert.equal(numberInfo(state, n).status, STATUS.RESERVED);
  assert.equal(numberInfo(state, n).driver, 'George Russell');
  assert.ok(!availableNumbers(numberStore(state)).includes(n));
  // Returns the next season: same number
  state.season.year = 2;
  mercedes.drivers.push(russell);
  syncDriverNumbers(state);
  assert.equal(permanentNumberOf(state, 'George Russell'), n);
  // Leaves again in season 2: reserved through season 4, free in season 5
  mercedes.drivers = mercedes.drivers.filter((d) => d !== russell);
  syncDriverNumbers(state);
  state.season.year = 4; syncDriverNumbers(state);
  assert.equal(numberInfo(state, n).status, STATUS.RESERVED);
  state.season.year = 5; syncDriverNumbers(state);
  assert.equal(numberInfo(state, n).status, STATUS.AVAILABLE);
  assert.equal(numberInfo(state, n).previous?.driver, 'George Russell', 'previous holder kept in history');
});

test('numbers: the player champion chooses #1 once; it applies the next season', () => {
  freshCareer({ teamName: 'Mercedes' });
  ensureDriverNumbers(state);
  const champ = state.team.drivers[0].name;
  const own = permanentNumberOf(state, champ);
  openChampionDecision(state, champ);
  assert.ok(pendingChampionDecision(state), 'decision waits for the player');
  assert.equal(decideChampionNumber(state, 'claim').ok, true);
  assert.equal(decideChampionNumber(state, 'keep').ok, false, 'cannot decide twice');
  assert.equal(pendingChampionDecision(state), null, 'does not reappear');
  openChampionDecision(state, champ);
  assert.equal(state.driverNumbers.champion.decision, 'claim', 're-opening the same season keeps the choice');
  state.season.year = 2;
  syncDriverNumbers(state);
  applyChampionNumber(state);
  assert.equal(raceNumberOf(state, champ), 1);
  assert.equal(permanentNumberOf(state, champ), own, 'permanent number kept for later');
  assert.equal(numberInfo(state, own).status, STATUS.RESERVED);
  // A season later without a new title: back to the permanent number
  state.season.year = 3;
  syncDriverNumbers(state);
  applyChampionNumber(state);
  assert.equal(raceNumberOf(state, champ), own);
});

test('numbers: an AI champion decides by itself and is shown once', () => {
  freshCareer();
  ensureDriverNumbers(state);
  const rec = openChampionDecision(state, 'Max Verstappen');
  assert.ok(['claim', 'keep'].includes(rec.decision));
  assert.equal(rec.decidedBy, 'ai');
  assert.ok(pendingChampionDecision(state), 'shown to the player');
  assert.equal(decideChampionNumber(state, 'keep').ok, false, "player can't decide for an AI champion");
  markChampionSeen(state);
  assert.equal(pendingChampionDecision(state), null);
  state.season.year = 2;
  syncDriverNumbers(state);
  applyChampionNumber(state);
  assert.equal(raceNumberOf(state, 'Max Verstappen') === 1, rec.decision === 'claim');
});

test('numbers: never a duplicate across many syncs with extra drivers', () => {
  freshCareer();
  ensureDriverNumbers(state);
  const pool = ['A One', 'B Two', 'C Three', 'D Four', 'E Five'].map((name) => ({ name, age: 20, category: 'F2' }));
  for (let year = 1; year <= 6; year++) {
    state.season.year = year;
    syncDriverNumbers(state, { extra: pool.slice(0, year % 5 + 1).map((d) => ({ driver: d, team: 'Ferrari', isPlayer: false })), autoPlayer: true });
    const nums = Object.values(numberStore(state).assignments).map((a) => a.number);
    assert.equal(new Set(nums).size, nums.length, `season ${year}: unique`);
    const reserved = Object.keys(numberStore(state).reserved).map(Number);
    assert.ok(reserved.every((n) => !nums.includes(n)), 'reserved numbers are not in use');
  }
});

// ─── Emergencies and substitutes ─────────────────────────────────────────────

test('absence: the player nominates a stand-in who races the sprint weekend and scores', () => {
  freshCareer({ round: miami });
  ensureDriverNumbers(state);
  const absent = state.team.drivers[0].name;
  const reserve = state.team.reserveDriver.name;
  // Only the player's first driver is hit (first roll), nothing else
  let calls = 0;
  rollWeekendAvailability(state, miami.round, { rng: () => (calls++ < 2 ? 0 : 0.99) });
  const ev = pendingPlayerAbsence(state, miami.round);
  assert.ok(ev && ev.driver === absent && ev.reason === 'family');
  assert.equal(rollWeekendAvailability(state, miami.round, { rng: always }).length, 1, 'rolled once per round');

  const ctx0 = weekendCtx(miami);
  assert.equal(beginPractice(state, ctx0, 'FP1', {}), null, 'sessions wait for the nomination');
  assert.ok(substituteOptions(state, ev).some((o) => o.driver.name === reserve));
  assert.equal(nominateSubstitute(state, ev.id, 'Max Verstappen').ok, false, 'another team\'s race driver is not eligible');
  assert.equal(nominateSubstitute(state, ev.id, reserve).ok, true);
  assert.equal(nominateSubstitute(state, ev.id, reserve).ok, false, 'nominated once');

  const ctx = weekendCtx(miami);
  const names = ctx.teams[0].drivers.map((d) => d.name);
  assert.ok(names.includes(reserve) && !names.includes(absent), 'stand-in in the car');
  assert.ok(state.team.drivers.some((d) => d.name === absent), 'contract and roster untouched');
  assert.equal(state.team.reserveDriver.name, reserve, 'reserve still the reserve');

  const fp1 = beginPractice(state, ctx, 'FP1', {});
  assert.ok(fp1.drivers.some((d) => d.name === reserve));
  finishPractice(state, ctx, 'FP1');
  assert.ok(beginQualifying(state, ctx, 'SQ'));
  for (let i = 0; i < 3; i++) { runQualiStage(state, ctx, 'SQ', {}); confirmQualiStage(state, ctx, 'SQ'); }
  assert.ok(ctx.wp.sprintGrid.some((g) => g.driver.name === reserve));
  assert.ok(beginRace(state, ctx, 'SPRINT'));
  const sim = createRaceSim(state, ctx, 'SPRINT');
  while (!sim.finished) sim.step();
  const out = finishSprint(state, ctx, sim);
  const row = out.result.classification.find((r) => r.name === reserve);
  assert.equal(row.teamName, state.team.name, 'stand-in classified for the team');
  assert.ok(!out.result.classification.some((r) => r.name === absent), 'absent driver did not race');
  const hist = state.raceHistory.find((r) => r.type === 'sprint');
  assert.ok(hist.driverResults.some((r) => r.name === reserve && r.team === state.team.name));
  assert.equal(state.standings.drivers[reserve] || 0, row.points, 'points to the stand-in');
  assert.deepEqual(syncStandingsFromHistory(state), [], 'constructor and driver totals agree with history');
  assert.equal(currentSession(ctx.wp, { raceWindowOpen: true }).id, 'Q');

  // Next round: the original driver is back
  state.season.round = miami.round + 1;
  rollWeekendAvailability(state, miami.round + 1, { rng: never });
  const next = applyWeekendSubstitutes(state, miami.round + 1, [{ ...state.team, drivers: state.team.drivers.slice(0, 2), isPlayerTeam: true }]);
  assert.ok(next[0].drivers.some((d) => d.name === absent));
});

test('absence: AI teams pick their own replacement', () => {
  freshCareer();
  // Hit only the first AI team's first driver
  let i = 0;
  const seq = () => { i += 1; return i === 3 ? 0 : 0.99; }; // player rolls 2 seats, then AI seat 0 hits
  rollWeekendAvailability(state, bahrain.round, { rng: seq });
  const evs = eventsForRound(state, bahrain.round);
  assert.equal(evs.length, 1);
  assert.equal(evs[0].isPlayer, false);
  assert.equal(evs[0].status, 'confirmed');
  const ai = state.aiTeams.find((t) => t.name === evs[0].team);
  const ctx = weekendCtx(bahrain);
  const raced = ctx.teams.find((t) => t.name === ai.name).drivers.map((d) => d.name);
  assert.ok(raced.includes(evs[0].substitute) && !raced.includes(evs[0].driver));
  assert.ok(ai.drivers.some((d) => d.name === evs[0].driver), 'AI roster untouched');
});

// ─── Rookie FP1 ──────────────────────────────────────────────────────────────

test('rookies: real-world experience counts, so veterans are not rookies', () => {
  freshCareer();
  const pool = (n) => state.aiTeams.flatMap((t) => [t.reserveDriver]).find((d) => d?.name === n);
  assert.equal(isRookie(state, pool('Mick Schumacher')), false);
  assert.equal(isRookie(state, pool('Leo Fornaroli')), true);
  assert.equal(isRookie(state, pool('Jack Doohan')), false, '6 starts with Alpine');
});

test('rookies: AI teams meet two outings per seat over a season, counted once', () => {
  freshCareer();
  const rounds = state.season.calendar.map((r) => r.round);
  for (const r of rounds) {
    state.season.round = r;
    const teams = [{ ...state.team, drivers: state.team.drivers.slice(0, 2), isPlayerTeam: true }, ...state.aiTeams];
    planAiRookies(state, r, teams);
    const fp1 = fp1Teams(state, r, teams);
    // Rookie appears only in FP1 lineups, never in the base lineup
    for (const t of state.aiTeams) assert.equal(t.drivers.length, 2);
    for (let k = 0; k < teams.length; k++) {
      const changed = fp1[k].drivers.filter((d, i) => d.name !== teams[k].drivers[i].name);
      changed.forEach((d) => assert.ok(isRookie(state, d), `${d.name} is a rookie`));
    }
    recordFp1Appearances(state, r, teams);
    recordFp1Appearances(state, r, teams); // a second call adds nothing
  }
  for (const t of state.aiTeams) {
    const c = complianceFor(state, t.name);
    assert.ok(c.seats.every((s) => s.done >= 2), `${t.name}: ${c.seats.map((s) => s.done).join('/')}`);
    assert.ok(c.seats.every((s) => s.done <= 3), `${t.name} doesn't overdo it`);
  }
  const player = complianceFor(state, state.team.name);
  assert.equal(player.done, 0, 'player outings are never planned for them');
  const fines = assessSeasonCompliance(state);
  assert.deepEqual(fines.map((f) => f.team), [state.team.name]);
  assert.equal(assessSeasonCompliance(state).length, 1, 'fined once');
});

test('rookies: the player plans outings, and FP1 is held once they are overdue', () => {
  freshCareer({ teamName: 'McLaren' }); // reserve Leo Fornaroli is a rookie
  const total = state.season.calendar.length;
  const reserve = state.team.reserveDriver.name;
  const seats = state.team.drivers.slice(0, 2);
  // Round 1: nothing forced
  state.season.round = 1;
  assert.equal(playerFp1Check(state, 1).ok, true);
  assert.equal(setPlayerRookie(state, 1, 0, 'Max Verstappen').ok, false, 'not a rookie');
  assert.equal(setPlayerRookie(state, 1, 0, seats[1].name).ok, false, 'a race driver cannot replace the other');
  assert.equal(setPlayerRookie(state, 1, 0, reserve).ok, true);
  const base = [{ ...state.team, drivers: seats, isPlayerTeam: true }, ...state.aiTeams];
  const fp1 = fp1Teams(state, 1, base);
  assert.equal(fp1[0].drivers[0].name, reserve);
  assert.equal(fp1[0].drivers[1].name, seats[1].name);
  assert.equal(base[0].drivers[0].name, seats[0].name, 'race lineup unchanged');
  recordFp1Appearances(state, 1, base);
  assert.equal(complianceFor(state, state.team.name).seats[0].done, 1);
  // Late in the season, seat 1 owes 2 with 2 rounds left: forced
  state.season.round = total - 1;
  const check = playerFp1Check(state, total - 1);
  assert.equal(check.ok, false);
  assert.deepEqual(check.missing, [1]);
  assert.ok(eligibleRookies(state, state.team, { exclude: new Set(seats.map((d) => d.name)) }).length > 0);

  // FP1 can't start or be skipped while a forced seat is empty
  const round = state.season.calendar[total - 2];
  const ctx = { ...weekendCtx(round) };
  const fctx = { ...ctx, teams: fp1Teams(state, round.round, ctx.teams), baseTeams: ctx.teams };
  assert.equal(beginPractice(state, fctx, 'FP1', {}), null);
  assert.equal(skipPractice(state, fctx, 'FP1'), false);
  assert.equal(setPlayerRookie(state, round.round, 1, reserve).ok, true);
  const fctx2 = { ...ctx, teams: fp1Teams(state, round.round, ctx.teams), baseTeams: ctx.teams };
  assert.ok(beginPractice(state, fctx2, 'FP1', {}));
  const res = finishPractice(state, fctx2, 'FP1');
  assert.equal(res.rookies.filter((a) => a.isPlayer).length, 1);
  assert.equal(complianceFor(state, state.team.name).seats[1].done, 1);
  assert.equal(setPlayerRookie(state, round.round, 0, reserve).ok, false, 'locked once FP1 has run');
});

test('rookies: contracted, academy and same-engine loans only; both cars can run rookies', () => {
  freshCareer({ teamName: 'McLaren' }); // Mercedes power: partners Mercedes, Alpine, Williams
  state.season.round = 1;
  const seats = state.team.drivers.slice(0, 2);
  const ex = new Set(seats.map((d) => d.name));
  const pool = eligibleRookies(state, state.team, { exclude: ex, round: 1 });
  const partners = enginePartners(state, state.team).map((t) => t.name).sort();
  assert.deepEqual(partners, ['Alpine', 'Mercedes', 'Williams']);
  const groups = new Set(pool.map((o) => o.group));
  assert.ok(groups.has('contracted') && groups.has('loan'));
  for (const o of pool) {
    if (o.group === 'loan') assert.ok(partners.includes(o.from), `${o.driver.name} loaned from a partner`);
    assert.ok(isRookie(state, o.driver));
  }
  // Ferrari-family juniors (different power unit) and unattached free agents are not options
  const ferrariJunior = pool.find((o) => o.driver.parentTeam === 'Ferrari' || o.driver.parentTeam === 'Haas');
  assert.equal(ferrariJunior, undefined);
  assert.ok(pool.every((o) => o.driver.parentTeam || o.source === 'reserve' || o.group === 'academy'));
  const outsider = pool.length && state.aiTeams.find((t) => t.name === 'Haas').reserveDriver?.name;
  if (outsider) assert.equal(setPlayerRookie(state, 1, 0, outsider).ok, false, 'no loans across engine makers');

  // Both cars at one FP1, with two different rookies
  const loan = pool.find((o) => o.group === 'loan');
  assert.equal(setPlayerRookie(state, 1, 0, state.team.reserveDriver.name).ok, true);
  assert.equal(setPlayerRookie(state, 1, 1, state.team.reserveDriver.name).ok, false, 'one rookie cannot drive both cars');
  assert.equal(setPlayerRookie(state, 1, 1, loan.driver.name).ok, true);
  const base = [{ ...state.team, drivers: seats, isPlayerTeam: true }, ...state.aiTeams];
  const fp1 = fp1Teams(state, 1, base);
  assert.deepEqual(fp1[0].drivers.map((d) => d.name), [state.team.reserveDriver.name, loan.driver.name]);
  recordFp1Appearances(state, 1, base);
  const c = complianceFor(state, state.team.name);
  assert.equal(c.seats[0].done, 1);
  assert.equal(c.seats[1].done, 1);

  // A loaned rookie booked by us is not offered to the partner the same weekend
  const owner = state.aiTeams.find((t) => t.name === loan.from);
  const theirs = eligibleRookies(state, owner, { exclude: new Set(owner.drivers.map((d) => d.name)), round: 1 });
  assert.equal(theirs.some((o) => o.driver.name === loan.driver.name), false);

  // Academy juniors (18+) are offered to the player
  state.academy = { prospects: [{ name: 'Test Academy Kid', age: 19, pace: 70, quali: 70, racecraft: 70, consistency: 70, series: 'f3' }], loanedOut: [] };
  const withAcademy = eligibleRookies(state, state.team, { exclude: ex, round: 2 });
  assert.ok(withAcademy.some((o) => o.group === 'academy' && o.driver.name === 'Test Academy Kid'));
  state.academy.prospects[0].age = 16;
  assert.equal(eligibleRookies(state, state.team, { exclude: ex, round: 2 }).some((o) => o.driver.name === 'Test Academy Kid'), false, 'superlicence age');
  state.academy = undefined;
});
