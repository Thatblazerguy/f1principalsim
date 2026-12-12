# 008 — Pause the garage and livery 3D scenes when they are off screen

- **Status**: TODO
- **Commit**: beef551
- **Severity**: MEDIUM
- **Category**: Performance
- **Estimated scope**: 1 new file, 2 edited files, ~40 lines

## Problem

Two 3D scenes on everyday hub screens render at 60fps for as long as the screen is open, even when scrolled out of view or when the app window is hidden. The garage floor uses `MeshReflectorMaterial`, which renders the scene twice per frame. No `frameloop` control exists anywhere in the repo.

```tsx
/* components/engineering/Garage3D.tsx:98-105 — current (mounted by components/engineering/GarageView.tsx:72) */
<Canvas
  events={zoomSafeEvents}
  resize={{ offsetSize: true }}
  shadows={!mobile}
  dpr={mobile ? 1.25 : [1, 1.75]}
  camera={{ position: OVERVIEW_CAM.cam, fov: 32, near: 0.1, far: 120 }}
  gl={{ antialias: true, toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 1.05 }}
  onPointerMissed={() => onSelect(null)}
```

```tsx
/* components/commercial/LiveryStudio.tsx:148-152 — current (mounted in components/myteam/MyTeamHQ.tsx:55 and components/commercial/CommercialHQ.tsx:191) */
<Canvas
  events={zoomSafeEvents}
  resize={{ offsetSize: true }}
  dpr={mobile ? 1.25 : [1, 1.75]}
  camera={{ position: VIEWS.three.pos, fov: 32, near: 0.1, far: 100 }}
```

Both scenes use `useFrame` for camera easing and small loops, so `frameloop="demand"` would break them; the fix is to stop the loop only while the canvas is not visible.

## Target

- While the canvas is at least partly in the viewport AND the document is visible: `frameloop="always"` (today's behaviour).
- Otherwise: `frameloop="never"` (no rendering, no `useFrame` callbacks).
- When it becomes visible again, rendering resumes on the next frame with no visual jump beyond the paused state.

## Repo conventions to follow

- Small shared hooks for canvases live next to `components/useCanvasResizeNudge.ts` (already used by both files). Put the new hook beside it.

## Steps

1. Create `components/useCanvasVisible.ts`:
   ```ts
   import { useEffect, useState } from 'react';

   /**
    * Pause a react-three-fiber canvas while it is off screen or the document is hidden.
    * Usage: const vis = useCanvasVisible(); <Canvas frameloop={vis.frameloop} onCreated={vis.onCreated} …>
    */
   export function useCanvasVisible() {
     const [el, setEl] = useState<HTMLElement | null>(null);
     const [inView, setInView] = useState(true);
     const [docVisible, setDocVisible] = useState(typeof document === 'undefined' || document.visibilityState === 'visible');

     useEffect(() => {
       if (!el || typeof IntersectionObserver === 'undefined') return;
       const io = new IntersectionObserver(([entry]) => setInView(entry.isIntersecting), { threshold: 0 });
       io.observe(el);
       return () => io.disconnect();
     }, [el]);

     useEffect(() => {
       const onVis = () => setDocVisible(document.visibilityState === 'visible');
       document.addEventListener('visibilitychange', onVis);
       return () => document.removeEventListener('visibilitychange', onVis);
     }, []);

     return {
       frameloop: (inView && docVisible ? 'always' : 'never') as 'always' | 'never',
       onCreated: ({ gl }: { gl: { domElement: HTMLElement } }) => setEl(gl.domElement),
     };
   }
   ```
2. `components/engineering/Garage3D.tsx`: import `useCanvasVisible` from `'../useCanvasVisible'`; in the component that renders `<Canvas>` (same scope as `useCanvasResizeNudge()`), add `const vis = useCanvasVisible();` and add two props to `<Canvas>`: `frameloop={vis.frameloop}` and `onCreated={vis.onCreated}`.
3. `components/commercial/LiveryStudio.tsx`: same as step 2 (import path `'../useCanvasVisible'`).
4. If either `<Canvas>` already has an `onCreated`, STOP and report instead of overwriting it.

## Boundaries

- Do NOT change lighting, materials, DPR, cameras or `useFrame` logic.
- Do NOT apply this to the full-screen cinematic canvases (`components/season/Finale3D.tsx`, `components/awards/AwardsStage3D.tsx`, landing) — they are always fully on screen.
- Do NOT add dependencies.

## Verification

- **Mechanical**: `npx tsc --noEmit -p tsconfig.json 2>&1 | grep -E "Garage3D|LiveryStudio|useCanvasVisible"` empty; `npx eslint components/useCanvasVisible.ts components/engineering/Garage3D.tsx components/commercial/LiveryStudio.tsx` no errors; `npm test` passes.
- **Feel check**:
  - Engineering → Garage: the car and camera behave exactly as before while visible; selecting parts still eases the camera.
  - Scroll so the garage is fully out of view, wait, scroll back: the scene is where you left it and resumes smoothly.
  - DevTools Performance: with the canvas scrolled out of view (or the tab in the background) there are no per-frame WebGL tasks; with it visible, frames render as before.
  - My Team and Commercial livery studio: same checks.
- **Done when**: both canvases stop rendering when not visible and behave identically when visible.
