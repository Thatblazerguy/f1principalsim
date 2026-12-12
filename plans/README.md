# Animation fix plans

From the improve-animations audit at commit `beef551`. Each plan is self-contained: exact files, current code, target values, steps, boundaries and a feel check. Plans only describe changes; none have been applied.

House curve throughout: `cubic-bezier(0.22, 1, 0.36, 1)` / `[0.22, 1, 0.36, 1]`.

| # | Title | Severity | Status |
| --- | --- | --- | --- |
| [001](001-command-palette-no-motion.md) | Make the ⌘K command palette open, close and move instantly | HIGH | TODO |
| [002](002-session-tower-layout-dependency.md) | Stop the live timing tower re-measuring every frame | HIGH | TODO |
| [003](003-page-title-rise-once.md) | Shorten the page-title rise and play it once per screen | HIGH | TODO |
| [004](004-driver-deck-quick-swap.md) | Keep the driver hero reveal for the first load only; quick swap on selection | HIGH | TODO |
| [005](005-page-transition-no-wait.md) | Let screen changes show the new screen immediately | MEDIUM | TODO |
| [006](006-button-hover-grow.md) | Remove the 5% hover grow from every button; gate hover for touch | MEDIUM | TODO |
| [007](007-tab-panels-no-wait.md) | Make tab and selection panels switch without an exit phase | MEDIUM | TODO |
| [008](008-pause-offscreen-3d.md) | Pause the garage and livery 3D scenes when they are off screen | MEDIUM | TODO |
| [009](009-grid-layout-animations.md) | Stop layout-animating large card grids while filtering | MEDIUM | TODO |
| [010](010-reduced-motion-keep-fades.md) | App-wide reduced motion: drop movement, keep fades | MEDIUM | TODO |
| [011](011-session-progress-scalex.md) | Drive the session progress bar with scaleX, not width | MEDIUM | TODO |
| [012](012-charts-and-history-timing.md) | Shorten chart line draws and cap the history card stagger | MEDIUM | TODO |
| [013](013-section-entrances-under-300ms.md) | Bring routine section entrances under 300ms | MEDIUM | TODO |
| [014](014-finale-marker-no-scale-zero.md) | Stop the finale chart's end marker growing from nothing | HIGH (small) | TODO |

## Recommended order

1. **Quick, isolated wins:** 014, 001, 011, 006. Each is one or two files.
2. **Frequency fixes:** 003, 005, 002, 004.
3. **Shared-pattern sweeps:** 007, 009, 012, 013.
4. **Performance:** 008.
5. **Last:** 010 (app-wide sweep), once the others have landed.

## Dependencies and overlaps

- **010 touches lines that 004, 007, 009, 013 and 014 also edit.** Those plans keep the `reduce ? false : …` shape. Run 010 after them. If 010 runs first, apply their values to the plain objects instead; 013 says so explicitly.
- **005 and 010** both touch `components/ui/motion.tsx` and `components/HubLayout.tsx`. Run 005 first.
- **002 and 011** both edit `QualifyingCenter.tsx` and `PracticeCenter.tsx`, at different lines. Run them one after the other, not in parallel.
- **007 and 004** both touch the My Drivers screen, in different files (`screens/myDrivers.tsx` and `components/drivers/DriverDeck.tsx`). They are safe in either order.
- **007 and 009** both edit `components/academy/AcademyHQ.tsx`, at different blocks (:117 and :369). Run them one after the other.
- All the others are independent.
