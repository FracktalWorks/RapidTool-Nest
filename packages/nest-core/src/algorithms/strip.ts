import type { NestResult, Part, SheetConfig } from '../types';
import { centroid, rotateAbout } from '../geometry/polygon';
import { rotationBoxes } from './placementUtils';

/**
 * Strip (coil) stock: a fixed width across, open length. The engines nest it
 * as one sheet `length × width` packed along its width (`squeezeAxis:
 * 'width'`), so the length runs along x from the origin and the used length
 * is how far the layout reaches along it.
 */

/**
 * A strip length every requested instance fits on: each laid end to end at
 * its shortest along-strip extent among the rotations that fit across, a
 * part gap (or the larger bend clearance) apart, inside the border margin.
 * The engines pack far shorter; this only has to be long enough that the
 * open length never limits them. A part that fits across in no rotation adds
 * nothing — the sheet-fit gate refuses that job before it nests.
 */
export function stripLengthBound(parts: Part[], strip: Pick<SheetConfig, 'height' | 'spacing' | 'borderGap' | 'bendClearance'>): number {
  const across = strip.height - 2 * strip.borderGap;
  const gap = Math.max(strip.spacing, strip.bendClearance ?? 0);
  let length = 2 * strip.borderGap;
  for (const part of parts) {
    if (part.quantity <= 0) continue;
    const along = Math.min(...rotationBoxes(part).filter((b) => b.height <= across).map((b) => b.width));
    if (Number.isFinite(along)) length += part.quantity * (along + gap);
  }
  return Math.ceil(length);
}

/**
 * Where the strip is cut off after a layout: the furthest true outline along
 * it plus the trailing margin — the border margin, but never less than a part
 * gap, since the cut-off is itself a cut. Whole millimetres, at most the
 * strip's length (which may still be open: `Infinity`).
 */
export function stripCutLength(result: NestResult, parts: Part[], strip: SheetConfig): number {
  const byId = new Map(parts.map((p) => [p.id, p]));
  let used = 0;
  for (const pl of result.sheets[0]?.placements ?? []) {
    const part = byId.get(pl.partId);
    if (!part) continue;
    for (const p of rotateAbout(part.outline, pl.rotationDeg, centroid(part.outline))) used = Math.max(used, p.x + pl.x);
  }
  return Math.min(strip.width, Math.ceil(used + Math.max(strip.borderGap, strip.spacing)));
}
