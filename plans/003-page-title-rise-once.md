# 003 — Shorten the page-title rise and play it once per screen

- **Status**: TODO
- **Commit**: beef551
- **Severity**: HIGH
- **Category**: Purpose & frequency / Easing & duration
- **Estimated scope**: 2 files, ~15 lines

## Problem

Every hub screen's headline is built by `pageTitle()`, which splits it into words that each run a 900ms rise, staggered 45ms per word, and is keyed on the text so it replays on every navigation (tens to 100+ times a day). A four-word title is still moving ~1.05s after you arrive — three times the 300ms UI budget, on the app's most-repeated action.

```tsx
/* components/HubLayout.tsx:168-177 — current */
export const pageTitle = (text: string) => (
  <h2 className="hub-title" key={text} style={{ … }}>
    {String(text).split(' ').map((w, i, all) => (
      <React.Fragment key={i}>
        <span className="hub-w"><span style={{ animationDelay: `${i * 45}ms` }}>{w}</span></span>{i < all.length - 1 ? ' ' : ''}
      </React.Fragment>
```

```css
/* style.css:219-222 — current */
.hub-title .hub-w { display: inline-block; overflow: hidden; vertical-align: top; padding-bottom: 0.06em; }
.hub-title .hub-w > span { display: inline-block; animation: hubRise 900ms cubic-bezier(0.16, 1, 0.3, 1) both; }
@keyframes hubRise { from { transform: translateY(110%); } to { transform: none; } }
@media (prefers-reduced-motion: reduce) { .hub-title .hub-w > span { animation: none; } }
```

## Target

- The rise plays only the first time a given title is shown in the session; revisiting a screen shows the title static.
- When it does play: 300ms per word, house curve `cubic-bezier(0.22, 1, 0.36, 1)`, 30ms stagger per word, stagger capped at 4 words (max delay 120ms). Total ≤ 420ms.
- Reduced motion unchanged (no animation).

## Repo conventions to follow

- The house curve is `cubic-bezier(0.22, 1, 0.36, 1)` (e.g. `style.css:179`, `.hub-btn` transition).
- Module-level `Set`s for session-scoped "seen" state are fine in this codebase (screens are re-rendered by `mountLayout`, so component state does not persist across navigation).

## Steps

1. In `components/HubLayout.tsx`, above `export const pageTitle`, add:
   ```tsx
   // Titles rise only the first time they are shown this session; repeat visits are static.
   const seenTitles = new Set<string>();
   ```
2. Change `pageTitle` so it decides once per render whether to animate, and marks the title seen:
   ```tsx
   export const pageTitle = (text: string) => {
     const animate = !seenTitles.has(text);
     seenTitles.add(text);
     return (
       <h2 className={`hub-title${animate ? ' is-rise' : ''}`} key={text} style={{ /* unchanged */ }}>
         {String(text).split(' ').map((w, i, all) => (
           <React.Fragment key={i}>
             <span className="hub-w"><span style={animate ? { animationDelay: `${Math.min(i, 4) * 30}ms` } : undefined}>{w}</span></span>{i < all.length - 1 ? ' ' : ''}
           </React.Fragment>
         ))}
       </h2>
     );
   };
   ```
   Keep the existing inline `style` object exactly as it is; only the arrow body becomes a block and the className/animationDelay change. Keep any other children the current function renders after the words.
3. In `style.css` line 220, change the selector and timing so only `.is-rise` titles animate:
   ```css
   .hub-title.is-rise .hub-w > span { display: inline-block; animation: hubRise 300ms cubic-bezier(0.22, 1, 0.36, 1) both; }
   .hub-title .hub-w > span { display: inline-block; }
   ```
   and update the reduced-motion line to `.hub-title.is-rise .hub-w > span { animation: none; }`.

## Boundaries

- Do NOT change `pageSubtitle`, the title's font/size styles, or `.hub-w` clipping.
- Do NOT touch other `@keyframes`.
- If `pageTitle`'s body differs from the excerpt, STOP and report.

## Verification

- **Mechanical**: `npx tsc --noEmit -p tsconfig.json 2>&1 | grep HubLayout` shows no new errors; `npm test` passes.
- **Feel check**: in the demo, open Dashboard → Standings → Dashboard → Standings:
  - First visit to each screen: words rise quickly (done in well under half a second).
  - Second visit: the title is simply there, no motion.
  - DevTools Animations at 10%: each word's animation is 300ms; the last word starts ≤120ms after the first.
  - With reduced motion emulated, no title ever animates.
- **Done when**: repeat visits show static titles and first-visit rises finish within ~420ms.
