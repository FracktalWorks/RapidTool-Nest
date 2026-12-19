/**
 * 2D polygon math. No THREE.* types — this is a pure 2D domain, and this
 * module must stay isomorphic (browser Worker + Node job runner).
 */
import type { Point, Polygon } from '../types';

/**
 * Shared tolerance for "this is the same value, up to float noise" checks
 * throughout `nest-core` — not a real physical/geometric tolerance. Several
 * call sites deliberately generate a candidate that should sit *exactly* on
 * some boundary (a shelf candidate x is literally "neighbor's right edge +
 * spacing"; a hole sub-nest candidate is generated exactly `spacing` from
 * the hole's own boundary), and accumulated floating-point error through a
 * few rotate/translate calls on real-world DXF coordinates can land that
 * exact value a hair under or over the true one (e.g. 2.999999999999
 * instead of 3.0, confirmed directly against real shop files and real DXF
 * geometry more than once). 1e-6mm is far tighter than any real kerf/
 * cutting tolerance, so using it as a comparison margin costs nothing
 * physically while absorbing normal double-precision rounding noise. One
 * shared constant instead of each call site reinventing its own — every
 * site needs the exact same value for the exact same reason.
 */
export const FLOAT_EPSILON_MM = 1e-6;

/**
 * How far a placement may fall short of the required clearance — or, at zero
 * spacing, how thick an overlap may be — and still count as clear. NFPs are
 * built on Clipper's 1 µm integer grid, so a flush-contact candidate can land
 * up to about a micron off; with only `FLOAT_EPSILON_MM` of slack, whether a
 * part may sit flush against its neighbour (usually the best spot) depended
 * on rounding direction, and at zero spacing every touching position read as
 * an overlap. Two grid steps — far below any real kerf.
 */
export const CONTACT_TOLERANCE_MM = 0.002;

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
 * Slack added before skipping an edge pair on bounding boxes alone — far
 * above floating-point noise at mm scale, so a skipped pair could never have
 * changed the answer.
 */
const PRUNE_SLACK_MM = 1e-9;

/** Each edge's bounding box as `[minX, minY, maxX, maxY]` runs. */
function edgeBoxes(polygon: Polygon): Float64Array {
  const boxes = new Float64Array(polygon.length * 4);
  for (let i = 0; i < polygon.length; i++) {
    const p = polygon[i];
    const q = polygon[(i + 1) % polygon.length];
    boxes[i * 4] = Math.min(p.x, q.x);
    boxes[i * 4 + 1] = Math.min(p.y, q.y);
    boxes[i * 4 + 2] = Math.max(p.x, q.x);
    boxes[i * 4 + 3] = Math.max(p.y, q.y);
  }
  return boxes;
}

/**
 * `b`'s edges listed by horizontal band of its bounding box, an edge in every
 * band its box spans: `edges[start[k] .. start[k + 1]]` are band `k`'s.
 */
interface EdgeBands {
  minY: number;
  bandHeight: number;
  count: number;
  start: Int32Array;
  edges: Int32Array;
}

function bandOf(bands: EdgeBands, y: number): number {
  const k = Math.floor((y - bands.minY) / bands.bandHeight);
  return k < 0 ? 0 : k >= bands.count ? bands.count - 1 : k;
}

function edgeBands(boxes: Float64Array, minY: number, maxY: number): EdgeBands {
  const n = boxes.length / 4;
  const count = Math.max(1, Math.min(1024, n >> 2));
  const bands: EdgeBands = { minY, bandHeight: (maxY - minY) / count || 1, count, start: new Int32Array(count + 1), edges: new Int32Array(0) };
  for (let j = 0; j < n; j++) {
    for (let k = bandOf(bands, boxes[j * 4 + 1]), hi = bandOf(bands, boxes[j * 4 + 3]); k <= hi; k++) bands.start[k + 1]++;
  }
  for (let k = 0; k < count; k++) bands.start[k + 1] += bands.start[k];
  bands.edges = new Int32Array(bands.start[count]);
  const fill = bands.start.slice(0, count);
  for (let j = 0; j < n; j++) {
    for (let k = bandOf(bands, boxes[j * 4 + 1]), hi = bandOf(bands, boxes[j * 4 + 3]); k <= hi; k++) bands.edges[fill[k]++] = j;
  }
  return bands;
}

/** Below this many edge pairs, or edges in `b`, testing every pair's boxes costs less than banding `b`. */
const BANDED_MIN_PAIRS = 4096;
const BANDED_MIN_EDGES = 32;

