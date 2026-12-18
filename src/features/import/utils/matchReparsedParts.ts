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

/** How much a re-parse scaled a file's outlines: its units went from `before` to `after`. */
export function reparseScale(before: DxfLengthUnit | undefined, after: DxfLengthUnit | undefined): number {
  return before && after ? DXF_LENGTH_UNIT_TO_MM[after] / DXF_LENGTH_UNIT_TO_MM[before] : 1;
}

/**
 * The settings each of `next` (one file's freshly re-parsed outlines, in
 * parse order) had before the re-parse, or `undefined` for a part with no
 * match. A part is matched by its outline's extents in the drawing's own
 * coordinates: the parser keeps every outline where it sits in the DXF, so a
 * part's place in the drawing is what stays put when a layer rule adds,
 * removes or merges other parts (which shifts every index after it). A part
 * that gains or loses a hole keeps its extents and so its settings. `scale`
 * maps the previous outlines onto the new ones when the file's units changed.
 * Each previous part matches at most once, first come first served, so
 * parts with identical extents pair up in order.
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
