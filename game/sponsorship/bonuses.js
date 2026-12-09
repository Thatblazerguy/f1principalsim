/**
 * Sponsor performance bonuses. Pure functions, no imports from finance so
 * financeSystem.js and seasonRollover.js can both use them.
 *
 * A contract's `bonuses` list holds clauses:
 *   { id: 'win'|'podium', amount }                         paid per race
 *   { id: 'constructors', target: P, amount }             season end, finish P or better
 *   { id: 'points', target: N, amount }                   season end, N points or more
 *   { id: 'driversTitle', amount }                        season end, a team driver is champion
 * Payments are recorded on the contract (`bonusLedger`) so a race or a season
 * is never paid twice.
 */

const r1 = (v) => Math.round((v || 0) * 10) / 10;

export const BONUS_LABELS = {
  win: "Per race win",
  podium: "Per podium",
  constructors: "Constructors' position",
  points: "Season points",
  driversTitle: "Drivers' championship",
};

export function describeBonus(b) {
  if (b.id === "constructors") return `Finish P${b.target} or better in the Constructors'`;
  if (b.id === "points") return `Score ${b.target}+ points in the season`;
  if (b.id === "driversTitle") return "A team driver wins the Drivers' title";
  if (b.id === "win") return "Each race win";
  if (b.id === "podium") return "Each podium finish";
  return b.id;
}

/**
 * Per-race bonuses for one team's contracts.
 * @returns {{ total: number, lines: Array<{sponsor: string, id: string, amount: number}> }}
 */
export function payRaceBonuses(contracts, teamName, raceRecord) {
  const results = (raceRecord?.driverResults || []).filter((r) => r.team === teamName && !r.retired);
  const wins = results.filter((r) => r.finishPos === 1).length;
  const podiums = results.filter((r) => r.finishPos <= 3).length;
  const key = `${raceRecord?.season ?? 1}-${raceRecord?.round ?? 0}`;
  const lines = [];
  for (const c of contracts) {
    if (!c?.bonuses?.length) continue;
    c.bonusLedger = c.bonusLedger || {};
    if (c.bonusLedger[key]) continue;
    let paid = 0;
    for (const b of c.bonuses) {
      const n = b.id === "win" ? wins : b.id === "podium" ? podiums : 0;
      if (n > 0) { const amt = r1(b.amount * n); paid += amt; lines.push({ sponsor: c.name, id: b.id, amount: amt }); }
    }
    c.bonusLedger[key] = r1(paid) || true;
  }
  return { total: r1(lines.reduce((s, l) => s + l.amount, 0)), lines };
}

/**
 * Season-end bonuses for one team's contracts.
 * @param {{ year: number, position: number, points: number, driversChampion: boolean }} ctx
 */
export function paySeasonBonuses(contracts, ctx) {
  const key = `season-${ctx.year}`;
  const lines = [];
  for (const c of contracts) {
    if (!c?.bonuses?.length) continue;
    c.bonusLedger = c.bonusLedger || {};
    if (c.bonusLedger[key] !== undefined) continue;
    let paid = 0;
    for (const b of c.bonuses) {
      const hit = b.id === "constructors" ? ctx.position > 0 && ctx.position <= b.target
        : b.id === "points" ? ctx.points >= b.target
        : b.id === "driversTitle" ? !!ctx.driversChampion
        : false;
      if (hit) { paid += b.amount; lines.push({ sponsor: c.name, id: b.id, amount: r1(b.amount), label: describeBonus(b) }); }
    }
    c.bonusLedger[key] = r1(paid);
  }
  return { total: r1(lines.reduce((s, l) => s + l.amount, 0)), lines };
}

/** Bonus clauses paid so far this season on a contract. */
export function bonusesPaidThisSeason(c, year) {
  const ledger = c?.bonusLedger || {};
  return r1(Object.entries(ledger).reduce((s, [k, v]) => (k.startsWith(`${year}-`) || k === `season-${year}`) && typeof v === "number" ? s + v : s, 0));
}
