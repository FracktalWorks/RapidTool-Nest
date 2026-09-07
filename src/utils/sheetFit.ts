/**
 * Bbox-only sheet-fit check shared by the step-3->4 workflow gate
 * (ContextOptionsPanel) and useNest's belt-and-suspenders re-check.
 *
 * Exact, not approximate, for the v1 BLF algorithm's four right-angle
 * rotations: rotating any shape 90/180/270 degrees swaps or preserves its
 * axis-aligned bbox width/height exactly, regardless of the shape's actual
 * geometry. So comparing both orientations against the sheet is equivalent
 * to nestBLF's own outline-based `partFitsSheetInSomeRotation` check
 * (packages/nest-core/src/algorithms/nestBLF.ts) without needing the full
 * outline from geometryCache — bbox metadata already on `PartMeta` is enough.
 */
export interface BBox {
  width: number;
  height: number;
}

export function fitsSheetInSomeRotation(bbox: BBox, sheetWidth: number, sheetHeight: number): boolean {
  const fitsUnrotated = bbox.width <= sheetWidth && bbox.height <= sheetHeight;
  const fitsRotated = bbox.height <= sheetWidth && bbox.width <= sheetHeight;
  return fitsUnrotated || fitsRotated;
}

/** The part whose largest dimension is biggest — the one most likely to blow a sheet-fit check. */
export function largestByMaxDimension<T extends { bbox: BBox }>(parts: T[]): T | null {
  if (parts.length === 0) return null;
  return parts.reduce((a, b) => (Math.max(a.bbox.width, a.bbox.height) >= Math.max(b.bbox.width, b.bbox.height) ? a : b));
}
