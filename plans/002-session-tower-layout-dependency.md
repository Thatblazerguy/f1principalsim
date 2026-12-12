# 002 — Stop the live timing tower re-measuring every frame

- **Status**: TODO
- **Commit**: beef551
- **Severity**: HIGH
- **Category**: Performance
- **Estimated scope**: 2 files, ~6 lines

## Problem

During practice and qualifying, `usePlayback` calls `setMinute` on every animation frame, so the session screens re-render ~60 times a second:

```tsx
/* components/session/kit.tsx:44-50 — current (context, do not change) */
const loop = (now: number) => {
  raf = requestAnimationFrame(loop);
  …
  if (next !== ref.current.minute) { ref.current.minute = next; setMinute(next); }
```

The timing-tower rows are `motion.tr` with `layout="position"` and no `layoutDependency`. Without `layoutDependency`, Motion measures every row's layout on every render — about 60 full-table measurements a second on the main thread, for the whole session — even though the running order only changes a few times per sim-second:

```tsx
/* components/session/QualifyingCenter.tsx:229 — current (context) */
const tower = useMemo(() => stageStandings(result, minute, fieldSize), [result, Math.floor(minute * 8)]);

/* components/session/QualifyingCenter.tsx:265-272 — current */
<tbody>
  {tower.rows.map((r: any, i: number) => {
    …
    <React.Fragment key={r.name}>
      {cutIdx === i && <tr className="ses-cutline" …>…</tr>}
      <motion.tr layout="position" transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }} className={…} onClick={() => setSel(r.name)}>
```

```tsx
/* components/session/PracticeCenter.tsx:108 — current (context) */
const rows = useMemo(() => practiceStandings(live, clock.done ? Infinity : minute), [live, Math.floor(minute * 4), clock.done]);

/* components/session/PracticeCenter.tsx:151-152 — current */
{rows.map((r: any) => (
  <motion.tr layout="position" transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }} key={r.name} className={…} onClick={() => setSel(r.name)}>
```

## Target

Rows still glide to their new position when the order changes (same `layout="position"`, same 0.35s, same curve `[0.22, 1, 0.36, 1]`), but Motion only measures when the order (or the quali cut line) actually changes, via `layoutDependency`.

## Repo conventions to follow

- The house curve is `[0.22, 1, 0.36, 1]`; keep the existing transition exactly.
- Memoised derived values with `useMemo` are already used in both files (exemplar: `QualifyingCenter.tsx:229`).

## Steps

1. `components/session/QualifyingCenter.tsx`: directly after the `tower` `useMemo` (line 229), add
   ```tsx
   const towerOrder = tower.rows.map((r: any) => r.name).join('|');
   ```
   Then on the `motion.tr` at line 272 add the prop `layoutDependency={`${towerOrder}#${cutIdx}`}` (keep every existing prop). `cutIdx` is already in scope where the row renders; if it is computed after line 229, place `towerOrder` next to it instead and build the same string.
2. `components/session/PracticeCenter.tsx`: directly after the `rows` `useMemo` (line 108), add
   ```tsx
   const rowOrder = rows.map((r: any) => r.name).join('|');
   ```
   and add `layoutDependency={rowOrder}` to the `motion.tr` at line 152.

## Boundaries

- Do NOT change `usePlayback` in `kit.tsx`, the standings functions, the transition values, or any markup.
- Do NOT remove `layout="position"`.
- If the excerpts differ from the code, STOP and report.

## Verification

- **Mechanical**: `npx tsc --noEmit -p tsconfig.json 2>&1 | grep -E "QualifyingCenter|PracticeCenter"` prints nothing new; `npm test` passes.
- **Feel check**: start a race weekend (demo `?screen=weekend`), run FP1 and a qualifying stage at the fastest playback speed:
  - When a driver improves and moves up, their row still glides to the new place (not a jump).
  - The cut-line row in qualifying moves with the order and rows around it still glide.
  - In DevTools Performance, record 5 s of a running session: before the change there are layout/measure tasks every frame from Motion's projection; after, they appear only around reorders. Frame times should drop noticeably.
- **Done when**: both `motion.tr` rows carry a `layoutDependency` built from the row order, and reorders still animate.
