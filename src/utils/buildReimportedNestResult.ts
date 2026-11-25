/**
 * Rebuilds the NestResult a set of re-imported nest-sheet exports came
 * from, so reopening an export brings back the exact, cut-ready layout
 * instead of re-nesting its parts into a different one. One file = one
 * sheet. The parts' outlines are already in sheet coordinates (the export
 * wrote them at their placed positions), so every placement is the
 * identity — `translate(rotateAbout(outline, 0, …), 0, 0)` is the outline
 * itself, and re-exporting reproduces the original file's geometry.
 */
import { area, boundingBox, boundingBoxMin, polygonContainsPolygon } from '@rapidtool/nest-core';
import type { NestResult, Placement, Polygon } from '@rapidtool/nest-core';

export interface SheetPart {
  meta: { id: string; quantity: number };
  outline: Polygon;
  holes?: Polygon[];
}

function bboxOf(poly: Polygon) {
  const min = boundingBoxMin(poly);
  const { width, height } = boundingBox(poly);
  return { minX: min.x, minY: min.y, maxX: min.x + width, maxY: min.y + height };
}

function hostOf(entry: SheetPart, sheetEntries: SheetPart[]): string | undefined {
  const inner = bboxOf(entry.outline);
  for (const other of sheetEntries) {
    if (other === entry) continue;
    for (const hole of other.holes ?? []) {
      const h = bboxOf(hole);
      if (inner.minX < h.minX || inner.minY < h.minY || inner.maxX > h.maxX || inner.maxY > h.maxY) continue;
      if (polygonContainsPolygon(hole, entry.outline)) return other.meta.id;
    }
  }
  return undefined;
}

export function buildReimportedNestResult(sheets: SheetPart[][]): NestResult {
  const result: NestResult = { sheets: [], requested: 0, placed: 0, failureReason: null };
  for (const entries of sheets) {
    // Smallest first: a part sitting in another part's hole is always the
    // smaller of the two, so this ordering alone keeps the cut-order
    // invariant (a sub-nested part's placement precedes its host's).
    const ordered = [...entries].sort((a, b) => Math.abs(area(a.outline)) - Math.abs(area(b.outline)));
    const placements: Placement[] = ordered.map((entry) => {
      const host = hostOf(entry, entries);
      return host
        ? { partId: entry.meta.id, x: 0, y: 0, rotationDeg: 0, nestedInHoleOfPartId: host }
        : { partId: entry.meta.id, x: 0, y: 0, rotationDeg: 0 };
    });
    result.sheets.push({ placements });
    result.placed += placements.length;
    result.requested += entries.reduce((sum, e) => sum + e.meta.quantity, 0);
  }
  return result;
}
