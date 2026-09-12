/**
 * Module-level cache for a part's fold lines (docs/PRD.md §5/§6: bend-aware
 * nesting) — same Invariant 2 (root CLAUDE.md) lifecycle as geometryCache.ts
 * and holesCache.ts, kept as its own map for the same reason holes are:
 * most parts have no bend lines at all, and every existing geometryCache
 * consumer that only needs the outline stays untouched. Every
 * nestStore.addPart with bend lines pairs with a bendLinesCache.set here;
 * every removePart/reset clears it alongside geometryCache/holesCache.
 */
import type { Point } from '@rapidtool/nest-core';

export const bendLinesCache = new Map<string, { start: Point; end: Point }[]>();
