/**
 * 2D polygon math. No THREE.* types — this is a pure 2D domain, and this
 * module must stay isomorphic (browser Worker + Node job runner).
 */
import type { Point, Polygon } from '../types';

/** Signed area (shoelace formula) — positive for CCW winding, negative for CW. */
export function area(polygon: Polygon): number {
  let sum = 0;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum / 2;
}

function extents(polygon: Polygon): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of polygon) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

export function boundingBox(polygon: Polygon): { width: number; height: number } {
  if (polygon.length === 0) return { width: 0, height: 0 };
  const { minX, minY, maxX, maxY } = extents(polygon);
  return { width: maxX - minX, height: maxY - minY };
}

/** Bounding box's bottom-left corner — needed alongside boundingBox() to place a rotated outline at an absolute sheet position. */
export function boundingBoxMin(polygon: Polygon): Point {
  if (polygon.length === 0) return { x: 0, y: 0 };
  const { minX, minY } = extents(polygon);
  return { x: minX, y: minY };
}

/** Vertex-average centroid of a polygon — the pivot `rotate()` uses internally, exposed so auxiliary geometry (like a part's bend lines) can share the exact same pivot instead of deriving its own from just its own points. */
export function centroid(polygon: Polygon): Point {
  const cx = polygon.reduce((sum, p) => sum + p.x, 0) / polygon.length;
  const cy = polygon.reduce((sum, p) => sum + p.y, 0) / polygon.length;
  return { x: cx, y: cy };
}

/**
 * Rotate points about an explicit pivot. `rotate()` below is the common
 * case (a polygon rotating about its own centroid); this is for geometry
 * that must share *another* shape's rotation center instead — a part's
 * bend line is just two points, and rotating `[start, end]` directly
 * through `rotate()` would derive a pivot from those two points alone
 * (their own midpoint), not the part outline's actual centroid, silently
 * rotating the bend line to the wrong place relative to its part.
 */
