import React, { useState } from 'react';
import { Line } from 'react-chartjs-2';
import { Chart as ChartJS, CategoryScale, LinearScale, PointElement, LineElement, Tooltip, Filler } from 'chart.js';
import { HUB, btn, btnClass } from '../HubLayout.tsx';
import {
  getDriverDevelopmentView, quoteTraining, startTraining, cancelTraining,
  TRAINING_PROGRAMMES, TRAINING_INTENSITY, DEV_ATTRIBUTES,
} from '../../game/driverDevelopment.js';
import type { ConfirmSpec } from './DriverDeck.tsx';
import './development.css';
import { RatingPanel } from '../ratings/RatingPanel';

ChartJS.register(CategoryScale, LinearScale, PointElement, LineElement, Tooltip, Filler);

const LABEL: Record<string, string> = Object.fromEntries(DEV_ATTRIBUTES.map((a: any) => [a.key, a.label]));
const signed = (v: number, dp = 1) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(dp)}`;
const tone = (v: number) => (v > 0.005 ? 'is-up' : v < -0.005 ? 'is-down' : '');

type Props = {
  driver: any;
  appState: any;
  /** Called after training starts or stops so the page can save and re-render. */
  onChanged: (message: string) => void;
  confirm: (spec: ConfirmSpec) => void;
};

/**
 * Driver development: progression, confidence, rating graph and the team
 * principal's training programmes (game/driverDevelopment.js).
 */
export function DevelopmentPanel({ driver, appState, onChanged, confirm }: Props) {
  const [intensity, setIntensity] = useState<'light' | 'standard' | 'intensive'>('standard');
  const view = getDriverDevelopmentView(driver, appState);
  const surname = driver.name.split(' ').pop();

  // History is mutated in place after each race, so this is recomputed every render (cheap)
  const graph = (() => {
    const points = view.history.filter((h: any) => Number.isFinite(h.ovr));
    if (points.length < 2) return null;
    return {
      labels: points.map((h: any) => (h.kind === 'season' ? `S${h.season} end` : `S${h.season} R${h.round}`)),
      datasets: [{
        label: 'OVR',
        data: points.map((h: any) => h.ovr),
        borderColor: 'rgba(237,237,237,0.9)',
        backgroundColor: 'rgba(237,237,237,0.06)',
        borderWidth: 2,
        pointRadius: points.map((h: any) => (h.kind === 'season' ? 4 : 2)),
        pointBackgroundColor: points.map((h: any) => (h.delta > 0.005 ? HUB.positive : h.delta < -0.005 ? HUB.negative : 'rgba(237,237,237,0.6)')),
        tension: 0.25,
        fill: true,
      }],
    };
  })();

  const graphOptions: any = {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    plugins: {
      legend: { display: false },
      tooltip: {
        callbacks: {
          afterLabel: (ctx: any) => {
            const h = view.history.filter((x: any) => Number.isFinite(x.ovr))[ctx.dataIndex];
            if (!h) return '';
            const lines = [`Change ${signed(h.delta, 2)}`];
            if (h.rating) lines.push(`Race grade ${h.rating}/10`);
            (h.notes || []).slice(0, 3).forEach((n: string) => lines.push(n));
            return lines;
          },
        },
      },
    },
    scales: {
      x: { ticks: { color: 'rgba(237,237,237,0.45)', maxRotation: 0, autoSkip: true, maxTicksLimit: 8, font: { size: 10 } }, grid: { display: false } },
      y: { ticks: { color: 'rgba(237,237,237,0.45)', font: { size: 10 } }, grid: { color: 'rgba(237,237,237,0.06)' }, suggestedMin: Math.floor(view.ovrExact - 2), suggestedMax: Math.ceil(Math.max(view.ovrExact + 1, view.potential)) },
    },
  };

  const recent = view.history.filter((h: any) => h.kind !== 'season').slice(-6).reverse();
  const g = view.growth;
  const limits: string[] = [];
  if (g.roomF <= 0) limits.push('at potential');
  else if (g.roomF < 0.5) limits.push('close to potential');
  if (g.ageF <= 0.3) limits.push('age');
  if (view.confidence < 45) limits.push('low confidence');

  const begin = (programmeId: string) => {
    const q: any = quoteTraining(driver, programmeId, intensity, appState);
    if (!q) return;
    const gains = Object.entries(q.expectedAttrGain).map(([k, v]) => `${LABEL[k]} +${v}`).join(', ');
    confirm({
      title: `Start ${q.programme.name}?`,
      body: `$${q.cost}M is paid now from the team budget ($${(appState.team?.budget ?? 0).toFixed(1)}M). Over the next ${q.races} race weekends ${driver.name} should gain about ${gains} (≈ +${q.expectedOvrGain.toFixed(2)} OVR).${q.limitedBy ? ` Gains are limited by ${q.limitedBy}.` : ''} Stopping early keeps the gains so far but refunds nothing.`,
      confirm: `Pay $${q.cost}M and start`,
      run: () => {
        const res: any = startTraining(appState, driver, programmeId, intensity);
        onChanged(res.ok ? `${surname} started ${q.programme.name}` : res.reason);
      },
    });
  };

  const stop = () => confirm({
    title: `Stop ${view.training?.programme?.name}?`,
    body: `${driver.name} keeps the gains made so far. The $${view.training?.cost}M already paid is not refunded.`,
    confirm: 'Stop programme',
    danger: true,
    run: () => {
      const res: any = cancelTraining(appState, driver);
      onChanged(res.ok ? `${surname}'s programme stopped` : res.reason);
    },
  });

  return (
    <section className="dv-root" aria-label={`${driver.name} development`}>
      <RatingPanel driver={driver} appState={appState} />
      <div className="dv-grid">
        {/* ── Progress ── */}
        <div className="dm-panel dv-progress">
          <p className="dm-kicker">Progression</p>
          <div className="dv-ovr">
            <div>
              <span className="dv-ovr-val">{view.ovrExact.toFixed(1)}</span>
              <span className="dm-faint">OVR</span>
            </div>
            <div className="dv-ovr-arrow" aria-hidden>→</div>
            <div>
              <span className="dv-ovr-val is-muted">{view.potential}</span>
              <span className="dm-faint">Potential</span>
            </div>
          </div>
          <dl className="dv-facts">
            <div><dt>Confidence</dt><dd className={view.confidence >= 65 ? 'is-up' : view.confidence < 45 ? 'is-down' : ''}>{Math.round(view.confidence)}</dd></div>
            <div><dt>Experience</dt><dd>{view.experience}<em> · {view.starts} starts</em></dd></div>
            <div><dt>Development XP</dt><dd>{view.xp}</dd></div>
            <div><dt>Recent form</dt><dd>{view.formRating != null ? `${view.formRating}/10` : '–'}</dd></div>
          </dl>
          <div className="dm-divider" />
          <p className="dm-kicker">Season {view.season.year} growth</p>
          {[
            { k: 'From racing', v: view.season.race, cap: view.season.raceCap },
            { k: 'From training', v: view.season.training, cap: view.season.trainingCap },
          ].map(r => (
            <div key={r.k} className="dv-cap">
              <span className="dm-muted">{r.k}</span>
              <span className="dv-cap-val">+{r.v.toFixed(2)} <em>/ {r.cap}</em></span>
              <span className="dv-cap-bar"><span style={{ transform: `scaleX(${Math.min(1, r.v / r.cap)})` }} /></span>
            </div>
          ))}
          <p className="dm-faint dv-note">
            Growth rate {Math.round(g.total * 100)}%{g.expF > 1.02 ? ` (early-career learning ×${g.expF.toFixed(2)})` : ''}{limits.length ? `, held back by ${limits.join(', ')}` : ''}. Age decline is applied at the end of each season.
          </p>
        </div>

        {/* ── Graph + recent races ── */}
        <div className="dm-panel dv-history">
          <p className="dm-kicker">Rating progression</p>
          <div className="dv-chart">
            {graph ? <Line data={graph} options={graphOptions} /> : <p className="dm-empty">The graph fills in after {surname}'s first races with the team.</p>}
          </div>
          {recent.length > 0 && (
            <ul className="dv-races">
              {recent.map((h: any) => (
                <li key={h.key + h.kind}>
                  <span className="dv-race-name">{h.race || `Round ${h.round}`}</span>
                  <span className="dv-race-grade">{h.rating != null ? h.rating.toFixed(1) : '–'}</span>
                  <span className={`dv-race-delta ${tone(h.delta)}`}>{signed(h.delta, 2)}</span>
                  <span className="dv-race-notes">{(h.notes || []).join(' · ') || 'No standout moments'}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {/* ── Training ── */}
      <div className="dm-panel dv-training">
        <div className="dv-training-head">
          <div>
            <p className="dm-kicker">Training programme</p>
            <p className="dm-muted dv-sub">Paid up front, delivered over race weekends. One programme at a time.</p>
          </div>
          {!view.training && (
            <div className="dv-seg" role="radiogroup" aria-label="Training intensity">
              {(Object.keys(TRAINING_INTENSITY) as Array<keyof typeof TRAINING_INTENSITY>).map(k => (
                <button key={k} type="button" role="radio" aria-checked={intensity === k}
                  className={`dv-seg-btn ${intensity === k ? 'is-on' : ''}`} onClick={() => setIntensity(k as any)}>
                  {(TRAINING_INTENSITY as any)[k].label}
                </button>
              ))}
            </div>
          )}
        </div>

        {view.training ? (
          <div className="dv-active">
            <div>
              <strong>{view.training.programme?.name}</strong>
              <span className="dm-faint"> · {(TRAINING_INTENSITY as any)[view.training.intensity]?.label} · ${view.training.cost}M</span>
              <p className="dm-muted dv-sub">{view.training.programme?.description}</p>
              <p className="dm-muted dv-sub">
                Delivered so far: {Object.entries(view.training.delivered).length
                  ? Object.entries(view.training.delivered).map(([k, v]: any) => `${LABEL[k]} +${v.toFixed(2)}`).join(', ')
                  : 'nothing yet (gains arrive after each race)'}
              </p>
            </div>
            <div className="dv-active-side">
              <span className="dv-cap-val">{view.training.racesDone} / {view.training.racesTotal} races</span>
              <span className="dv-cap-bar"><span style={{ transform: `scaleX(${view.training.racesDone / view.training.racesTotal})` }} /></span>
              <button type="button" className={btnClass('ghost')} style={btn('ghost', 'sm')} onClick={stop}>Stop programme</button>
            </div>
          </div>
        ) : (
          <div className="dv-programmes">
            {TRAINING_PROGRAMMES.map((p: any) => {
              const q: any = quoteTraining(driver, p.id, intensity, appState);
              const affordable = (appState.team?.budget ?? 0) >= q.cost;
              return (
                <article key={p.id} className="dv-prog">
                  <header>
                    <strong>{p.name}</strong>
                    <span className="dm-faint">{Object.keys(p.focus).map(k => LABEL[k]).join(' · ')}</span>
                  </header>
                  <p className="dm-muted">{p.description}</p>
                  <dl>
                    <div><dt>Cost</dt><dd>${q.cost}M</dd></div>
                    <div><dt>Length</dt><dd>{q.races} races</dd></div>
                    <div><dt>Expected</dt><dd className={q.expectedOvrGain > 0.01 ? 'is-up' : ''}>+{q.expectedOvrGain.toFixed(2)} OVR</dd></div>
                  </dl>
                  {q.limitedBy && <p className="dm-faint">Limited by {q.limitedBy}</p>}
                  <button type="button" className={btnClass('secondary')} style={btn('secondary', 'sm')} disabled={!affordable}
                    title={affordable ? undefined : 'Not enough budget'} onClick={() => begin(p.id)}>
                    {affordable ? 'Start' : 'Not enough budget'}
                  </button>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
