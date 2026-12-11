// Shared display of a driver's rating system (game/driverRatings.js):
// Base OVR, Effective OVR, form, dynamic potential and recent development.
// Read-only.

import { ArrowDown, ArrowRight, ArrowUp } from 'lucide-react';
import { ratingSummary } from '../../game/driverRatings.js';
import { driverBoost } from '../../game/driverOfTheWeek.js';
import './ratings.css';

type Summary = NonNullable<ReturnType<typeof ratingSummary>>;

export function ratingFor(driver: any, appState?: any): Summary | null {
  if (!driver) return null;
  const boost = appState ? driverBoost(appState, driver.name) : 0;
  return ratingSummary(driver, { boost });
}

const signed = (v: number) => (v > 0 ? `+${v}` : `${v}`);

/** Coloured form label, e.g. "Excellent +3". */
export function FormPill({ form, compact = false }: { form: Summary['form']; compact?: boolean }) {
  return (
    <span className={`rt-form is-${form.id}`} title={`Form: ${form.label} (${signed(form.modifier)} to Effective OVR, temporary)`}>
      {compact ? (form.modifier ? signed(form.modifier) : '0') : <>{form.label}{form.modifier ? ` ${signed(form.modifier)}` : ''}</>}
    </span>
  );
}

/** Potential with its trend arrow, e.g. "POT 91 ↑". */
export function PotentialTag({ r }: { r: Summary }) {
  const Icon = r.potentialTrend === 'up' ? ArrowUp : r.potentialTrend === 'down' ? ArrowDown : ArrowRight;
  return (
    <span className={`rt-pot is-${r.potentialTrend}`} title={`Potential ${r.potential} (original ${r.originalPotential}, ${signed(r.potentialChange)})`}>
      {r.potential}
      <Icon size={12} aria-hidden />
    </span>
  );
}

/** One-line rating for tables and lists: base, effective, form, potential. */
export function RatingInline({ driver, appState }: { driver: any; appState?: any }) {
  const r = ratingFor(driver, appState);
  if (!r) return null;
  return (
    <span className="rt-inline">
      <span className="rt-num" title="Base OVR (permanent)">{r.base}</span>
      {r.effective !== r.base && <span className={`rt-eff ${r.effective > r.base ? 'is-up' : 'is-down'}`} title="Effective OVR (temporary)">→ {r.effective}</span>}
      <FormPill form={r.form} compact />
      <PotentialTag r={r} />
    </span>
  );
}

/** Full panel for profiles: the six rating figures and what moved potential. */
export function RatingPanel({ driver, appState, title = 'Rating' }: { driver: any; appState?: any; title?: string }) {
  const r = ratingFor(driver, appState);
  if (!r) return null;
  const last = r.lastPotentialChange;
  const cells: [string, React.ReactNode, string][] = [
    ['Base OVR', r.base, r.atCap ? 'Permanent ability · at the 95 maximum' : 'Permanent ability'],
    ['Effective OVR', <span className={r.effective > r.base ? 'rt-up' : r.effective < r.base ? 'rt-down' : ''}>{r.effective}</span>, 'Base + form' + (r.boost ? ` + ${r.boost} award boost` : '') + ' · temporary'],
    ['Form', <FormPill form={r.form} />, 'From recent race weekends'],
    ['Potential', <PotentialTag r={r} />, 'Projected ceiling · moves each season'],
    ['Original potential', r.originalPotential, <>Change <b className={r.potentialChange > 0 ? 'rt-up' : r.potentialChange < 0 ? 'rt-down' : ''}>{signed(r.potentialChange)}</b></> as any],
    ['Development', <span className={r.development.delta > 0 ? 'rt-up' : r.development.delta < 0 ? 'rt-down' : ''}>{signed(r.development.delta)}</span>, r.development.since ? `Base OVR since ${r.development.since}` : 'No races yet'],
  ];
  return (
    <section className="rt-panel" aria-label={title}>
      <dl className="rt-grid">
        {cells.map(([k, v, sub]) => (
          <div key={k} className="rt-cell">
            <dt>{k}</dt>
            <dd className="rt-big">{v}</dd>
            <dd className="rt-sub">{sub}</dd>
          </div>
        ))}
      </dl>
      <p className="rt-note">
        Effective OVR is temporary and is what races and qualifying use. Base OVR (max 95) and potential change over seasons.
        {last ? ` Last review (season ${last.season}): potential ${signed(last.delta)}${last.reasons?.length ? `: ${last.reasons.join(', ')}` : ''}.` : ''}
      </p>
    </section>
  );
}
