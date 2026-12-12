# 014 — Stop the finale chart's end marker growing from nothing

- **Status**: TODO
- **Commit**: beef551
- **Severity**: HIGH (small surface)
- **Category**: Physicality & origin
- **Estimated scope**: 1 file, 1 line

## Problem

In the season finale's team chapter, the dot at the end of the championship-position line pops in from `scale: 0`. Nothing in the real world appears from nothing; entrances should start near full size and fade.

```tsx
/* components/season/SeasonFinale.tsx:106-107 — current */
<motion.circle cx={x(pts.length - 1)} cy={y(last.pos)} r={5} fill={color}
  initial={reduce ? false : { scale: 0 }} animate={{ scale: 1 }} transition={{ delay: 2.7, duration: 0.4, ease: EASE }} />
```

## Target

`initial={reduce ? false : { opacity: 0, scale: 0.9 }}`, `animate={{ opacity: 1, scale: 1 }}`, same delay (2.7s), duration 0.3s, `EASE`. The circle must scale around its own centre.

## Steps

1. Replace lines 106-107 with:
   ```tsx
   <motion.circle cx={x(pts.length - 1)} cy={y(last.pos)} r={5} fill={color}
     style={{ transformBox: 'fill-box', transformOrigin: 'center' }}
     initial={reduce ? false : { opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }} transition={{ delay: 2.7, duration: 0.3, ease: EASE }} />
   ```

## Boundaries

- Do NOT change the line's `pathLength` draw (line 105) or anything else in the finale.

## Verification

- **Mechanical**: `npx tsc --noEmit -p tsconfig.json 2>&1 | grep SeasonFinale` no new errors.
- **Feel check**: play the finale to the "your season" chapter: as the line finishes drawing, the end dot fades in at nearly full size on the end of the line (not from the SVG's top-left corner, not from a point).
- **Done when**: no `scale: 0` remains in `SeasonFinale.tsx`.
