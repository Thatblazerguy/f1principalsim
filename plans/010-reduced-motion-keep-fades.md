# 010 — App-wide reduced motion: drop movement, keep fades

- **Status**: TODO
- **Commit**: beef551
- **Severity**: MEDIUM
- **Category**: Accessibility
- **Estimated scope**: 3 root files + a mechanical sweep across ~40 files

## Problem

Two opposite failures:

1. **Movement ignores reduced motion on the most-used surfaces.** There is no `<MotionConfig reducedMotion="user">` anywhere, and the shared presets never check the setting:
   ```tsx
   /* components/ui/motion.tsx:38 and :56 — current */
   initial={{ opacity: 0, y: 6 }}   // PageTransition, every screen change
   initial={{ opacity: 0, y: 8 }}   // SlideUp, used ~26 times
   ```
   ```tsx
   /* components/HubLayout.tsx:481-484 — current (sidebar, 100+ times a day) */
   <motion.div layoutId="nav-indicator" transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }} …
   ```
2. **Where reduced motion IS handled, it removes the fade too.** The pattern `initial={reduce ? false : { opacity: 0, y: … }}` appears ~58 times (e.g. `screens/calendar.tsx:117-118` modal scrim and panel, `components/numbers/DriverNumbersBoard.tsx:243` toast), plus `duration: reduce ? 0 : …` ~23 times. Under reduced motion, modals, tabs and toasts pop in with no opacity transition. The rule: reduced motion means fewer and gentler animations — keep opacity/colour, drop position/scale.

## Target

- Every React root wraps its tree in `<MotionConfig reducedMotion="user">`. With this, Motion automatically skips transform and layout animations (x, y, scale, rotate, `layout`, `layoutId`) for users with the OS setting on, while still animating opacity and colour.
- The `reduce ? false : {…}` / `reduced ? false : {…}` branches on framer `initial` props become the plain object, so the fade survives under reduced motion; `duration: reduce ? 0 : N` becomes `duration: N`.
- Branches that are NOT framer motion props (e.g. `reduced` passed into 3D scenes, `useTween` options, conditional rendering, CSS class toggles) stay as they are.

## Repo conventions to follow

- React roots: `components/HubLayout.tsx:702-709` (`mountLayout` → `layoutRoot.render(<HubLayout …>)`), `utils/reactRoot.tsx:5-11` (`renderToAppRoot` → `globalRoot.render(element)`), `components/DesktopUpdater.tsx:270` (`createRoot(host).render(<DesktopUpdater />)`). `screens/hubNav.tsx:44` also creates a root but the file is not imported anywhere — skip it.
- Portals (`createPortal`) inherit context from their React parent, so the season finale, awards night, modals and command palette are covered by the root wrappers.

## Steps

1. `components/HubLayout.tsx`: import `MotionConfig` from `'framer-motion'` (add to the existing import). In `mountLayout`, change the render to:
   ```tsx
   layoutRoot.render(
     <MotionConfig reducedMotion="user">
       <HubLayout activeScreen={activeScreen} appRoot={appRoot} onSimulate={onSimulate}>
         {content}
       </HubLayout>
     </MotionConfig>
   );
   ```
2. `utils/reactRoot.tsx`: `import { MotionConfig } from 'framer-motion';` and change `globalRoot.render(element);` to `globalRoot.render(<MotionConfig reducedMotion="user">{element}</MotionConfig>);` (file is .tsx; add `import React from 'react'` only if JSX fails to compile without it).
3. `components/DesktopUpdater.tsx:270`: change to `createRoot(host).render(<MotionConfig reducedMotion="user"><DesktopUpdater /></MotionConfig>);` and import `MotionConfig`.
4. Mechanical sweep. Find candidates with:
   ```bash
   grep -rnE "initial=\{(reduce|reduced) \? false : " screens components
   grep -rnE "duration: (reduce|reduced) \? 0 : " screens components
   ```
   For each hit that is a **framer-motion prop on a `motion.*` element**:
   - `initial={reduce ? false : X}` → `initial={X}`
   - `duration: reduce ? 0 : N` → `duration: N`
   - `exit={reduce ? undefined : X}` / `exit={reduced ? { opacity: 0 } : X}` → `exit={X}`
   Leave a hit alone if the `initial`/`duration` is not on a framer `motion.*` element or `transition` object (e.g. a custom hook option or a 3D component prop). After the sweep, if the `reduce`/`reduced` variable (from `useReducedMotion()`) is unused in a file, remove the variable and the `useReducedMotion` import.
5. Do NOT touch `components/season/*`, `components/awards/AwardsNight.tsx`, `components/awards/AwardsStage3D.tsx` or `screens/landing*` in the sweep — those cinematic screens pass `reduce` into 3D scenes and timers deliberately; MotionConfig still covers their framer elements.

## Boundaries

- Do NOT change CSS `@media (prefers-reduced-motion)` blocks in this plan.
- Do NOT change animation values (durations, curves, offsets) other than removing the reduced-motion ternaries.
- If a file's branch is more complex than the patterns above (e.g. different values for reduced, not just `false`/`0`/`undefined`), leave it and list it in your report.

## Verification

- **Mechanical**: `npx tsc --noEmit -p tsconfig.json` no new errors; `npx eslint screens components` no new errors; `npm test` passes. `grep -rnE "initial=\{(reduce|reduced) \? false" screens components` returns only the deliberately skipped files.
- **Feel check** with DevTools → Rendering → "Emulate prefers-reduced-motion: reduce":
  - Navigating between screens: content fades in, does not slide.
  - Sidebar: the active highlight jumps (no slide).
  - Open the calendar "Skip to race" dialog, a driver modal, a toast: each fades in, none slides or scales.
  - Turn emulation off: all motion is as before.
- **Done when**: all three roots use `MotionConfig reducedMotion="user"` and the sweep is complete.
