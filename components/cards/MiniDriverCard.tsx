import React from 'react';
import { FitLine } from './DriverCard.tsx';
import { RARITY_INFO, type CardModel } from './driverCardModel.ts';
import './cardBase.css';
import './driverCards.css';
import './editions.css';
import './miniCard.css';

type Props = {
  model: CardModel;
  /** Driver photo (headshot URL). */
  headshot?: string;
  selected?: boolean;
  /** Short tag under the rating, e.g. "Seat 1" or "Reserve". */
  tag?: string;
  onSelect?: () => void;
  label?: string;
};

/**
 * Compact landscape edition of the driver card: rarity frame, overall rating,
 * full name and photo. Text is sized in pixels (not card units) so it stays
 * readable in narrow spaces; the surname shrinks only as far as it must to fit.
 */
export function MiniDriverCard({ model: m, headshot, selected = false, tag, onSelect, label }: Props) {
  const Tag = onSelect ? 'button' : 'div';
  return (
    <Tag
      {...(onSelect ? { type: 'button' as const, onClick: onSelect, 'aria-pressed': selected } : {})}
      aria-label={label ?? `${m.name}, overall ${m.ovrText}${m.boost ? ` including a ${m.boost} point boost` : ''}, ${RARITY_INFO[m.rarity].label}`}
      data-rarity={m.rarity}
      className={`dc-scope dc-wrap dc-mini ${selected ? 'is-selected' : ''}`}
      style={{ ['--dc-team' as string]: m.color }}
      title={m.name}
    >
      <span className="dc-layer dc-metal" aria-hidden />
      <span className="dc-layer dc-sel-rim" aria-hidden />
      <span className="dc-layer dc-gap" aria-hidden />
      <span className="dc-layer dc-face" aria-hidden>
        <span className="dc-pattern" />
        <span className="dc-team-wash" />
        {m.number && !headshot && <span className="dcm-num">{m.number}</span>}
        {headshot && <span className="dcm-photo"><img src={headshot} alt="" loading="lazy" draggable={false} /></span>}
      </span>
      <span className={`dcm-body ${headshot ? 'has-photo' : ''}`} aria-hidden>
        <span className="dcm-rating">
          <span className="dcm-ovr">{m.ovrText}</span>
          {m.boost > 0 ? <span className="dcm-boost">+{m.boost}</span> : <span className="dcm-tag">{tag ?? m.role}</span>}
        </span>
        <span className="dcm-names">
          {m.first && <FitLine className="dcm-first" unit="px" max={11} text={m.first} />}
          <FitLine className="dcm-last" unit="px" max={15} text={m.last.toUpperCase()} />
        </span>
      </span>
    </Tag>
  );
}
