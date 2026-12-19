import { DXF_LENGTH_UNIT_TO_MM, type DxfLengthUnit, type Polygon } from '@rapidtool/nest-core';

export interface PartSettings {
  quantity: number;
  rotationAllowed: number[] | 'free';
}

export interface PreviousPart extends PartSettings {
  outline: Polygon;
}

interface Extents {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function extentsOf(outline: Polygon): Extents {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const { x, y } of outline) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return { minX, minY, maxX, maxY };
}

function sameExtents(a: Extents, b: Extents): boolean {
  const tolerance = 1e-6 * Math.max(1, Math.abs(b.minX), Math.abs(b.minY), Math.abs(b.maxX), Math.abs(b.maxY));
  return (
    Math.abs(a.minX - b.minX) <= tolerance &&
    Math.abs(a.minY - b.minY) <= tolerance &&
    Math.abs(a.maxX - b.maxX) <= tolerance &&
    Math.abs(a.maxY - b.maxY) <= tolerance
  );
}

/**
 * How much a re-parse scaled a file's outlines: its units went from `before`
 * to `after`. `null` when that can't be known — `unit` is undefined for a
 * stated unit outside `DxfLengthUnit` (yards, miles…), so a change to or
 * from one has no ratio here.
 */
export function reparseScale(before: DxfLengthUnit | undefined, after: DxfLengthUnit | undefined): number | null {
  if (before === after) return 1;
  const from = before && DXF_LENGTH_UNIT_TO_MM[before];
  const to = after && DXF_LENGTH_UNIT_TO_MM[after];
  return from && to ? to / from : null;
}

/**
 * The settings each of `next` (one file's re-parsed outlines) had before, or
 * `undefined` for no match. Matched by outline extents in the drawing's own
 * coordinates, which stay put when a layer rule shifts other parts' indices;
 * a part that gains or loses a hole keeps its extents. Each previous part
 * matches once, first come first served, so identical extents pair in order.
 */
export function matchReparsedParts(previous: PreviousPart[], next: Polygon[], scale = 1): (PartSettings | undefined)[] {
  const candidates = previous.map(({ outline, quantity, rotationAllowed }) => {
    const e = extentsOf(outline);
    return {
      extents: { minX: e.minX * scale, minY: e.minY * scale, maxX: e.maxX * scale, maxY: e.maxY * scale },
      settings: { quantity, rotationAllowed },
      used: false,
    };
  });
  return next.map((outline) => {
    const extents = extentsOf(outline);
    const match = candidates.find((c) => !c.used && sameExtents(c.extents, extents));
    if (!match) return undefined;
    match.used = true;
    return match.settings;
  });
}
