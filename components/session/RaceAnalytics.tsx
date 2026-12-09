import React, { useMemo, useState } from 'react';
import { LineChart, Panel, carCode, teamColor, fmtLap, COMPOUND_COLOR, type Series } from './kit.tsx';

/*
 * Race analytics for the quick race pit wall, all from the simulation's own
 * laps (QuickRaceSim cars + per-lap snapshots) up to the lap on screen.
 */

const TABS = [
  { id: 'pos', label: 'Positions' },
  { id: 'gap', label: 'Gaps' },
  { id: 'deg', label: 'Tyre degradation' },
  { id: 'stints', label: 'Stints' },
  { id: 'pace', label: 'Pace' },
  { id: 'sectors', label: 'Sectors' },
] as const;

function bandsFor(sim: any, lap: number) {
  const out: any[] = [];
  const add = (range: any, label: string, tone: string) => {
    if (!range) return;
    const [a, b] = Array.isArray(range) ? range : [range.start, range.end];
    if (a == null || a > lap) return;
    out.push({ from: a - 0.5, to: Math.min(b, lap) + 0.5, label, tone });
  };
  add(sim.scRange, 'Safety car', 'sc');
  add(sim.vscRange, 'Virtual safety car', 'vsc');
  return out;
}

export function RaceAnalytics({ sim, lap, playerTeam, focus }: { sim: any; lap: number; playerTeam: string; focus: string | null }) {
  const [tab, setTab] = useState<(typeof TABS)[number]['id']>('pos');
  const ours = sim.cars.filter((c: any) => c.isPlayer);
  const focusCar = focus ? sim.carOf(focus) : null;
  const bands = bandsFor(sim, lap);
  const pitMarkers = (c: any) => c.stints.slice(1).filter((st: any) => st.startLap - 1 <= lap).map((st: any) => ({ x: st.startLap - 1, label: `Pit, lap ${st.startLap - 1}: → ${st.compound}` }));

  const content = useMemo(() => {
    if (lap < 1) return <p className="ses-empty">Analytics build up from the first lap.</p>;
    const snaps = sim.snapshots.slice(0, lap);
    if (tab === 'pos') {
      const series: Series[] = sim.cars.map((c: any) => ({
        id: c.driver.name, label: carCode(c.driver.name), color: teamColor(c.team.name, playerTeam),
        emphasis: c.isPlayer || c.driver.name === focus,
        points: [[0, c.gridPos + 1] as [number, number]].concat(snaps.map((s: any) => [s.lap, s.cars.find((x: any) => x.id === c.driver.name)?.pos] as [number, number])),
        markers: c.isPlayer || c.driver.name === focus ? pitMarkers(c) : [],
      }));
      return <LineChart series={series} invert height={230} yLabel="Position" yFormat={(v) => `P${Math.round(v)}`} yDomain={[1, sim.cars.length]} xDomain={[0, sim.laps]} bands={bands} />;
    }
    if (tab === 'gap') {
      const leaderCum = snaps.map((s: any) => Math.min(...s.cars.filter((x: any) => !x.retired).map((x: any) => x.cumulativeTime)));
      const gapSeries = (c: any, color: string, emphasis: boolean) => ({
        id: c.driver.name, label: carCode(c.driver.name), color, emphasis,
        points: snaps.map((s: any, i: number) => {
          const x = s.cars.find((y: any) => y.id === c.driver.name);
          return [s.lap, x && !x.retired && x.distance >= s.lap ? x.cumulativeTime - leaderCum[i] : NaN] as [number, number];
        }),
        markers: pitMarkers(c),
      });
      const series: Series[] = ours.map((c: any, i: number) => gapSeries(c, i === 0 ? 'var(--hub-red-ink)' : 'var(--hub-t1)', true));
      if (focusCar && !focusCar.isPlayer) series.push(gapSeries(focusCar, teamColor(focusCar.team.name, playerTeam), true));
      // Teammate gap
      if (ours.length === 2) {
        series.push({
          id: 'mate', label: `${carCode(ours[1].driver.name)} to ${carCode(ours[0].driver.name)}`, color: 'var(--hub-warn)', dashed: true, emphasis: true,
          points: snaps.map((s: any) => {
            const a = s.cars.find((y: any) => y.id === ours[0].driver.name); const b = s.cars.find((y: any) => y.id === ours[1].driver.name);
            return [s.lap, a && b && !a.retired && !b.retired ? b.cumulativeTime - a.cumulativeTime : NaN] as [number, number];
          }),
        });
      }
      return <LineChart series={series} height={230} yLabel="Gap to leader (s)" yFormat={(v) => `${v.toFixed(1)}s`} xDomain={[0, sim.laps]} bands={bands} />;
    }
    if (tab === 'deg') {
      // Lap time by lap of stint, per stint, fuel-corrected (green-flag laps only)
      const series: Series[] = [];
      const fuelPerLap = 3.0 / sim.laps;
      const neutral = (l: number) => {
        const inR = (r: any) => r && (Array.isArray(r) ? l >= r[0] && l <= r[1] : l >= r.start && l <= r.end);
        return inR(sim.scRange) || inR(sim.vscRange);
      };
      [...ours, ...(focusCar && !focusCar.isPlayer ? [focusCar] : [])].forEach((c: any, ci: number) => {
        c.stints.forEach((st: any, si: number) => {
          const end = Math.min(st.endLap ?? lap, lap);
          const pts: [number, number][] = [];
          for (let l = st.startLap; l <= end; l++) {
            if (l === 1 || neutral(l) || l === st.startLap && si > 0 || l === end && c.stints[si + 1]) continue;
            const t = c.lapTimes[l - 1];
            if (t != null) pts.push([l - st.startLap + 1, t + (l - 1) * fuelPerLap]);
          }
          if (pts.length >= 2) series.push({ id: `${c.driver.name}-${si}`, label: `${carCode(c.driver.name)} ${st.compound[0]}${si + 1}`, color: COMPOUND_COLOR[st.compound] || 'var(--hub-t2)', emphasis: true, dashed: ci > 0, points: pts });
        });
      });
      return (
        <>
          <LineChart series={series} height={230} xLabel="Lap of stint" yLabel="Lap time, fuel corrected" yFormat={(v) => fmtLap(v)} />
          <p className="ses-note">Each line is one stint, coloured by compound (solid: {ours[0] ? carCode(ours[0].driver.name) : '–'}, dashed: {ours[1] ? carCode(ours[1].driver.name) : 'other'}). Fuel burn is removed so the slope is tyre wear; safety-car and pit laps are left out.</p>
        </>
      );
    }
    if (tab === 'stints') {
      const order = (snaps[snaps.length - 1]?.cars || []).map((x: any) => sim.carOf(x.id));
      return (
        <div className="ses-stints" role="img" aria-label="Stint timeline">
          <div className="ses-stints-axis">{[0, 0.25, 0.5, 0.75, 1].map((f) => <span key={f} style={{ left: `${f * 100}%` }}>{Math.round(f * sim.laps)}</span>)}</div>
          {order.map((c: any, i: number) => (
            <div key={c.driver.name} className={`ses-stint-row ${c.isPlayer ? 'is-player' : ''}`}>
              <span className="ses-stint-name">{i + 1} {carCode(c.driver.name)}</span>
              <div className="ses-stint-bar">
                {c.stints.filter((st: any) => st.startLap <= lap).map((st: any, k: number) => {
                  const end = Math.min(st.endLap ?? lap, lap);
                  return <i key={k} style={{ left: `${((st.startLap - 1) / sim.laps) * 100}%`, width: `${(Math.max(1, end - st.startLap + 1) / sim.laps) * 100}%`, background: COMPOUND_COLOR[st.compound] }} title={`${st.compound}: laps ${st.startLap}–${end}`} />;
                })}
                {c.retired && c.lapTimes.length <= lap && <b style={{ left: `${(c.lapTimes.length / sim.laps) * 100}%` }} title={c.dnfReason || 'Retired'}>×</b>}
              </div>
            </div>
          ))}
        </div>
      );
    }
    if (tab === 'pace') {
      const roll = (c: any) => {
        const pts: [number, number][] = [];
        for (let l = 3; l <= Math.min(lap, c.lapTimes.length); l++) {
          const w = c.lapTimes.slice(l - 3, l);
          pts.push([l, w.reduce((a: number, b: number) => a + b, 0) / w.length]);
        }
        return pts;
      };
      const leader = snaps[snaps.length - 1]?.cars?.[0];
      const lc = leader ? sim.carOf(leader.id) : null;
      const series: Series[] = ours.map((c: any, i: number) => ({ id: c.driver.name, label: carCode(c.driver.name), color: i === 0 ? 'var(--hub-red-ink)' : 'var(--hub-t1)', emphasis: true, points: roll(c) }));
      if (lc && !lc.isPlayer) series.push({ id: lc.driver.name, label: `${carCode(lc.driver.name)} (leader)`, color: teamColor(lc.team.name, playerTeam), emphasis: true, dashed: true, points: roll(lc) });
      if (focusCar && !focusCar.isPlayer && focusCar !== lc) series.push({ id: focusCar.driver.name, label: carCode(focusCar.driver.name), color: teamColor(focusCar.team.name, playerTeam), emphasis: true, points: roll(focusCar) });
      const vals = series.flatMap((x) => x.points.map((p) => p[1])).sort((a, b) => a - b);
      const lo = vals[0]; const hi = vals[Math.floor(vals.length * 0.9)] ?? lo + 2;
      return <LineChart series={series} height={230} yLabel="3-lap average" yFormat={(v) => fmtLap(v)} yDomain={[lo - 0.2, hi + 0.3]} xDomain={[0, sim.laps]} bands={bands} />;
    }
    // Sectors: average of the last five green laps vs the best average in the field
    const window = (c: any) => {
      const from = Math.max(1, Math.min(lap, c.sectorTimes.length) - 5);
      const xs = c.sectorTimes.slice(from, Math.min(lap, c.sectorTimes.length));
      if (!xs.length) return null;
      return [0, 1, 2].map((k) => xs.reduce((a: number, s: number[]) => a + s[k], 0) / xs.length);
    };
    const all = sim.cars.filter((c: any) => !c.retired).map((c: any) => ({ c, w: window(c) })).filter((x: any) => x.w);
    const best = [0, 1, 2].map((k) => Math.min(...all.map((x: any) => x.w[k])));
    const show = all.filter((x: any) => x.c.isPlayer || x.c.driver.name === focus);
    const topK = [0, 1, 2].map((k) => all.slice().sort((a: any, b: any) => a.w[k] - b.w[k])[0]);
    return (
      <div className="ses-secgrid">
        {[0, 1, 2].map((k) => (
          <div key={k} className="ses-secbox">
            <p className="ses-label">Sector {k + 1}<span>{sim.sectorModel?.types ? ` · ${{ power: 'Power', aero: 'High-speed', mech: 'Low-speed' }[sim.sectorModel.types[k] as 'power']}` : ''}</span></p>
            <p className="ses-secbest">Best: {topK[k] ? carCode(topK[k].c.driver.name) : '–'} {best[k].toFixed(3)}</p>
            {show.map((x: any) => {
              const d = x.w[k] - best[k];
              return (
                <div key={x.c.driver.name} className="ses-secbar">
                  <span>{carCode(x.c.driver.name)}</span>
                  <i style={{ width: `${Math.max(3, 100 - d * 120)}%`, background: x.c.isPlayer ? 'var(--hub-red-ink)' : teamColor(x.c.team.name, playerTeam) }} />
                  <em>{d < 0.0005 ? 'Best' : `+${d.toFixed(3)}`}</em>
                </div>
              );
            })}
          </div>
        ))}
        <p className="ses-note">Average of each car's last five laps. Sector splits come from the circuit's sector model applied to the simulated lap times.</p>
      </div>
    );
  }, [tab, lap, focus]);

  return (
    <Panel title="Race analytics" code="05" className="ses-analytics" aside={
      <div className="ses-tabs" role="tablist">
        {TABS.map((t) => <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={`ses-tab ${tab === t.id ? 'is-on' : ''}`} onClick={() => setTab(t.id)}>{t.label}</button>)}
      </div>
    }>
      {content}
    </Panel>
  );
}
