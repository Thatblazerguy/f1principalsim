# 001 — Make the ⌘K command palette open, close and move instantly

- **Status**: TODO
- **Commit**: beef551
- **Severity**: HIGH
- **Category**: Purpose & frequency
- **Estimated scope**: 1 file, ~15 lines

## Problem

The command palette is opened with ⌘K and driven by arrow keys, often 100+ times a day. Keyboard-driven, high-frequency UI must not animate (Raycast's palette has no open/close motion). Today it animates in three places:

```tsx
/* components/CommandPalette.tsx:171-181 — current */
return createPortal(
  <AnimatePresence>
    {open && (
      <div className="f1p-cmdk-root" key="cmdk">
        <motion.div className="f1p-cmdk-overlay" onClick={close}
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
          transition={{ duration: reduce ? 0 : 0.2, ease: [0.22, 1, 0.36, 1] }} />
        <motion.div ref={panelRef} className="f1p-cmdk" role="dialog" aria-modal="true" aria-label="Command palette"
          initial={reduce ? { opacity: 0 } : { opacity: 0, y: 12, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={reduce ? { opacity: 0 } : { opacity: 0, y: 6, scale: 0.99, transition: { duration: 0.15 } }}
          transition={{ duration: reduce ? 0 : 0.28, ease: [0.22, 1, 0.36, 1] }}>
```

```tsx
/* components/CommandPalette.tsx:205-208 — current: the highlight slides between rows on every ArrowUp/ArrowDown */
{isActive && (
  <motion.span layoutId="f1p-cmdk-highlight" className="f1p-cmdk-highlight"
    transition={{ duration: reduce ? 0 : 0.18, ease: [0.22, 1, 0.36, 1] }} />
)}
```

## Target

- Overlay and panel appear and disappear on the same frame as the keypress: no fade, no translate, no scale, no exit animation.
- The active-row highlight jumps to the new row with no slide.
- Everything else (markup, classes, focus handling, keyboard handling, ARIA) is unchanged.

## Repo conventions to follow

- Plain CSS classes in `components/command-palette.css` already style `.f1p-cmdk-overlay`, `.f1p-cmdk` and `.f1p-cmdk-highlight` (the highlight is `position: absolute; inset: 0` at line 26), so they need no motion props to render correctly.

## Steps

1. In `components/CommandPalette.tsx`, replace the `<AnimatePresence>` … `</AnimatePresence>` wrapper around `{open && (...)}` with a fragment or nothing, so it reads `return createPortal(open ? (<div className="f1p-cmdk-root" key="cmdk"> … </div>) : null, …)` (keep whatever the second `createPortal` argument already is).
2. Change the overlay `<motion.div className="f1p-cmdk-overlay" onClick={close} initial=… animate=… exit=… transition=… />` to `<div className="f1p-cmdk-overlay" onClick={close} />`.
3. Change the panel `<motion.div ref={panelRef} className="f1p-cmdk" role="dialog" … transition=…>` to `<div ref={panelRef} className="f1p-cmdk" role="dialog" aria-modal="true" aria-label="Command palette">`, and its closing `</motion.div>` to `</div>`.
4. Change the highlight to `{isActive && <span className="f1p-cmdk-highlight" />}`.
5. If `motion`, `AnimatePresence` or `reduce` (from `useReducedMotion`) are now unused in the file, remove those imports/variables. Leave any other use alone.

## Boundaries

- Do NOT touch `components/command-palette.css`, the search/filter logic, keyboard handlers or focus trapping.
- Do NOT change any other component.
- Do NOT add dependencies.
- If the code at the cited lines differs from the excerpts above, STOP and report.

## Verification

- **Mechanical**: `npx tsc --noEmit -p tsconfig.json 2>&1 | grep CommandPalette` prints nothing; `npx eslint components/CommandPalette.tsx` reports no errors; `npm test` passes.
- **Feel check**: run the app (`?screen=dashboard` demo deep link works), press ⌘K repeatedly:
  - The palette is fully visible on the first frame after the keypress, and gone on the first frame after Esc/⌘K.
  - Hold ArrowDown: the highlight jumps row to row, never slides; focus/`aria-activedescendant` still follows.
  - Hovering rows with the mouse moves the highlight instantly.
  - In DevTools Animations panel at 10% speed, no animation is recorded when opening or closing.
- **Done when**: no `motion.` element or `AnimatePresence` remains in the palette's render output and the checks above pass.
