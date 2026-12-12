# 005 — Let screen changes show the new screen immediately

- **Status**: TODO
- **Commit**: beef551
- **Severity**: MEDIUM
- **Category**: Interruptibility / Purpose & frequency
- **Estimated scope**: 2 files, ~8 lines

## Problem

Every hub screen change (sidebar, ⌘K palette, buttons) goes through `AnimatePresence mode="wait"`: the old screen fades out for 0.12s, and only then does the new one mount and run a 0.3s fade-and-rise. Navigation takes ~0.42s to settle and rapid navigation queues behind the animation instead of retargeting.

```tsx
/* components/HubLayout.tsx:565-570 — current */
<AnimatePresence mode="wait">
  <PageTransition id={activeScreen}>
    {/* remount on theme change so every inline style repaints with the new palette */}
    <React.Fragment key={themeMode}>{children}</React.Fragment>
  </PageTransition>
</AnimatePresence>
```

```tsx
/* components/ui/motion.tsx:34-46 — current */
export const PageTransition = ({ children, id }: { children: React.ReactNode, id: string }) => {
  return (
    <motion.div
      key={id}
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, transition: { duration: 0.12 } }}
      transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
      style={{ height: '100%', display: 'flex', flexDirection: 'column' }}
    >
```

## Target

- No exit phase: the old screen unmounts immediately and the new screen mounts on the same frame.
- The new screen enters with opacity 0 → 1 and y 4px → 0 over 200ms, house curve `[0.22, 1, 0.36, 1]`.
- Nothing else in the layout changes.

## Repo conventions to follow

- `components/ui/motion.tsx` is the shared presets file; `easeTransition` there is already `{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }` — use it.

## Steps

1. In `components/ui/motion.tsx`, change `PageTransition` to:
   ```tsx
   export const PageTransition = ({ children, id }: { children: React.ReactNode, id: string }) => {
     return (
       <motion.div
         key={id}
         initial={{ opacity: 0, y: 4 }}
         animate={{ opacity: 1, y: 0 }}
         transition={easeTransition}
         style={{ height: '100%', display: 'flex', flexDirection: 'column' }}
       >
         {children}
       </motion.div>
     );
   };
   ```
   (No `exit` prop.)
2. In `components/HubLayout.tsx` lines 565-570, remove the `<AnimatePresence mode="wait">` wrapper so it reads:
   ```tsx
   <PageTransition id={activeScreen}>
     {/* remount on theme change so every inline style repaints with the new palette */}
     <React.Fragment key={themeMode}>{children}</React.Fragment>
   </PageTransition>
   ```
   Because `PageTransition` keys its `motion.div` on `id`, a screen change still remounts and replays the entrance. Also update the comment on the `<main>` style (line 562, "…we just use mode=\"wait\"") to drop the mode="wait" mention.
3. If `AnimatePresence` is now unused in `HubLayout.tsx`, remove it from the import (it is likely still used elsewhere in the file — check before removing).

## Boundaries

- Do NOT change `SlideUp` or other exports in `motion.tsx`.
- Do NOT change the sidebar `layoutId="nav-indicator"`.
- If the excerpts differ, STOP and report.

## Verification

- **Mechanical**: `npx tsc --noEmit -p tsconfig.json 2>&1 | grep -E "HubLayout|ui/motion"` no new errors; `npm test` passes.
- **Feel check**: in the demo, click through five sidebar items quickly:
  - Each click shows the new screen right away (no blank/fading gap first).
  - Rapid clicks land on the last clicked screen without visible queueing.
  - DevTools Animations at 10%: one 200ms opacity/translate entrance per change, no exit animation.
- **Done when**: no `AnimatePresence mode="wait"` wraps the main slot and navigation has no exit phase.