/**
 * Widens a band lookup past the pair tests' own margins, so rounding in
 * those tests can't accept a pair the lookup left out (coordinates near
 * 10⁶ mm round at about 10⁻¹⁰ mm).
 */
const BAND_LOOKUP_SLACK_MM = 1e-6;

/**
 * True if `a` and `b` overlap, or are closer than `spacing` apart.
 *
 * Same answer as `polygonsOverlap(a, b) || polygonMinDistance(a, b) <
 * spacing - FLOAT_EPSILON_MM`, without testing every edge pair: two edges
 * can only cross, or come within `spacing`, if their bounding boxes do, and
 * the distance scan stops at the first pair that is too close. On curved
 * outlines (hundreds of tessellated edges) almost every pair is skipped.
 *
 * Even skipping a pair costs a box test, and two outlines of 2,000 edges
 * each make 4 million of them. So past `BANDED_MIN_PAIRS`, each edge of `a`
 * looks up only the edges of `b` in the horizontal bands its box reaches
 * (`edgeBands`), then runs the same tests on them, in the same argument
 * order. Every pair the full scan would test is among them, so the answer
 * is the same.
 */
export function polygonsCollide(a: Polygon, b: Polygon, spacing: number): boolean {
  if (a.length === 0 || b.length === 0) return false;
  const limit = spacing - FLOAT_EPSILON_MM;
  const reach = Math.max(0, limit) + PRUNE_SLACK_MM;
  const boxesA = edgeBoxes(a);
  const boxesB = edgeBoxes(b);
  let aMinX = Infinity, aMinY = Infinity, aMaxX = -Infinity, aMaxY = -Infinity;
  let bMinX = Infinity, bMinY = Infinity, bMaxX = -Infinity, bMaxY = -Infinity;
  for (let i = 0; i < boxesA.length; i += 4) {
    aMinX = Math.min(aMinX, boxesA[i]); aMinY = Math.min(aMinY, boxesA[i + 1]);
    aMaxX = Math.max(aMaxX, boxesA[i + 2]); aMaxY = Math.max(aMaxY, boxesA[i + 3]);
  }
  for (let j = 0; j < boxesB.length; j += 4) {
    bMinX = Math.min(bMinX, boxesB[j]); bMinY = Math.min(bMinY, boxesB[j + 1]);
    bMaxX = Math.max(bMaxX, boxesB[j + 2]); bMaxY = Math.max(bMaxY, boxesB[j + 3]);
  }
  // Whole outlines too far apart to touch, contain one another, or come within spacing.
  if (aMinX - bMaxX > reach || bMinX - aMaxX > reach || aMinY - bMaxY > reach || bMinY - aMaxY > reach) return false;

  const bands = b.length >= BANDED_MIN_EDGES && a.length * b.length >= BANDED_MIN_PAIRS ? edgeBands(boxesB, bMinY, bMaxY) : null;
  // An edge spanning several bands is listed in each; `seen[j] === stamp` skips it after the first.
  const seen = bands ? new Int32Array(b.length) : null;
  let stamp = 0;

  const crosses = (ia: number, a1: Point, a2: Point, j: number): boolean => {
    const jb = j * 4;
    if (boxesA[ia] - boxesB[jb + 2] > PRUNE_SLACK_MM || boxesB[jb] - boxesA[ia + 2] > PRUNE_SLACK_MM) return false;
    if (boxesA[ia + 1] - boxesB[jb + 3] > PRUNE_SLACK_MM || boxesB[jb + 1] - boxesA[ia + 3] > PRUNE_SLACK_MM) return false;
    return segmentsIntersect(a1, a2, b[j], b[(j + 1) % b.length]);
  };
  for (let i = 0; i < a.length; i++) {
    const ia = i * 4;
    if (boxesA[ia] - bMaxX > PRUNE_SLACK_MM || bMinX - boxesA[ia + 2] > PRUNE_SLACK_MM || boxesA[ia + 1] - bMaxY > PRUNE_SLACK_MM || bMinY - boxesA[ia + 3] > PRUNE_SLACK_MM) continue;
    const a1 = a[i];
    const a2 = a[(i + 1) % a.length];
    if (!bands || !seen) {
      for (let j = 0; j < b.length; j++) if (crosses(ia, a1, a2, j)) return true;
      continue;
    }
    stamp++;
    const reachY = PRUNE_SLACK_MM + BAND_LOOKUP_SLACK_MM;
    for (let k = bandOf(bands, boxesA[ia + 1] - reachY), hi = bandOf(bands, boxesA[ia + 3] + reachY); k <= hi; k++) {
      for (let e = bands.start[k]; e < bands.start[k + 1]; e++) {
        const j = bands.edges[e];
        if (seen[j] === stamp) continue;
        seen[j] = stamp;
        if (crosses(ia, a1, a2, j)) return true;
      }
    }
  }
  if (pointInPolygon(a[0], b) || pointInPolygon(b[0], a)) return true;
  if (spacing <= 0) return false;

  const tooClose = (ia: number, a1: Point, a2: Point, j: number): boolean => {
    const jb = j * 4;
    const gx = Math.max(0, boxesA[ia] - boxesB[jb + 2], boxesB[jb] - boxesA[ia + 2]);
    const gy = Math.max(0, boxesA[ia + 1] - boxesB[jb + 3], boxesB[jb + 1] - boxesA[ia + 3]);
    if (gx * gx + gy * gy > reach * reach) return false;
    return segmentDistance(a1, a2, b[j], b[(j + 1) % b.length]) < limit;
  };
  for (let i = 0; i < a.length; i++) {
    const ia = i * 4;
    if (boxesA[ia] - bMaxX > reach || bMinX - boxesA[ia + 2] > reach || boxesA[ia + 1] - bMaxY > reach || bMinY - boxesA[ia + 3] > reach) continue;
    const a1 = a[i];
    const a2 = a[(i + 1) % a.length];
    if (!bands || !seen) {
      for (let j = 0; j < b.length; j++) if (tooClose(ia, a1, a2, j)) return true;
      continue;
    }
    stamp++;
    const reachY = reach + BAND_LOOKUP_SLACK_MM;
    for (let k = bandOf(bands, boxesA[ia + 1] - reachY), hi = bandOf(bands, boxesA[ia + 3] + reachY); k <= hi; k++) {
      for (let e = bands.start[k]; e < bands.start[k + 1]; e++) {
        const j = bands.edges[e];
        if (seen[j] === stamp) continue;
        seen[j] = stamp;
        if (tooClose(ia, a1, a2, j)) return true;
      }
    }
  }
  return false;
}

