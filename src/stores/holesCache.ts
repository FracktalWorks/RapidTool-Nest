/**
 * Module-level cache for a part's internal cutouts (bolt holes, pockets) —
 * same Invariant 2 (root CLAUDE.md) lifecycle as geometryCache.ts, kept as a
 * separate map rather than folded into geometryCache's value type since the
 * overwhelming majority of parts have no holes at all, and every existing
 * geometryCache consumer that only ever needed the outline (nesting
 * collision, in particular — holes don't affect placement) stays untouched.
 * Every nestStore.addPart with holes pairs with a holesCache.set here; every
 * removePart/reset clears it alongside geometryCache.
 */
import type { Polygon } from '@rapidtool/nest-core';

export const holesCache = new Map<string, Polygon[]>();
