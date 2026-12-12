# 013 — Bring routine section entrances under 300ms

- **Status**: TODO
- **Commit**: beef551
- **Severity**: MEDIUM
- **Category**: Easing & duration
- **Estimated scope**: 4 files, 1 line each (+1 CSS rule)

## Problem

Ordinary page sections on screens visited tens of times a day enter over 400–500ms — longer than the 300ms `PageTransition` that wraps them and over the 300ms UI budget (modals, drawers, toasts and the cinematic finale/awards screens are exempt and not listed here):

```tsx
/* screens/calendar.tsx:261 — current (next-race hero) */
<motion.section className="cal-next" initial={reduce ? false : { opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, ease: EASE }}>

/* screens/calendar.tsx:288-290 — current (round cards) */
initial={reduce ? false : { opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease: EASE, delay: Math.min(i, 6) * 0.03 }}>

/* components/offseason/OffseasonHub.tsx:405 — current (hero) */
<motion.header className="os-hero" initial={reduce ? false : { opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, ease: EASE }}>

/* components/weekend/OverviewBoard.tsx:24-27 — current (weekend panels) */
initial={reduced ? false : { opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}
transition={{ duration: 0.45, ease: EASE, delay }}
```

```css
/* components/ui/strategy-builder.css:223-224 — current */
.sb-root { animation: sb-rise-kf 500ms cubic-bezier(0.22, 1, 0.36, 1) both; }
.sb-rise { animation: sb-rise-kf 420ms cubic-bezier(0.22, 1, 0.36, 1) both; }
```

## Target

- Every entrance listed: 280ms, house curve `[0.22, 1, 0.36, 1]` / `cubic-bezier(0.22, 1, 0.36, 1)`, translate offset 8px (y: 8 / translateY(8px)).
- Existing delays/staggers unchanged.

## Steps

1. `screens/calendar.tsx:261`: `initial={reduce ? false : { opacity: 0, y: 8 }}` and `transition={{ duration: 0.28, ease: EASE }}`.
2. `screens/calendar.tsx:290`: `initial={reduce ? false : { opacity: 0, y: 8 }}` and `transition={{ duration: 0.28, ease: EASE, delay: Math.min(i, 6) * 0.03 }}`.
3. `components/offseason/OffseasonHub.tsx:405`: `initial={reduce ? false : { opacity: 0, y: 8 }}` and `transition={{ duration: 0.28, ease: EASE }}`.
4. `components/weekend/OverviewBoard.tsx:26-27`: `initial={reduced ? false : { opacity: 0, y: 8 }}` and `transition={{ duration: 0.28, ease: EASE, delay }}`.
5. `components/ui/strategy-builder.css:223-224`: change `500ms` and `420ms` to `280ms`. (The keyframe at :219-221 already uses `translateY(8px)`.)

(If plan 010 has already run, the `reduce ? false :` prefixes will be gone — apply the same values to the plain objects.)

## Boundaries

- Do NOT touch modals, toasts, `components/season/*`, `components/awards/*`, landing screens.
- Do NOT change delays.

## Verification

- **Mechanical**: `npx tsc --noEmit -p tsconfig.json` no new errors; `npm test` passes.
- **Feel check**: visit Calendar, Offseason, Race weekend overview and the strategy builder:
  - Sections settle about as fast as the page itself; nothing is still drifting after the page has appeared.
  - DevTools Animations at 10%: each listed entrance is 280ms.
- **Done when**: all five locations use 280ms.
