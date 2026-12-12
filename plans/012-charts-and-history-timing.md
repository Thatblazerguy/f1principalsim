# 012 — Shorten chart line draws and cap the history card stagger

- **Status**: TODO
- **Commit**: beef551
- **Severity**: MEDIUM
- **Category**: Easing & duration
- **Estimated scope**: 3 files, ~4 lines

## Problem

Data the user came to read is held back by long draws and an unbounded stagger on frequently visited screens:

```tsx
/* components/dashboard/ChampionshipChart.tsx:115-122 — current (per series k; ~10+ series) */
<motion.path … initial={reduce ? false : { pathLength: 0 }}
  animate={inView || reduce ? { pathLength: 1 } : { pathLength: 0 }}
  transition={{ duration: 1.1, ease: EASE, delay: 0.08 * k }} />
```
With 10 teams the last line finishes ~1.8s after the chart enters view.

```tsx
/* components/dashboard/BudgetChart.tsx:105-108 — current */
<motion.path d={linePath} … initial={reduce ? false : { pathLength: 0 }}
  animate={{ pathLength: inView || reduce ? 1 : 0 }}
  transition={{ duration: 1, ease: EASE, delay: 0.15 }} />
```

```tsx
/* screens/history.tsx:68-73 — current (one card per race; a 24-round season → last card starts ~0.7s late) */
<motion.div key={race.round} layout
  initial={{ opacity: 0, y: 8 }}
  animate={{ opacity: 1, y: 0 }}
  transition={{ delay: idx * 0.03 }}
```
The history card has no duration or ease, so it uses Motion's default spring-ish timing.

## Target

- ChampionshipChart lines: `duration: 0.6`, delay `Math.min(k, 5) * 0.04` (max 0.2s), ease `EASE` — everything drawn within 0.8s.
- BudgetChart line: `duration: 0.6`, `delay: 0.1`, ease `EASE`.
- History cards: `duration: 0.25`, ease `[0.22, 1, 0.36, 1]`, delay `Math.min(idx, 8) * 0.03` (max 0.24s), and remove `layout` from the card (it is a static grid).

## Repo conventions to follow

- Capped stagger exemplar: `screens/calendar.tsx:290` uses `delay: Math.min(i, 6) * 0.03`.
- `EASE` is the house curve `[0.22, 1, 0.36, 1]` in both chart files.

## Steps

1. `components/dashboard/ChampionshipChart.tsx:122`: `transition={{ duration: 0.6, ease: EASE, delay: Math.min(k, 5) * 0.04 }}`.
2. `components/dashboard/BudgetChart.tsx:108`: `transition={{ duration: 0.6, ease: EASE, delay: 0.1 }}`.
3. `screens/history.tsx:68-73`: remove the `layout` prop; set `transition={{ duration: 0.25, ease: [0.22, 1, 0.36, 1], delay: Math.min(idx, 8) * 0.03 }}`.

## Boundaries

- Do NOT change chart geometry, colours, hover/scrub behaviour, or the `inView` logic.
- Do NOT change other cards in history.tsx.

## Verification

- **Mechanical**: `npx tsc --noEmit -p tsconfig.json` no new errors in these files; `npm test` passes.
- **Feel check**:
  - Championship hub: scroll the championship chart into view — all lines are drawn within about 0.8s, still drawing left to right.
  - Finance/budget chart: the balance line draws in about 0.6s.
  - History after a full season: the race cards ripple in and the last card is visible well under 0.5s after the page appears.
- **Done when**: the values above are in place and no history card uses `layout`.
