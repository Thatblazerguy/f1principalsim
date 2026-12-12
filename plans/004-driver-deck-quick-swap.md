# 004 — Keep the driver hero reveal for the first load only; quick swap on selection

- **Status**: TODO
- **Commit**: beef551
- **Severity**: HIGH
- **Category**: Purpose & frequency / Duration
- **Estimated scope**: 1 file, ~20 lines

## Problem

On the My Drivers screen, the lineup is keyboard-navigable (ArrowUp/Down/Left/Right). Every selection change re-keys the hero, which waits for a 0.16s exit (`mode="wait"`) and then replays a cinematic: a 0.8s spotlight, a 0.7s clip-path portrait reveal and five copy lines rising over 0.5s with a 50ms stagger. Each keypress gates the content behind ~1s of decorative motion.

```tsx
/* components/drivers/DriverDeck.tsx:36-38 — current (context: arrow keys change selection) */
if (e.key === 'ArrowDown' || e.key === 'ArrowRight') j = (i + 1) % n;
else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') j = (i - 1 + n) % n;
if (j >= 0) { e.preventDefault(); onSelect(j); refs.current[j]?.focus(); }
```

```tsx
/* components/drivers/DriverDeck.tsx:173-186 — current */
const rise = (i: number) => (reduced ? {} : { initial: { opacity: 0, y: 14 }, animate: { opacity: 1, y: 0 }, transition: { duration: 0.5, ease: EASE, delay: 0.08 + i * 0.05 } });

return (
  <section className="dm-hero" aria-label={`${driver.name} profile`}>
    <AnimatePresence mode="wait" initial={false}>
      <motion.div key={driver.name} className="dm-hero-inner"
        initial={reduced ? false : { opacity: 0 }} animate={{ opacity: 1 }} exit={reduced ? undefined : { opacity: 0, transition: { duration: 0.16 } }}>
        <div className="dm-stagebox" aria-hidden="true">
          <motion.div className="dm-spot" initial={reduced ? false : { opacity: 0, scale: 0.8 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.8, ease: EASE }} />
          …
          <motion.div className="dm-portrait"
            initial={reduced ? false : { clipPath: 'inset(100% 0 0 0)', y: 24 }} animate={{ clipPath: 'inset(0% 0 0 0)', y: 0 }}
            transition={{ duration: 0.7, ease: EASE, delay: 0.05 }}>
```

The lineup's active-row pill (`DriverDeck.tsx:50`, `layoutId="dm-lineup-active"`, 0.35s) is fine to keep: it's one element and explains where the selection moved.

## Target

- First time the hero mounts on the screen: the existing cinematic, unchanged.
- Any later driver change: the whole hero crossfades in 150ms with the house curve `[0.22, 1, 0.36, 1]`; spot, portrait and copy lines appear with no extra motion (no scale, no clip reveal, no rise, no stagger).
- Switching is interruptible: no `mode="wait"` queue — the new driver shows immediately.
- Reduced motion unchanged (already no motion).

## Repo conventions to follow

- `EASE` is already defined in this file as the house curve `[0.22, 1, 0.36, 1]`.
- `reduced` is already in scope.

## Steps

1. Inside the hero component (the one containing line 173), add a ref that records whether the intro has played:
   ```tsx
   const introPlayed = useRef(false);
   useEffect(() => { introPlayed.current = true; }, []);
   const quiet = reduced || introPlayed.current;
   ```
   (`useRef`/`useEffect` are already imported from React in this file; add them to the import if not.)
2. Change `rise` to use `quiet`:
   ```tsx
   const rise = (i: number) => (quiet ? {} : { initial: { opacity: 0, y: 14 }, animate: { opacity: 1, y: 0 }, transition: { duration: 0.5, ease: EASE, delay: 0.08 + i * 0.05 } });
   ```
3. Change `.dm-spot`'s `initial={reduced ? false : …}` to `initial={quiet ? false : { opacity: 0, scale: 0.8 }}`, and `.dm-portrait`'s `initial={reduced ? false : …}` to `initial={quiet ? false : { clipPath: 'inset(100% 0 0 0)', y: 24 }}`.
4. Replace `<AnimatePresence mode="wait" initial={false}>` with `<AnimatePresence initial={false}>` and change the keyed `motion.div.dm-hero-inner` to:
   ```tsx
   <motion.div key={driver.name} className="dm-hero-inner"
     initial={reduced ? false : { opacity: 0 }} animate={{ opacity: 1 }} exit={undefined}
     transition={{ duration: 0.15, ease: EASE }}>
   ```
   Removing the exit means the old hero unmounts at once and the new one fades in over 150ms.
5. If `.dm-hero-inner` is not absolutely positioned, two heroes never coexist now (no exit), so no CSS change is needed. Verify visually; if the layout jumps, STOP and report rather than adding CSS.

## Boundaries

- Do NOT change the lineup list, `layoutId="dm-lineup-active"`, the ratings/facts content, or CSS.
- Do NOT change the first-load cinematic values.
- If the code differs from the excerpts, STOP and report.

## Verification

- **Mechanical**: `npx tsc --noEmit -p tsconfig.json 2>&1 | grep DriverDeck` empty; `npm test` passes.
- **Feel check**: open My Drivers (demo `?screen=drivers` or via sidebar):
  - On arrival, the spotlight/portrait/copy cinematic plays once as before.
  - Click the lineup, then hold ArrowDown: each driver's hero is readable within ~150ms; no rising text, no portrait wipe.
  - Rapid arrowing never queues — the hero always shows the currently focused driver.
  - With reduced motion emulated: no motion at all, as before.
- **Done when**: only the first mount runs the cinematic, and swaps are 150ms crossfades.
