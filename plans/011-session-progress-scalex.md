# 011 — Drive the session progress bar with scaleX, not width

- **Status**: TODO
- **Commit**: beef551
- **Severity**: MEDIUM
- **Category**: Performance
- **Estimated scope**: 3 files, ~4 lines

## Problem

The practice/qualifying clock's progress bar sets an inline `width` on every animation frame (the session clock ticks per frame), and CSS transitions that `width` over 0.25s. That is a layout-triggering property rewritten 60 times a second, and the transition restarts every frame so the bar visibly trails the clock.

```css
/* components/session/session.css:118 — current */
.ses-progress > i { position: absolute; left: 0; top: 0; bottom: 0; background: var(--ses-red); border-radius: 2px; transition: width 0.25s linear; }
```

```tsx
/* components/session/QualifyingCenter.tsx:200 — current */
<span className="ses-progress"><i style={{ width: `${(minute / stage.minutes) * 100}%` }} /></span>

/* components/session/PracticeCenter.tsx:140 — current */
<span className="ses-progress"><i style={{ width: `${(minute / live.minutes) * 100}%` }} /></span>
```

## Target

- The fill is always full width and scaled horizontally from the left: `transform: scaleX(fraction)`, `transform-origin: left`.
- No CSS transition (the value is already updated every frame; a transition only adds lag).
- Fraction clamped to 0–1.

## Steps

1. `components/session/session.css:118`: replace the rule with
   ```css
   .ses-progress > i { position: absolute; left: 0; top: 0; bottom: 0; width: 100%; background: var(--ses-red); border-radius: 2px; transform-origin: left center; will-change: transform; }
   ```
2. `components/session/QualifyingCenter.tsx:200`: change the style to
   `style={{ transform: `scaleX(${Math.min(1, Math.max(0, minute / stage.minutes))})` }}`.
3. `components/session/PracticeCenter.tsx:140`: change the style to
   `style={{ transform: `scaleX(${Math.min(1, Math.max(0, minute / live.minutes))})` }}`.

## Boundaries

- Do NOT change other `.ses-progress` styles or other progress bars in the app.
- If the lines differ, STOP and report.

## Verification

- **Mechanical**: `npx tsc --noEmit -p tsconfig.json 2>&1 | grep -E "QualifyingCenter|PracticeCenter"` no new errors; `npm test` passes.
- **Feel check**: run FP1 and a quali stage at several playback speeds:
  - The red fill tracks the clock exactly (no lag), from empty to full.
  - Seeking/skipping jumps the fill immediately.
  - The rounded ends look acceptable at small fractions (they compress slightly under scaleX; if this is visibly ugly, report rather than adding markup).
  - DevTools Performance: no per-frame Layout events attributable to `.ses-progress`.
- **Done when**: neither file sets `width` on `.ses-progress > i` and the CSS has no width transition.
