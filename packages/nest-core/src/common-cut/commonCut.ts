/**
 * Common-Line Cutting (CLC) / Shared Edge Detection & Extraction
 *
 * In laser, plasma, and waterjet cutting, adjacent parts nested edge-to-edge
 * (or with 0mm spacing) can share a single cut line. Instead of traversing the
 * boundary between two parts twice, Common-Line Cutting severs the shared seam
 * in a single laser pass.
 *
 * This saves 15-30% of total machine cut travel, reduces nitrogen/oxygen assist
 * gas consumption, minimizes pierce count, and prevents edge burning/slag.
 */
import type { NestSheet, Point, Polygon } from '../types';
import { centroid, rotateAbout, translate } from '../geometry/polygon';

export interface CommonCutSegment {
  id: string;
  start: Point;
  end: Point;
  length: number;
  placementAIndex: number;
  placementBIndex: number;
  partAId: string;
  partBId: string;
}

export interface SheetCommonCutResult {
  sheetIndex: number;
  commonSegments: CommonCutSegment[];
  totalCommonLengthMM: number;
  totalPerimeterMM: number;
  effectiveCutLengthMM: number;
  travelSavingsPct: number;
}

const COLLINEAR_DISTANCE_TOLERANCE_MM = 0.05;
const MIN_COMMON_CUT_LENGTH_MM = 1.0;
/** Float-equality guard for the start/end tie-break below — not a real geometric tolerance. */
const ENDPOINT_TIE_BREAK_EPSILON_MM = 0.001;
/**
 * Decimal places used to key-dedupe common-cut segments (0.01mm
 * granularity). Coarser than exact float equality on purpose — two
 * segments found via different part-pairs that are really the same seam
 * can differ by float noise far smaller than this; finer granularity would
 * let near-duplicates slip through as "different" seams and double-emit
 * the same cut line.
 */
const DEDUPE_KEY_DECIMALS = 2;

/** Twice the tolerance, so float noise at the zone's edge can't drop an edge that `getCollinearOverlap` would accept. */
const EDGE_ZONE_MARGIN_MM = 2 * COLLINEAR_DISTANCE_TOLERANCE_MM;

/** Indices, ascending, of the polygon's edges (vertex i to i + 1) whose bounding box meets `zone`. */
function edgesInZone(polygon: Polygon, zone: { minX: number; maxX: number; minY: number; maxY: number }): number[] {
  const out: number[] = [];
  for (let i = 0; i < polygon.length; i++) {
    const p = polygon[i];
    const q = polygon[(i + 1) % polygon.length];
    if (Math.max(p.x, q.x) < zone.minX || Math.min(p.x, q.x) > zone.maxX || Math.max(p.y, q.y) < zone.minY || Math.min(p.y, q.y) > zone.maxY) continue;
    out.push(i);
  }
  return out;
}

function pointDistance(a: Point, b: Point): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function pointToLineDistance(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len === 0) return pointDistance(p, a);
  return Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) / len;
}

/**
 * Finds the 1D overlapping sub-segment between two collinear segments (a1, a2) and (b1, b2).
 * Returns the overlap start and end points in 2D space, or null if no valid overlap exists.
 *
 * `expectedOffset` (default `0`, common-cut's own case — a shared seam, not a
 * gap) generalizes "collinear" to "parallel at a known perpendicular
 * distance": `nfp/edgeAlign.ts`'s edge-alignment scoring reuses this exact
 * function to find candidate/neighbor edges running flush at clearance
 * distance apart (`effectiveSpacing`), not touching at zero. `pointToLineDistance`
 * is unsigned, so this works regardless of which side of line A offsets B —
 * no need to pick a normal direction.
 */
export function getCollinearOverlap(
  a1: Point,
  a2: Point,
  b1: Point,
  b2: Point,
  tolerance = COLLINEAR_DISTANCE_TOLERANCE_MM,
  minOverlap = MIN_COMMON_CUT_LENGTH_MM,
  expectedOffset = 0,
): { start: Point; end: Point; length: number } | null {
  const lenA = pointDistance(a1, a2);
  if (lenA < minOverlap) return null;

  // Check if both endpoints of B lie on the line PARALLEL to A, offset by
  // `expectedOffset`, within `tolerance`.
  if (
    Math.abs(pointToLineDistance(b1, a1, a2) - expectedOffset) > tolerance ||
    Math.abs(pointToLineDistance(b2, a1, a2) - expectedOffset) > tolerance
  ) {
    return null;
  }

  // Unit vector along segment A
  const ux = (a2.x - a1.x) / lenA;
  const uy = (a2.y - a1.y) / lenA;

  // Dot product projection of endpoints onto segment A (where a1 is at 0, a2 is at lenA)
  const tb1 = (b1.x - a1.x) * ux + (b1.y - a1.y) * uy;
  const tb2 = (b2.x - a1.x) * ux + (b2.y - a1.y) * uy;

  const minB = Math.min(tb1, tb2);
  const maxB = Math.max(tb1, tb2);

  // Overlap range along A: [max(0, minB), min(lenA, maxB)]
  const startT = Math.max(0, minB);
  const endT = Math.min(lenA, maxB);

  const overlapLength = endT - startT;
  if (overlapLength < minOverlap) {
    return null;
  }

  const start: Point = {
    x: a1.x + startT * ux,
    y: a1.y + startT * uy,
  };
  const end: Point = {
    x: a1.x + endT * ux,
    y: a1.y + endT * uy,
  };

  return { start, end, length: overlapLength };
}

/**
 * Detects all shared/common line segments between adjacent placed parts on a sheet.
 */