export function rotateAbout(points: Polygon, degrees: number, pivot: Point): Polygon {
  if (degrees === 0) return points;
  const rad = (degrees * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return points.map((p): Point => {
    const dx = p.x - pivot.x;
    const dy = p.y - pivot.y;
    return {
      x: pivot.x + dx * cos - dy * sin,
      y: pivot.y + dx * sin + dy * cos,
    };
  });
}

/** Rotate about the polygon's own centroid, counter-clockwise-positive (root CLAUDE.md convention). */
export function rotate(polygon: Polygon, degrees: number): Polygon {
  if (degrees === 0 || polygon.length === 0) return polygon;
  return rotateAbout(polygon, degrees, centroid(polygon));
}

/** Translate — call AFTER rotate (root CLAUDE.md: rotate about centroid, then translate). */
export function translate(polygon: Polygon, dx: number, dy: number): Polygon {
  return polygon.map((p) => ({ x: p.x + dx, y: p.y + dy }));
}

/**
 * Convex hull (Andrew's monotone chain, O(n log n)). Used as a bounded-size
 * collision proxy for parts with many vertices (a tessellated arc/circle
 * can carry 50-150+ points) — a hull always contains its source polygon
 * and is always contained by that polygon's bbox, so hull-vs-hull collision
 * is strictly tighter than bbox-vs-bbox while staying cheap regardless of
 * how finely the original curve was tessellated. See `polygonsCollide`'s
 * comment for why this specific tradeoff (hull-accurate, not full concave
 * outline-accurate) was necessary.
 */
export function convexHull(points: Polygon): Polygon {
  if (points.length <= 3) return points;
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o: Point, a: Point, b: Point) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

  const lower: Polygon = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Polygon = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

/**
 * Real polygon-vs-polygon collision (docs/PRD.md §9.2's "v1.5" middle ground
 * between nestBLF's original bbox-only collision and a full v1.1 no-fit-
 * polygon engine). Bbox collision treats every part as its rectangular
 * bounding box, so two irregular shapes (a circle and a triangle, say) are
 * rejected as "overlapping" the moment their boxes touch, even where the
 * real outlines leave plenty of room — that's what left the visible gaps a
 * real multi-part shop file exposed. These functions work generically on
 * any two polygons; `nestBLF` calls them with each part's convex hull
 * rather than its raw outline (see `convexHull` above) purely for
 * performance on real files with heavily-tessellated curves, not because
 * these functions themselves require convexity.
 *
 * General (not just convex) polygon overlap: two simple polygons overlap iff
 * any pair of edges crosses, or one polygon's vertex lies inside the other
 * (the two "one wholly contains the other, no edges cross" cases). Spacing
 * (kerf) is enforced separately via minimum edge-to-edge distance rather
 * than by inflating either polygon — offsetting a concave outline correctly
 * needs a real polygon-offset (straight-skeleton) algorithm, which is a much
 * bigger undertaking than this collision upgrade calls for.
 */

function orientation(a: Point, b: Point, c: Point): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function onSegment(a: Point, b: Point, p: Point): boolean {
  return (
    Math.min(a.x, b.x) <= p.x && p.x <= Math.max(a.x, b.x) &&
    Math.min(a.y, b.y) <= p.y && p.y <= Math.max(a.y, b.y)
  );
}

/** Segment-segment intersection, including collinear-overlap and touching-endpoint cases. */
export function segmentsIntersect(p1: Point, p2: Point, p3: Point, p4: Point): boolean {
  const d1 = orientation(p3, p4, p1);
  const d2 = orientation(p3, p4, p2);
  const d3 = orientation(p1, p2, p3);
  const d4 = orientation(p1, p2, p4);

  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;

  if (d1 === 0 && onSegment(p3, p4, p1)) return true;
  if (d2 === 0 && onSegment(p3, p4, p2)) return true;
  if (d3 === 0 && onSegment(p1, p2, p3)) return true;
  if (d4 === 0 && onSegment(p1, p2, p4)) return true;
  return false;
}

/** Shortest distance from a point to a segment. */
export function pointToSegmentDistance(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSq = dx * dx + dy * dy;
  if (lengthSq === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Shortest distance between two segments — 0 if they touch or cross. */
function segmentDistance(a1: Point, a2: Point, b1: Point, b2: Point): number {
  if (segmentsIntersect(a1, a2, b1, b2)) return 0;
  return Math.min(
    pointToSegmentDistance(a1, b1, b2),
    pointToSegmentDistance(a2, b1, b2),
    pointToSegmentDistance(b1, a1, a2),
    pointToSegmentDistance(b2, a1, a2),
  );
}

/** Ray-casting point-in-polygon test. */
export function pointInPolygon(point: Point, polygon: Polygon): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const pi = polygon[i];
    const pj = polygon[j];
    const intersects = pi.y > point.y !== pj.y > point.y &&
      point.x < ((pj.x - pi.x) * (point.y - pi.y)) / (pj.y - pi.y) + pi.x;
    if (intersects) inside = !inside;
  }
  return inside;
}

/** True if the two polygons' outlines actually overlap (edges cross, or one contains the other). */
export function polygonsOverlap(a: Polygon, b: Polygon): boolean {
  for (let i = 0; i < a.length; i++) {
    const a1 = a[i];
    const a2 = a[(i + 1) % a.length];
    for (let j = 0; j < b.length; j++) {
      const b1 = b[j];
      const b2 = b[(j + 1) % b.length];
      if (segmentsIntersect(a1, a2, b1, b2)) return true;
    }
  }
  if (a.length > 0 && pointInPolygon(a[0], b)) return true;
  if (b.length > 0 && pointInPolygon(b[0], a)) return true;
  return false;
}

/** Minimum edge-to-edge distance between two non-overlapping polygons. */
export function polygonMinDistance(a: Polygon, b: Polygon): number {
  let min = Infinity;
  for (let i = 0; i < a.length; i++) {
    const a1 = a[i];
    const a2 = a[(i + 1) % a.length];
    for (let j = 0; j < b.length; j++) {
      const b1 = b[j];
      const b2 = b[(j + 1) % b.length];
      const d = segmentDistance(a1, a2, b1, b2);
      if (d < min) min = d;
      if (min === 0) return 0;
    }
  }
  return min;
}

/**
 * `spacing` minus this is the real threshold `polygonsCollide` checks
 * against — real placements land on this boundary intentionally (a shelf
 * candidate x is literally "neighbor's right edge + spacing"), and
 * accumulated floating-point error through a few rotate/translate calls on
 * real-world DXF coordinates can land a hair under the exact value (e.g.
 * 2.999999999999 instead of 3.0). A strict `< spacing` comparison flagged
 * that as a violation on a real shop file even though the true, intended
 * distance was exactly `spacing` — 1e-6mm is far tighter than any real
 * kerf/cutting tolerance, so this costs nothing physically while absorbing
 * normal double-precision rounding noise.
 */
const SPACING_EPSILON_MM = 1e-6;

/** True if `a` and `b` overlap, or are closer than `spacing` apart. */
export function polygonsCollide(a: Polygon, b: Polygon, spacing: number): boolean {
  if (polygonsOverlap(a, b)) return true;
  if (spacing <= 0) return false;
  return polygonMinDistance(a, b) < spacing - SPACING_EPSILON_MM;
}