/**
 * True if `inner` lies entirely within `outer` — used for sub-nesting a
 * part inside another part's hole, where "doesn't collide" isn't enough
 * (two disjoint-but-separate shapes also don't collide); this checks actual
 * containment. No edge of `inner` may cross any edge of `outer` (which
 * would mean `inner` pokes outside at some point), and `inner` must not sit
 * entirely outside `outer` either — checked via a single point, since once
 * no edges cross, every point of `inner` is on the same side (in or out) of
 * `outer`'s boundary.
 */
export function polygonContainsPolygon(outer: Polygon, inner: Polygon): boolean {
  if (inner.length === 0) return false;
  for (let i = 0; i < outer.length; i++) {
    const a1 = outer[i];
    const a2 = outer[(i + 1) % outer.length];
    for (let j = 0; j < inner.length; j++) {
      const b1 = inner[j];
      const b2 = inner[(j + 1) % inner.length];
      if (segmentsIntersect(a1, a2, b1, b2)) return false;
    }
  }
  return pointInPolygon(inner[0], outer);
}

/**
 * Micro-joints / holding tabs (docs/PRD.md Phase 2). A cut outline that goes
 * all the way around leaves the part free the instant the laser/plasma torch
 * closes the loop — it can drop through the cutting bed's slats or drift
 * under assist-gas pressure before the operator retrieves it. Real shop
 * practice leaves a few short, deliberately UNCUT bridges around the
 * perimeter (a "tab") so the part stays tacked to the surrounding skeleton
 * until snapped free by hand after the job finishes.
 *
 * This function turns one closed outline into `tabCount` open polyline
 * segments — the cut paths — with a `tabWidthMM`-wide gap left at each tab
 * position. Tabs are spaced evenly by ARC LENGTH around the perimeter (not
 * by vertex index), so they land at genuinely even physical intervals
 * regardless of how densely a given edge run was tessellated. The DXF
 * writer draws each returned segment as its own open polyline instead of
 * one closed one; the gaps between segments are exactly where no cut path
 * exists, which is the tab.
 *
 * This only ever touches the OUTER outline, never holes — a hole's slug
 * falling free mid-cut isn't the failure mode tabs exist to prevent, and
 * tabbing every internal cutout as well would be considerably more tabs
 * than any real job wants by default. Revisit if a real workflow needs it.
 */
export function perimeterLength(polygon: Polygon): number {
  let total = 0;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    total += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return total;
}

