/**
 * Bottom-left-fill nesting — the v1 baseline algorithm (docs/PRD.md §9.2).
 * Axis-aligned bounding-box collision checks, 0/90/180/270deg rotation.
 *
 * This is the function both the client-worker adapter and the
 * RapidTool-Backend NEST_LAYOUT job runner call — same isomorphism
 * requirement as the DXF parser (root CLAUDE.md Invariant 1).
 *
 * Placement contract: a `Placement.{x,y}` is the (dx, dy) passed to
 * `translate()` applied AFTER `rotate(outline, rotationDeg)` — i.e.
 * `translate(rotate(part.outline, rotationDeg), x, y)` reconstructs the
 * final placed outline. This is the literal reading of root CLAUDE.md's
 * "rotate about centroid, then translate" rule, and it's the contract the
 * DXF writer and Viewport2D must both follow once they exist.
 *
 * Algorithm: classic corner-point bottom-left-fill. Candidate points are
 * the sheet's own origin plus the right/top edges of every already-placed
 * part's bbox; instances are placed largest-area-first (rotation-invariant,
 * unlike bbox area) at the lowest-then-leftmost candidate that fits without
 * overlapping (bbox collision, inflated by `sheet.spacing`). Sheets are
 * filled first-fit (try every already-open sheet before opening a new one),
 * up to `sheet.sheetCount`.
 *
 * Known v1 limitation: collision is axis-aligned-bbox only, so a part with
 * `rotationAllowed: 'free'` is approximated with the same four right-angle
 * rotations as a fixed part — intermediate angles can't improve bbox-based
 * packing anyway without true polygon-fit (NFP) collision. That's the
 * v1.1 quality upgrade (`nestNFP`, docs/PRD.md §9.2).
 */
import type { NestResult, NestSheet, Part, Placement, Point, Polygon, SheetConfig } from '../types';
import { area, boundingBox, boundingBoxMin, rotate } from '../geometry/polygon';

const DEFAULT_ROTATIONS = [0, 90, 180, 270];

interface PlacedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface SheetState {
  placedRects: PlacedRect[];
  placements: Placement[];
}

interface Instance {
  partId: string;
  outline: Polygon;
  areaValue: number;
  rotations: number[];
}

function candidateRotations(part: Part): number[] {
  if (part.rotationAllowed === 'free') return DEFAULT_ROTATIONS;
  return part.rotationAllowed.length > 0 ? part.rotationAllowed : [0];
}

function expandInstances(parts: Part[]): Instance[] {
  const instances: Instance[] = [];
  for (const part of parts) {
    if (part.quantity <= 0) continue;
    const areaValue = Math.abs(area(part.outline));
    const rotations = candidateRotations(part);
    for (let i = 0; i < part.quantity; i++) {
      instances.push({ partId: part.id, outline: part.outline, areaValue, rotations });
    }
  }
  return instances.sort((a, b) => b.areaValue - a.areaValue);
}

function rectsOverlap(a: PlacedRect, b: PlacedRect, spacing: number): boolean {
  return !(
    a.x + a.width + spacing <= b.x ||
    b.x + b.width + spacing <= a.x ||
    a.y + a.height + spacing <= b.y ||
    b.y + b.height + spacing <= a.y
  );
}

function generateCandidatePoints(placedRects: PlacedRect[], spacing: number): Point[] {
  const points: Point[] = [{ x: 0, y: 0 }];
  for (const r of placedRects) {
    points.push({ x: r.x + r.width + spacing, y: r.y });
    points.push({ x: r.x, y: r.y + r.height + spacing });
  }
  return points;
}

/** Lowest-then-leftmost fitting candidate for a `width` x `height` rect, or null if none fit. */
function findBestPosition(
  candidates: Point[],
  width: number,
  height: number,
  placedRects: PlacedRect[],
  sheet: SheetConfig,
): Point | null {
  let best: Point | null = null;
  for (const c of candidates) {
    if (c.x < 0 || c.y < 0) continue;
    if (c.x + width > sheet.width || c.y + height > sheet.height) continue;
    const candidateRect: PlacedRect = { x: c.x, y: c.y, width, height };
    if (placedRects.some((r) => rectsOverlap(candidateRect, r, sheet.spacing))) continue;
    if (!best || c.y < best.y || (c.y === best.y && c.x < best.x)) best = c;
  }
  return best;
}

/** Tries every allowed rotation for `instance` on one sheet; commits the best fit, if any. */
function tryPlaceOnSheet(state: SheetState, instance: Instance, sheet: SheetConfig): boolean {
  const candidates = generateCandidatePoints(state.placedRects, sheet.spacing);

  let best: { point: Point; rotationDeg: number; width: number; height: number } | null = null;
  for (const rotationDeg of instance.rotations) {
    const rotated = rotate(instance.outline, rotationDeg);
    const { width, height } = boundingBox(rotated);
    const point = findBestPosition(candidates, width, height, state.placedRects, sheet);
    if (point && (!best || point.y < best.point.y || (point.y === best.point.y && point.x < best.point.x))) {
      best = { point, rotationDeg, width, height };
    }
  }
  if (!best) return false;

  const rotatedMin = boundingBoxMin(rotate(instance.outline, best.rotationDeg));
  state.placedRects.push({ x: best.point.x, y: best.point.y, width: best.width, height: best.height });
  state.placements.push({
    partId: instance.partId,
    x: best.point.x - rotatedMin.x,
    y: best.point.y - rotatedMin.y,
    rotationDeg: best.rotationDeg,
  });
  return true;
}

function partFitsSheetInSomeRotation(part: Part, sheet: SheetConfig): boolean {
  return candidateRotations(part).some((deg) => {
    const { width, height } = boundingBox(rotate(part.outline, deg));
    return width <= sheet.width && height <= sheet.height;
  });
}

export function nestBLF(parts: Part[], sheet: SheetConfig): NestResult {
  const requested = parts.reduce((sum, p) => sum + Math.max(0, p.quantity), 0);
  if (requested === 0) {
    return { sheets: [], requested: 0, placed: 0, failureReason: 'no_solution' };
  }

  const maxSheets = Math.max(1, sheet.sheetCount);
  const instances = expandInstances(parts);
  const sheetsState: SheetState[] = [];

  for (const instance of instances) {
    const placedOnExisting = sheetsState.some((state) => tryPlaceOnSheet(state, instance, sheet));
    if (placedOnExisting) continue;

    if (sheetsState.length < maxSheets) {
      const newSheet: SheetState = { placedRects: [], placements: [] };
      // Only count this sheet as "opened" if the instance actually fits on it —
      // an empty sheet from a too-big part shouldn't consume the sheet-count
      // budget or show up as a blank sheet in the result.
      if (tryPlaceOnSheet(newSheet, instance, sheet)) {
        sheetsState.push(newSheet);
      }
    }
    // else: sheet budget exhausted — instance stays unplaced, reflected in requested vs. placed
  }

  const sheets: NestSheet[] = sheetsState.map((state) => ({ placements: state.placements }));
  const placed = sheets.reduce((sum, s) => sum + s.placements.length, 0);

  let failureReason: NestResult['failureReason'] = null;
  if (placed === 0) {
    const anyPartFits = parts.some((p) => p.quantity > 0 && partFitsSheetInSomeRotation(p, sheet));
    failureReason = anyPartFits ? 'no_solution' : 'plate_too_small';
  }

  return { sheets, requested, placed, failureReason };
}
