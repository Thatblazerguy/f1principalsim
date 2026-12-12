# 009 — Stop layout-animating large card grids while filtering

- **Status**: TODO
- **Commit**: beef551
- **Severity**: MEDIUM
- **Category**: Performance / Purpose & frequency
- **Estimated scope**: 4 files, ~2–4 lines each

## Problem

Four large grids use Motion `layout` (main-thread FLIP: measure every item, then animate) plus enter/exit animations on every item. They are filtered by live inputs — range sliders that fire on every drag tick, and search fields that fire on every keystroke — so dozens of heavy cards are measured and animated continuously while the user is typing or dragging. Filtering is functional data; it should feel instant.

```tsx
/* components/market/DriverMarket.tsx:56 — current (Card, rendered inside <AnimatePresence initial={false}> at :220-222) */
<motion.article layout={!reduced} className={`mk-tcard ${overBudget ? 'is-over' : ''}`} initial={reduced ? false : { opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.25 }}>
/* filters at :205 fire per drag tick: <input type="range" … onChange={(e) => setF({ ...f, [k]: Number(e.target.value) })} /> */
```

```tsx
/* components/numbers/DriverNumbersBoard.tsx:188-189 — current (search input at :175 filters `visible` per keystroke) */
<motion.li key={b.number} layout={!reduced} initial={reduced ? false : { opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }}
  transition={{ duration: 0.22, ease: EASE, delay: reduced ? 0 : Math.min(i, 40) * 0.006 }}>
```

```tsx
/* components/commercial/Marketplace.tsx:260-265 — current */
<motion.div className="cm-cards" layout={!reduced}>
  <AnimatePresence initial={false}>
    {list.slice(0, 60).map((m: any) => {
      …
      <motion.article key={sp.id} layout={!reduced} className={…}
        initial={reduced ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, scale: 0.98 }} transition={{ duration: 0.25, ease: EASE }}>
```

```tsx
/* components/academy/AcademyHQ.tsx:369-371 — current (not gated on reduced motion at all) */
<AnimatePresence initial={false}>
  {list.map((r: any) => (
    <motion.div key={r.d.name} layout initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.25, ease: EASE }}
```

## Target

- No `layout` prop on any of these grid items or the `cm-cards` container: the grid re-flows instantly when the filter changes.
- No exit animation on grid items: removed items disappear immediately (so the remaining items don't wait for them before snapping).
- Items that newly appear fade in with opacity 0 → 1 over 150ms, house curve `[0.22, 1, 0.36, 1]`, no translate/scale.
- DriverNumbersBoard keeps its first-load stagger (`Math.min(i, 40) * 0.006`) but with the 150ms opacity-only fade.

## Repo conventions to follow

- Each of these files defines `EASE` or uses `[0.22, 1, 0.36, 1]`; DriverMarket's Card has no ease — use `[0.22, 1, 0.36, 1]` inline.
- Keep each file's `reduced ? false : …` shape (plan 010 changes it app-wide later).

## Steps

1. `components/market/DriverMarket.tsx:56`: change the Card's `motion.article` to
   `<motion.article className={…unchanged…} initial={reduced ? false : { opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.15, ease: [0.22, 1, 0.36, 1] }}>` (remove `layout` and `exit`). Leave the `<AnimatePresence initial={false}>` at :220 in place (harmless without exits) or remove it if it now wraps nothing with an exit — either is fine; prefer removing for clarity.
2. `components/numbers/DriverNumbersBoard.tsx:188-189`: change to
   `<motion.li key={b.number} initial={reduced ? false : { opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.15, ease: EASE, delay: reduced ? 0 : Math.min(i, 40) * 0.006 }}>`.
3. `components/commercial/Marketplace.tsx:260-265`: change `<motion.div className="cm-cards" layout={!reduced}>` to `<div className="cm-cards">` (and its closing tag to `</div>`); remove the `<AnimatePresence initial={false}>` wrapper directly inside it; change each `motion.article` to `initial={reduced ? false : { opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.15, ease: EASE }}` with no `layout` and no `exit`.
4. `components/academy/AcademyHQ.tsx:369-371`: remove the `<AnimatePresence initial={false}>` wrapper around `list.map`; change the `motion.div` to `initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.15, ease: EASE }}` (no `layout`, no `exit`). Keep all other props (`className`, `role`, `tabIndex`, `onClick`, `onKeyDown`, `aria-label`).
5. Remove `AnimatePresence` from a file's import only if it is no longer used anywhere in that file.

## Boundaries

- Do NOT change the filter panels (`mk-filters` height animation stays), the tab underline `layoutId`s, card contents, or CSS.
- Do NOT touch the market news list (DriverMarket.tsx:296-302).
- If any excerpt differs, skip that file, do the rest, and report.

## Verification

- **Mechanical**: `npx tsc --noEmit -p tsconfig.json` no new errors in the 4 files; `npm test` passes.
- **Feel check**:
  - Driver market: open filters, drag "Min overall" slowly — the grid updates instantly on each tick with no sliding or ghosting; frame rate stays smooth.
  - Race numbers: type in search — tiles filter instantly; first page load still ripples in.
  - Commercial marketplace and Academy prospects: change filters/shortlist — no card slides; new cards just fade in.
  - DevTools Performance while dragging a slider: no long "layout projection" tasks from Motion.
- **Done when**: none of the four grids uses `layout` or item `exit`.