interface PerimeterVertex {
  point: Point;
  /** Cumulative distance walked to reach this vertex, starting from polygon[0]. */
  dist: number;
}

function perimeterVertices(polygon: Polygon): { vertices: PerimeterVertex[]; total: number } {
  const vertices: PerimeterVertex[] = [];
  let acc = 0;
  for (let i = 0; i < polygon.length; i++) {
    vertices.push({ point: polygon[i], dist: acc });
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    acc += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return { vertices, total: acc };
}

/** Interpolated point at cumulative perimeter distance `dist` (wraps mod `total`). */
function pointAtPerimeterDistance(vertices: PerimeterVertex[], total: number, dist: number): Point {
  const d = ((dist % total) + total) % total;
  for (let i = 0; i < vertices.length; i++) {
    const cur = vertices[i];
    const isLast = i === vertices.length - 1;
    const next = vertices[isLast ? 0 : i + 1];
    const nextDist = isLast ? total : next.dist;
    if (d >= cur.dist && d <= nextDist) {
      const segLen = nextDist - cur.dist;
      const t = segLen === 0 ? 0 : (d - cur.dist) / segLen;
      return { x: cur.point.x + (next.point.x - cur.point.x) * t, y: cur.point.y + (next.point.y - cur.point.y) * t };
    }
  }
  return vertices[0].point;
}

/**
 * Extracts the boundary points walking forward (increasing perimeter
 * distance) from `fromDist` to `toDist`, wrapping past `total` if needed.
 * Includes interpolated endpoints plus any original vertices strictly in
 * between. Vertices are visited in two passes — those past `fromDist` in
 * their original (already perimeter-ascending) order, then those at or
 * before it — rather than one raw pass, because a single pass in original
 * index order stops being perimeter-ascending exactly at the point where
 * `fromDist` falls mid-edge; splitting there is what keeps the wraparound
 * case in true walking order instead of emitting vertices out of sequence.
 */
function extractArc(vertices: PerimeterVertex[], total: number, fromDist: number, toDist: number): Point[] {
  const from = ((fromDist % total) + total) % total;
  const to = ((toDist % total) + total) % total;
  const span = to >= from ? to - from : total - from + to;
  // A perimeter-*fraction* tolerance (this function walks arc length, not
  // mm distance between shapes), so this is deliberately its own constant
  // rather than the shared `FLOAT_EPSILON_MM` above — same "absorb float
  // noise, not a real tolerance" role, different unit.
  const arcLengthEpsilon = 1e-9;

  const ordered = [...vertices.filter((v) => v.dist > from), ...vertices.filter((v) => v.dist <= from)];
  const points: Point[] = [pointAtPerimeterDistance(vertices, total, from)];
  for (const v of ordered) {
    let rel = v.dist - from;
    if (rel < 0) rel += total;
    if (rel > arcLengthEpsilon && rel < span - arcLengthEpsilon) points.push(v.point);
  }
  points.push(pointAtPerimeterDistance(vertices, total, to));
  return points;
}

/**
 * Returns `tabCount` open polyline segments covering the outline's
 * perimeter, with a `tabWidthMM`-wide untouched gap centered at each of
 * `tabCount` evenly-spaced points. Returns `[polygon]` unchanged (the
 * caller's cue to draw it as a single closed loop, no tabs) when tabs are
 * disabled (`tabCount <= 0` or `tabWidthMM <= 0`) or would consume most of
 * the perimeter — a degenerate config shouldn't silently produce zero-length
 * or self-overlapping cut segments.
 */
export function applyTabs(polygon: Polygon, tabCount: number, tabWidthMM: number): Point[][] {
  if (tabCount <= 0 || tabWidthMM <= 0 || polygon.length < 2) return [polygon];
  const { vertices, total } = perimeterVertices(polygon);
  if (total <= 0 || tabWidthMM * tabCount >= total * 0.9) return [polygon];

  const spacing = total / tabCount;
  const halfWidth = tabWidthMM / 2;
  const gaps = Array.from({ length: tabCount }, (_, i) => {
    const center = i * spacing;
    return { start: center - halfWidth, end: center + halfWidth };
  });

  const segments: Point[][] = [];
  for (let i = 0; i < tabCount; i++) {
    const from = gaps[i].end;
    const nextGap = gaps[(i + 1) % tabCount];
    const to = i + 1 === tabCount ? nextGap.start + total : nextGap.start;
    segments.push(extractArc(vertices, total, from, to));
  }
  return segments;
}
