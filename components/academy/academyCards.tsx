// Trading-card models for academy drivers. The academy rates juniors on its own
// scale (transferMarket.overall via academyEngine.ovr) and only reveals what the
// team has scouted (academyEngine.estimate), so cards here follow both rules:
// the overall matches the academy's tables, and unscouted values stay hidden.
import { cardModel } from '../cards/driverCardModel.ts';
import { SERIES, estimate, ovr, potential, juniorSalary } from '../../game/academyEngine.js';

const CARD_ATTRS = ['pace', 'quali', 'racecraft', 'consistency', 'tyre'];

/** Scouted value as the card expects it: exact number, [low, high] range, or null when unknown. */
function scouted(e: any): number | number[] | null {
  if (!e?.known) return null;
  return e.exact ? e.mid : [e.low, e.high];
}

export function academyCardModel(appState: any, d: any, { ours = false }: { ours?: boolean } = {}) {
  const series = SERIES[d.series as keyof typeof SERIES];
  const teamName = d.loanStatus?.team ?? (d.aiTeam ? `${d.aiTeam} juniors` : d.juniorTeam || series?.label || 'Junior');
  const role = (series?.short ?? 'JR').toUpperCase();
  const scout = ours ? null : {
    level: 0,
    overall: scouted(estimate(appState, d, 'overall', ovr(d))),
    potential: scouted(estimate(appState, d, 'potential', potential(d))),
    attrs: Object.fromEntries(CARD_ATTRS.map((k) => [k, scouted(estimate(appState, d, k, Math.round(d[k] ?? 0)))])),
  };
  return cardModel(d, {
    teamName,
    teamColor: ours ? appState.team?.color : null,
    role,
    overall: ovr(d),
    scout,
    fee: juniorSalary(d),
    feeLabel: 'Salary',
  });
}
