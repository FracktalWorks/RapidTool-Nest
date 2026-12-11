/**
 * Sheet-fit check shared by the step-3->4 workflow gate, the Sheet Setup and
 * viewport warnings, and useNest's belt-and-suspenders re-check.
 *
 * For a right-angle rotation set the bbox metadata on `PartMeta` is enough:
 * turning any shape 90/180/270 degrees swaps or keeps its axis-aligned bbox
 * exactly, so testing both orientations matches nestBLF's own outline-based
 * `partFitsSheetInSomeRotation`. A free-rotation part can also be tried
 * squared up, so its boxes come from nest-core's `rotationBoxes` — the
 * engines' own candidate rule — on its outline from geometryCache.
 */
import { rotationBoxes } from '@rapidtool/nest-core';
import { geometryCache } from '@/stores/geometryCache';

export interface BBox {
  width: number;
  height: number;
}

interface FitPart {
  id: string;
  bbox: BBox;
  rotationAllowed: number[] | 'free';
}

export function fitsSheetInSomeRotation(bbox: BBox, sheetWidth: number, sheetHeight: number): boolean {
  const fitsUnrotated = bbox.width <= sheetWidth && bbox.height <= sheetHeight;
  const fitsRotated = bbox.height <= sheetWidth && bbox.width <= sheetHeight;
  return fitsUnrotated || fitsRotated;
}

/** Every axis-aligned box the engines can give this part. A rigid group has no outline of its own in geometryCache, so it keeps its bbox. */
export function partBoxes(part: FitPart): BBox[] {
  if (part.rotationAllowed !== 'free') return [part.bbox];
  const outline = geometryCache.get(part.id);
  return outline ? rotationBoxes({ outline, rotationAllowed: 'free' }) : [part.bbox];
}

/** The part whose largest dimension is biggest — the one most likely to blow a sheet-fit check. */
export function largestByMaxDimension<T extends { bbox: BBox }>(parts: T[]): T | null {
  if (parts.length === 0) return null;
  return parts.reduce((a, b) => (Math.max(a.bbox.width, a.bbox.height) >= Math.max(b.bbox.width, b.bbox.height) ? a : b));
}

/** The largest part that fits the sheet in none of its boxes, or null when every part fits. */
export function partTooBigForSheet<T extends FitPart>(parts: T[], sheetWidth: number, sheetHeight: number): T | null {
  return largestByMaxDimension(parts.filter((p) => !partBoxes(p).some((b) => fitsSheetInSomeRotation(b, sheetWidth, sheetHeight))));
}
