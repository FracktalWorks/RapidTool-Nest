/**
 * Module-level cache for parsed part outlines. Invariant 2 (root CLAUDE.md):
 * Zustand holds metadata only; every nestStore.addPart pairs with a
 * geometryCache.set here, every removePart with a .delete.
 */
import type { Polygon } from '@rapidtool/nest-core';

export const geometryCache = new Map<string, Polygon>();
