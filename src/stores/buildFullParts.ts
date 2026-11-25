/**
 * Reassembles real `nest-core` `Part`s from `nestStore`'s metadata-only
 * `PartMeta[]` plus the three Invariant-2 caches (`geometryCache`,
 * `holesCache`, `bendLinesCache`) — the one join every consumer that hands
 * parts to a pure `nest-core` function (nesting, export) needs to perform.
 * Shared so this join can't silently drift between call sites again, and so
 * it's independently unit-testable without rendering a hook or mocking a
 * Worker.
 */
import type { PartMeta } from './nestStore';
import type { NestablePart } from '@/utils/rigidGroups';
import { geometryCache } from './geometryCache';
import { holesCache } from './holesCache';
import { bendLinesCache } from './bendLinesCache';

export function buildFullParts(parts: PartMeta[]): NestablePart[] {
  return parts.map((meta) => ({
    ...meta,
    outline: geometryCache.get(meta.id) ?? [],
    holes: holesCache.get(meta.id),
    bendLines: bendLinesCache.get(meta.id),
  }));
}
