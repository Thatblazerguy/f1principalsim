# 007 — Make tab and selection panels switch without an exit phase

- **Status**: TODO
- **Commit**: beef551
- **Severity**: MEDIUM
- **Category**: Interruptibility / Purpose & frequency
- **Estimated scope**: 8 files, ~3 lines each

## Problem

Tabs and selection panels are switched tens of times a day. Each of these wraps a keyed panel in `AnimatePresence mode="wait"`, so a switch runs the exit fade first and only then the entrance — 0.3–0.5s per switch — and rapid clicks queue instead of retargeting:

| File:line | Current |
| --- | --- |
| `components/offseason/OffseasonHub.tsx:438-439` | `<AnimatePresence mode="wait">` + `<motion.div key={tab} role="tabpanel" initial={reduce ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={reduce ? undefined : { opacity: 0, y: -4 }} transition={{ duration: 0.25, ease: EASE }}>` |
| `components/myteam/MyTeamHQ.tsx:526-527` | `<AnimatePresence mode="wait" initial={false}>` + `<motion.div key={tab} initial={reduced ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={reduced ? undefined : { opacity: 0 }} transition={{ duration: 0.22, ease: EASE }}>` |
| `components/academy/AcademyHQ.tsx:117-118` | `<AnimatePresence mode="wait">` + `<motion.div key={tab} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.2, ease: EASE }}>` |
| `screens/history.tsx:410-411` | `<AnimatePresence mode="wait">` + `<motion.div key={activeTab} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }}>` |
| `screens/leaderboard.tsx:158-162` | `<AnimatePresence mode="wait" initial={false}>` + `<motion.div key={`${view}-${season}`} … initial={reduce ? false : { opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, transition: { duration: 0.1 } }} transition={{ duration: 0.25, ease: [0.22, 1, 0.36, 1] }}>` |
| `screens/myDrivers.tsx:650-656` | `<AnimatePresence mode="wait">` + `<motion.div key={currentDriver.name} initial={reduced ? false : { opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={reduced ? undefined : { opacity: 0, y: -10 }} transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}>` |
| `screens/weekend.tsx:548-555` | `<AnimatePresence mode="wait" initial={false}>` + `<motion.div key={activeView} className="wk-viewwrap" initial={reduced ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={reduced ? undefined : { opacity: 0, y: -4, transition: { duration: 0.12 } }} transition={{ duration: 0.32, ease: [0.22, 1, 0.36, 1] }}>` |
| `components/engineering/GarageView.tsx:90-97` | `<AnimatePresence mode="wait" initial={false}>` + `<motion.aside key={selected \|\| 'overview'} className="gx-panel" initial={reduced ? false : { opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={reduced ? undefined : { opacity: 0, y: -6, transition: { duration: 0.15 } }} transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }} aria-live="polite">` |

## Target (same for all eight)

- No exit animation: the old panel unmounts immediately.
- The new panel enters with opacity 0 → 1 and y 4px → 0 over 180ms, house curve `[0.22, 1, 0.36, 1]`.
- Keep each file's existing reduced-motion branch shape (`reduce ? false : …` / `reduced ? false : …`) where it exists; plan 010 changes those app-wide later.
- Keep `key`, `role`, `id`, `className`, `style`, `aria-*` props exactly as they are.

## Repo conventions to follow

- Files that define `const EASE = [0.22, 1, 0.36, 1]` should use `EASE`; others use the inline array `[0.22, 1, 0.36, 1]`.

## Steps

For each row in the table:

1. Delete the `<AnimatePresence …>` opening tag and its matching `</AnimatePresence>` closing tag around the keyed panel (only that one wrapper — other `AnimatePresence`s in the file stay).
2. On the keyed `motion.*` element:
   - set `initial` to `{ opacity: 0, y: 4 }` — or, if the file had `reduce ? false : {…}` / `reduced ? false : {…}`, to `reduce ? false : { opacity: 0, y: 4 }` with the same variable name;
   - keep `animate={{ opacity: 1, y: 0 }}`;
   - delete the `exit` prop entirely;
   - set `transition={{ duration: 0.18, ease: EASE }}` (or `ease: [0.22, 1, 0.36, 1]` when the file has no `EASE`).
3. If `AnimatePresence` becomes unused in a file, remove it from that file's `framer-motion` import.

## Boundaries

- Do NOT change tab buttons, `layoutId` tab underlines, or panel contents.
- Do NOT touch any other `AnimatePresence` (modals, toasts, lists).
- If a row's code differs from the table, skip that row, finish the rest, and report which rows were skipped.

## Verification

- **Mechanical**: `npx tsc --noEmit -p tsconfig.json` shows no new errors in the eight files; `npx eslint <the eight files>` no new errors; `npm test` passes.
- **Feel check**: in the demo, on Offseason, My Team, Academy, History, Standings, My Drivers, Race weekend and Engineering → Garage:
  - Clicking a different tab shows its content immediately with a short fade-up; no blank gap first.
  - Clicking three tabs quickly lands on the last one without visibly playing the in-between ones.
  - DevTools Animations at 10%: one 180ms entrance per switch, no exit.
- **Done when**: none of the eight locations uses `mode="wait"` or an `exit` on the keyed panel.
