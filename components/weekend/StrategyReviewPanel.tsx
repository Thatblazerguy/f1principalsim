import React from 'react';
import { ClipboardCheck, Info } from 'lucide-react';
import { tyreDot } from '../HubLayout.tsx';
import { SourceTag } from './StrategyRoom.tsx';

const lastName = (n: string) => String(n || '').split(' ').pop();
const sg = (v: number | null | undefined, d = 1, u = '') =>
  v == null || !Number.isFinite(v) ? '–' : Math.abs(v) < 0.5 * 10 ** -d ? `±0${u}` : `${v > 0 ? '+' : '−'}${Math.abs(v).toFixed(d)}${u}`;
const laps = (arr: number[]) => (arr.length ? arr.map((l) => `L${l}`).join(', ') : 'no stop');

const VERDICT: Record<string, string> = {
  beat: 'Beat the prediction',
  met: 'As predicted',
  below: 'Below the prediction',
  dnf: 'Did not finish',
  'no-prediction': 'No finish prediction',
};

function ReviewCard({ r }: { r: any }) {
  const t = r.time;
  const bk = t.byKind;
  return (
    <article className="sr-review">
      <header className="sr-review-head">
        <div>
          <div className="sr-type">{lastName(r.driver)} · {r.strategy ? `${r.strategy.letter} ${r.strategy.name}` : 'Hand-edited plan'}</div>
          <strong className={`sr-verdict is-${r.verdict}`}>{VERDICT[r.verdict] || r.verdict}</strong>
        </div>
        <span className="sr-review-label">{r.label}</span>
      </header>
      {!r.conditions.match && (
        <p className="wk-note is-warn"><Info size={12} />Planned for a {r.conditions.planned} race, run in the {r.conditions.actual}. The race used {r.conditions.actual === 'wet' ? 'intermediates' : 'the dry plan'}, so pit and pace comparisons are indicative only.</p>
      )}
      <table className="wk-table">
        <thead><tr><th /><th className="num">Predicted</th><th className="num">Actual</th><th className="num">Difference</th></tr></thead>
        <tbody>
          <tr>
            <td>Finish <SourceTag s="simulation" /></td>
            <td className="num">{r.finish.predicted != null ? `P${r.finish.predicted.toFixed(1)}` : '–'}{r.finish.range && <em> (P{Math.round(r.finish.range[0])}–P{Math.round(r.finish.range[1])})</em>}</td>
            <td className="num">{r.finish.actual ? `P${r.finish.actual}` : `DNF${r.finish.dnfReason ? ` · ${r.finish.dnfReason}` : ''}`}</td>
            <td className="num"><em className={r.finish.error == null ? '' : r.finish.error < 0 ? 'is-up' : r.finish.error > 0 ? 'is-down' : ''}>{r.finish.error == null ? '' : `${sg(r.finish.error, 1)} pl.`}</em>{r.finish.inside != null && <em> · {r.finish.inside ? 'inside' : 'outside'} range</em>}</td>
          </tr>
          <tr>
            <td>Pit stops</td>
            <td className="num">{laps(r.pits.planned)}</td>
            <td className="num">{laps(r.pits.actual)}</td>
            <td className="num"><em>{r.pits.followed ? 'Ran as planned' : r.pits.diffs.map((d: number | null) => (d == null ? 'skipped' : sg(d, 0, ' laps'))).join(', ') || 'changed'}</em></td>
          </tr>
          <tr>
            <td>Tyres</td>
            <td className="num"><span className="wk-tyres">{r.pits.plannedCompounds.map((c: string, i: number) => <span key={i}>{tyreDot(c, 8)}</span>)}</span></td>
            <td className="num"><span className="wk-tyres">{r.pits.actualCompounds.map((c: string, i: number) => <span key={i}>{tyreDot(c, 8)}</span>)}</span></td>
            <td />
          </tr>
          <tr>
            <td>Race time over {t.laps} laps <SourceTag s="simulation" /></td>
            <td className="num">{t.predicted.toFixed(1)}s <em>clean air</em></td>
            <td className="num">{t.actual.toFixed(1)}s</td>
            <td className="num"><em className={t.delta > 0 ? 'is-down' : 'is-up'}>{sg(t.delta, 1, 's')}</em></td>
          </tr>
        </tbody>
      </table>
      <div className="sr-review-split">
        <span>Where the time went:</span>
        <span>start {sg(bk.start.delta, 1, 's')}</span>
        <span>clean laps {sg(bk.clean.delta, 1, 's')} <em>({bk.clean.laps}; traffic, battles, mistakes, pace)</em></span>
        <span>pit laps {sg(bk.pit.delta, 1, 's')} <em>({bk.pit.laps})</em></span>
        <span>safety car / VSC {sg(bk.neutral.delta, 1, 's')} <em>({bk.neutral.laps})</em></span>
      </div>
      <table className="wk-table sr-review-stints">
        <thead><tr><th>Stint</th><th className="num">Laps</th><th className="num">Degradation predicted <SourceTag s="simulation" /></th><th className="num">Measured</th><th className="num">Difference</th></tr></thead>
        <tbody>
          {r.stints.map((st: any, i: number) => (
            <tr key={i}>
              <td><span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>{tyreDot(st.compound, 8)}{st.compound}</span> <em>L{st.start}–{st.end}</em></td>
              <td className="num">{st.laps}</td>
              <td className="num">{st.degPredicted != null ? `${st.degPredicted.toFixed(3)} s/lap` : '–'}</td>
              <td className="num">{st.degActual != null ? `${st.degActual.toFixed(3)} s/lap` : <em>too few clean laps</em>}</td>
              <td className="num"><em className={st.degDelta == null ? '' : st.degDelta > 0.02 ? 'is-down' : st.degDelta < -0.02 ? 'is-up' : ''}>{st.degDelta != null ? sg(st.degDelta, 3, 's') : ''}</em></td>
            </tr>
          ))}
        </tbody>
      </table>
    </article>
  );
}

export function StrategyReviewPanel({ reviews, calibration }: { reviews: any[]; calibration?: any }) {
  if (!reviews?.length) return null;
  const c = calibration?.summary;
  return (
    <section className="wk-root sr-review-root" aria-labelledby="sr-review-title">
      <h2 id="sr-review-title" className="wk-panel-title"><ClipboardCheck size={15} strokeWidth={1.5} /> Strategy review: predicted vs actual</h2>
      <div className="sr-reviews">{reviews.map((r) => <ReviewCard key={r.driver} r={r} />)}</div>
      {c?.races ? (
        <p className="wk-note"><Info size={12} />
          Track record over {c.races} driver-race{c.races === 1 ? '' : 's'}: finishes were off by {c.meanAbsError?.toFixed(1)} places on average,
          {' '}{Math.round((c.insideShare || 0) * 100)}% landed inside the predicted range, bias {sg(c.bias, 2)} places
          {' '}({c.bias > 0 ? 'predictions a little optimistic' : c.bias < 0 ? 'predictions a little pessimistic' : 'no lean'}).
          This record is measured, not fed back into the models: nothing is retrained automatically.
        </p>
      ) : null}
    </section>
  );
}

export default StrategyReviewPanel;
