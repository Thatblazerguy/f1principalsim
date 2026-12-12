# 006 — Remove the 5% hover grow from every button; gate hover for touch

- **Status**: TODO
- **Commit**: beef551
- **Severity**: MEDIUM
- **Category**: Purpose & frequency / Accessibility
- **Estimated scope**: 1 file, ~6 lines

## Problem

The shared button system (`btnClass()` in `components/HubLayout.tsx` → `.hub-btn-*` in `style.css`) scales every primary, secondary and danger button to 105% on hover over 300ms. Buttons are hit tens of times a day, including the stylesheet's own "small, dense buttons" in lists, so this is decorative motion on a high-frequency surface. The rule is not gated to real hover devices, so on touch the button stays grown after a tap.

```css
/* style.css:179 — current */
.hub-btn { position: relative; isolation: isolate; transition: background-color 300ms cubic-bezier(0.22, 1, 0.36, 1), color 150ms, opacity 150ms, transform 300ms cubic-bezier(0.22, 1, 0.36, 1); -webkit-tap-highlight-color: transparent; user-select: none; }

/* style.css:198-199 — current */
.hub-btn-primary:hover:not(:disabled), .hub-btn-secondary:hover:not(:disabled), .hub-btn-danger:hover:not(:disabled) { transform: scale(1.05); }
.hub-btn:active:not(:disabled) { transform: scale(0.98); transition-duration: 120ms; }
```

## Target

- No scale on hover. Hover feedback is the existing background/box-shadow change only.
- Press feedback stays: `scale(0.98)` on `:active`, 120ms in, transform transition 160ms otherwise with the house curve.
- Any remaining hover styling for these buttons is inside `@media (hover: hover) and (pointer: fine)`.

## Repo conventions to follow

- House curve `cubic-bezier(0.22, 1, 0.36, 1)`.
- The only existing hover media query is `components/standings/standings.css:368` (`@media (hover: hover)`); use the stricter `(hover: hover) and (pointer: fine)`.

## Steps

1. In `style.css` line 179, change `transform 300ms cubic-bezier(0.22, 1, 0.36, 1)` to `transform 160ms cubic-bezier(0.22, 1, 0.36, 1)` (leave the other transitions as they are).
2. Delete line 198 (the `:hover … { transform: scale(1.05); }` rule).
3. Do not add a replacement hover transform. If other `.hub-btn-*:hover` rules exist elsewhere in `style.css` (search for `.hub-btn-primary:hover`, `.hub-btn-secondary:hover`, `.hub-btn-danger:hover`), wrap those rules in:
   ```css
   @media (hover: hover) and (pointer: fine) { /* existing hover rules here, unchanged */ }
   ```
4. Keep line 199 (`:active` press) as is.

## Boundaries

- Do NOT change the liquid-glass `::before`/`::after` styles, colours, or `btn()`/`btnClass()` in HubLayout.tsx.
- Do NOT touch other button systems (`.cal-btn`, `.os-btn`, etc.).
- If the lines differ, STOP and report.

## Verification

- **Mechanical**: `npm test` passes (CSS-only change).
- **Feel check**: hover and click several primary/secondary buttons (dashboard, finance):
  - Hovering does not change the button's size.
  - Pressing still shows a subtle shrink and releases quickly.
  - On a touch device or with device emulation, tapping leaves no enlarged button.
- **Done when**: no `.hub-btn*` hover rule sets `transform`, and press feedback remains.
