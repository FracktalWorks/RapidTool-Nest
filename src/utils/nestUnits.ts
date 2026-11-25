import { boundingBox } from '@rapidtool/nest-core';
import type { PartMeta } from '../stores/nestStore';
import { geometryCache } from '../stores/geometryCache';
import { holesCache } from '../stores/holesCache';
import { bendLinesCache } from '../stores/bendLinesCache';
import type { Point, Polygon } from '@rapidtool/nest-core';

/**
 * What the nesting engine actually places: ordinary parts as-is, and each
 * rigid group (a nest-sheet export, src/utils/rigidGroups.ts) as one item
 * sized to its whole block, at the position of its first member. Sheet-fit
 * checks, instance counts and the Quantities step use these, so a block is
 * one item everywhere the user sets up a nest.
 */
export function nestUnits(parts: PartMeta[]): PartMeta[] {
  const members = new Map<string, PartMeta[]>();
  for (const p of parts) {
    if (!p.groupId) continue;
    const list = members.get(p.groupId);
    if (list) list.push(p);
    else members.set(p.groupId, [p]);
  }
  if (members.size === 0) return parts;

  const units: PartMeta[] = [];
  const emitted = new Set<string>();
  for (const p of parts) {
    if (!p.groupId) {
      units.push(p);
      continue;
    }
    if (emitted.has(p.groupId)) continue;
    emitted.add(p.groupId);
    const group = members.get(p.groupId)!;
    const bbox = boundingBox(group.flatMap((m) => geometryCache.get(m.id) ?? []));
    units.push({ ...p, id: `rigid-group:${p.groupId}`, sourceFileName: p.groupId, bbox });
  }
  return units;
}

/** Every member of a rigid group, drawn where the export placed it. */
export function groupShapes(parts: PartMeta[], groupId: string): { outline: Polygon; holes?: Polygon[]; bendLines?: { start: Point; end: Point }[] }[] {
  return parts
    .filter((p) => p.groupId === groupId)
    .map((p) => ({ outline: geometryCache.get(p.id) ?? [], holes: holesCache.get(p.id), bendLines: bendLinesCache.get(p.id) }));
}