export function findSheetCommonCuts(
  sheet: NestSheet,
  sheetIndex: number,
  getPartOutline: (partId: string) => Polygon | undefined,
): SheetCommonCutResult {
  const commonSegments: CommonCutSegment[] = [];
  let totalPerimeterMM = 0;

  if (!sheet || sheet.placements.length < 2) {
    // If fewer than 2 parts, no common lines can exist
    return {
      sheetIndex,
      commonSegments: [],
      totalCommonLengthMM: 0,
      totalPerimeterMM: 0,
      effectiveCutLengthMM: 0,
      travelSavingsPct: 0,
    };
  }

  // Materialize placed outlines
  const placedPolygons: { index: number; partId: string; polygon: Polygon; bbox: { minX: number; maxX: number; minY: number; maxY: number } }[] = [];

  for (let i = 0; i < sheet.placements.length; i++) {
    const pl = sheet.placements[i];
    const raw = getPartOutline(pl.partId);
    if (!raw || raw.length === 0) continue;

    const pivot = centroid(raw);
    const placed = translate(rotateAbout(raw, pl.rotationDeg, pivot), pl.x, pl.y);

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let k = 0; k < placed.length; k++) {
      const p = placed[k];
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
      totalPerimeterMM += pointDistance(p, placed[(k + 1) % placed.length]);
    }

    placedPolygons.push({
      index: i,
      partId: pl.partId,
      polygon: placed,
      bbox: { minX, maxX, minY, maxY },
    });
  }

  const seenKeys = new Set<string>();

  // Pairwise test of all placed parts
  for (let i = 0; i < placedPolygons.length; i++) {
    const polyA = placedPolygons[i];
    for (let j = i + 1; j < placedPolygons.length; j++) {
      const polyB = placedPolygons[j];

      // Fast bounding box proximity check (must touch or be within tolerance)
      if (
        polyA.bbox.maxX + COLLINEAR_DISTANCE_TOLERANCE_MM < polyB.bbox.minX ||
        polyB.bbox.maxX + COLLINEAR_DISTANCE_TOLERANCE_MM < polyA.bbox.minX ||
        polyA.bbox.maxY + COLLINEAR_DISTANCE_TOLERANCE_MM < polyB.bbox.minY ||
        polyB.bbox.maxY + COLLINEAR_DISTANCE_TOLERANCE_MM < polyA.bbox.minY
      ) {
        continue;
      }

      // A shared stretch lies on an edge of A and within the tolerance of an
      // edge of B, so both edges reach into the overlap of the two outlines'
      // boxes grown by the tolerance. Only those edges are paired, in index
      // order, so the seams, their order and ids are those of pairing every
      // edge with every edge — which, on parts with thousands of vertices,
      // blocked the page for up to 0.4 s on a slow computer whenever a layout
      // arrived (#1527).
      const zone = {
        minX: Math.max(polyA.bbox.minX, polyB.bbox.minX) - EDGE_ZONE_MARGIN_MM,
        maxX: Math.min(polyA.bbox.maxX, polyB.bbox.maxX) + EDGE_ZONE_MARGIN_MM,
        minY: Math.max(polyA.bbox.minY, polyB.bbox.minY) - EDGE_ZONE_MARGIN_MM,
        maxY: Math.min(polyA.bbox.maxY, polyB.bbox.maxY) + EDGE_ZONE_MARGIN_MM,
      };
      const edgesA = edgesInZone(polyA.polygon, zone);
      const edgesB = edgesInZone(polyB.polygon, zone);

      for (const ea of edgesA) {
        const a1 = polyA.polygon[ea];
        const a2 = polyA.polygon[(ea + 1) % polyA.polygon.length];

        for (const eb of edgesB) {
          const b1 = polyB.polygon[eb];
          const b2 = polyB.polygon[(eb + 1) % polyB.polygon.length];

          const overlap = getCollinearOverlap(a1, a2, b1, b2);
          if (overlap) {
            // Deduplicate overlapping segments
            // Canonical ordering by X then Y
            const isReversed =
              overlap.start.x > overlap.end.x ||
              (Math.abs(overlap.start.x - overlap.end.x) < ENDPOINT_TIE_BREAK_EPSILON_MM && overlap.start.y > overlap.end.y);
            const p1 = isReversed ? overlap.end : overlap.start;
            const p2 = isReversed ? overlap.start : overlap.end;

            const key = `${p1.x.toFixed(DEDUPE_KEY_DECIMALS)},${p1.y.toFixed(DEDUPE_KEY_DECIMALS)}_${p2.x.toFixed(DEDUPE_KEY_DECIMALS)},${p2.y.toFixed(DEDUPE_KEY_DECIMALS)}`;
            if (seenKeys.has(key)) continue;
            seenKeys.add(key);

            commonSegments.push({
              id: `clc-${i}-${j}-${ea}-${eb}`,
              start: p1,
              end: p2,
              length: overlap.length,
              placementAIndex: polyA.index,
              placementBIndex: polyB.index,
              partAId: polyA.partId,
              partBId: polyB.partId,
            });
          }
        }
      }
    }
  }

  const totalCommonLengthMM = commonSegments.reduce((sum, s) => sum + s.length, 0);
  const effectiveCutLengthMM = Math.max(0, totalPerimeterMM - totalCommonLengthMM);
  const travelSavingsPct = totalPerimeterMM > 0 ? (totalCommonLengthMM / totalPerimeterMM) * 100 : 0;

  return {
    sheetIndex,
    commonSegments,
    totalCommonLengthMM,
    totalPerimeterMM,
    effectiveCutLengthMM,
    travelSavingsPct,
  };
}
