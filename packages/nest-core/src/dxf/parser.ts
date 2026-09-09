/**
 * DXF parser — extracts closed-loop part outlines from an uploaded DXF file.
 *
 * Uses the `dxf` npm package (pure JS, no DOM/Node-only APIs — safe for the
 * isomorphism rule in this package's CLAUDE.md) for entity parsing and
 * per-entity tessellation: it already turns ARC/CIRCLE/ELLIPSE/SPLINE and
 * bulged LWPOLYLINE/POLYLINE segments into flat point arrays, resolving
 * block INSERT transforms along the way (`Helper.toPolylines()`).
 *
 * What this file adds on top: DXF entities that are inherently closed
 * (a closed LWPOLYLINE, a full circle) map 1:1 to a part outline, but a
 * part is often drawn as several open LINE/ARC segments that only form a
 * closed profile when chained end-to-end. `chainIntoClosedLoops` does that
 * chaining by greedy endpoint matching within JOIN_TOLERANCE_MM.
 *
 * Holes: a part with an internal cutout (bolt hole, pocket) is drawn as two
 * or more nested closed loops, not one — `groupLoopsIntoParts` sorts that
 * out via containment *depth* (how many other loops a given loop sits
 * inside), the same even-odd convention CAD/SVG fill rules already use for
 * nested profiles: an even-depth loop (0, 2, 4…) is a solid boundary and
 * becomes its own `Part`; an odd-depth loop is a hole, attached to its
 * *direct* (tightest-fitting) even-depth container via `Part.holes`. This
 * also correctly handles the rarer case of a solid "island" sitting inside
 * a hole (depth 2) — it becomes its own separate `Part`, which is the
 * physically correct reading (a separate cuttable piece). Containment is
 * decided by a single representative-point test per pair (one loop's first
 * vertex against another's boundary) — correct for the overwhelming
 * majority of real shop files, where holes cleanly nest without crossing
 * their parent's boundary; a loop that self-intersects or straddles its
 * "parent" isn't handled specially.
 *
 * Units: root CLAUDE.md's mm-everywhere convention means a DXF's raw
 * coordinates need converting if the file wasn't authored in mm. The `dxf`
 * package parses `$INSUNITS` (DXF group code 70 under that header var) but
 * doesn't apply it — `Helper.toPolylines()` returns raw drawing units
 * untouched. Read it ourselves and scale every point to mm. A real
 * shop file hit this: `$INSUNITS = 1` (inches), producing "parts" reported
 * as 0.5mm-7mm when they were actually meant to be 12-180mm — silently a
 * factor of 25.4 too small, harmless-looking in a part list but expanding
 * into an invisible-versus-the-sheet nesting preview. Unitless (`0`) or a
 * missing header falls back to an implicit mm assumption (factor 1),
 * matching this project's prior behavior for files that don't say.
 */
import { Helper } from 'dxf';
import type { Part, Point, Polygon } from '../types';
import { area, boundingBox, boundingBoxMin, pointInPolygon } from '../geometry/polygon';

/** Endpoints within this distance (mm) are treated as the same point when chaining segments. */
const JOIN_TOLERANCE_MM = 0.01;

/** Degenerate loops smaller than this (mm^2) are dropped as parsing noise, not real parts. */
const MIN_LOOP_AREA_MM2 = 1e-4;

/** See `groupLoopsIntoParts`'s comment where this is used — a real mechanical part's hole count staying under this is the assumption that makes hole-vs-independent-part disambiguation safe. */
const MAX_HOLES_PER_PART = 20;

/** DXF `$INSUNITS` group-70 codes (per the DXF spec) mapped to their mm conversion factor. */
const INSUNITS_TO_MM: Record<number, number> = {
  0: 1, // unitless — assume mm, this project's existing default
  1: 25.4, // inches
  2: 304.8, // feet
  3: 1609344, // miles
  4: 1, // millimeters
  5: 10, // centimeters
  6: 1000, // meters
  7: 1000000, // kilometers
  8: 0.0000254, // microinches
  9: 0.0254, // mils
  10: 914.4, // yards
  13: 0.001, // microns
  14: 100, // decimeters
  21: 304.800609601219, // US survey feet
  22: 25.4000508001016, // US survey inches
};

function mmScaleFromInsUnits(insUnits: unknown): number {
  return typeof insUnits === 'number' && insUnits in INSUNITS_TO_MM ? INSUNITS_TO_MM[insUnits] : 1;
}

let idCounter = 0;
function generatePartId(): string {
  idCounter += 1;
  return `part-${Date.now().toString(36)}-${idCounter}-${Math.random().toString(36).slice(2, 8)}`;
}

function pointsClose(a: Point, b: Point, tolerance: number): boolean {
  return Math.abs(a.x - b.x) <= tolerance && Math.abs(a.y - b.y) <= tolerance;
}

function isClosed(points: Point[], tolerance: number): boolean {
  return points.length >= 3 && pointsClose(points[0], points[points.length - 1], tolerance);
}

/**
 * Greedily chains open point-sequences end-to-end (matching either endpoint,
 * reversing segments as needed) into closed loops. Sequences that never
 * close are dropped — an open contour isn't a valid part outline.
 */
function chainIntoClosedLoops(openSegments: Point[][], tolerance: number): Polygon[] {
  const remaining = openSegments.map((s) => s.slice());
  const loops: Polygon[] = [];

  while (remaining.length > 0) {
    let chain = remaining.shift()!;
    let extended = true;
    while (extended && !isClosed(chain, tolerance)) {
      extended = false;
      const head = chain[0];
      const tail = chain[chain.length - 1];
      for (let i = 0; i < remaining.length; i++) {
        const seg = remaining[i];
        if (pointsClose(seg[0], tail, tolerance)) {
          chain = chain.concat(seg.slice(1));
        } else if (pointsClose(seg[seg.length - 1], tail, tolerance)) {
          chain = chain.concat(seg.slice(0, -1).reverse());
        } else if (pointsClose(seg[seg.length - 1], head, tolerance)) {
          chain = seg.slice(0, -1).concat(chain);
        } else if (pointsClose(seg[0], head, tolerance)) {
          chain = seg.slice(1).reverse().concat(chain);
        } else {
          continue;
        }
        remaining.splice(i, 1);
        extended = true;
        break;
      }
    }
    if (isClosed(chain, tolerance)) {
      loops.push(chain.slice(0, -1)); // drop the duplicated closing point
    }
  }

  return loops;
}

interface LoopBbox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function loopBbox(loop: Polygon): LoopBbox {
  const min = boundingBoxMin(loop);
  const { width, height } = boundingBox(loop);
  return { minX: min.x, minY: min.y, maxX: min.x + width, maxY: min.y + height };
}

/** Necessary (not sufficient) pre-filter — a real container's bbox must enclose the candidate's. Cheap, avoids the O(vertices) `pointInPolygon` call for obviously-unrelated loop pairs. */
function bboxContains(outer: LoopBbox, inner: LoopBbox): boolean {
  return outer.minX <= inner.minX && outer.minY <= inner.minY && outer.maxX >= inner.maxX && outer.maxY >= inner.maxY;
}

/**
 * True nesting means every vertex of `inner` lies inside `outer` — a hole
 * doesn't cross its parent's boundary. Testing only one representative
 * point (e.g. `inner`'s first vertex) is not safe: a real 85-part shop file
 * (tightly-tessellated adjacent mosaic tiles, not nested) produced false
 * positives from single-point testing — one tile's first vertex happening
 * to land inside an unrelated *adjacent* tile purely by coincidence of
 * shape and proximity, collapsing 85 real parts down to 1. Testing every
 * vertex, with an early exit on the first miss, costs little in the common
 * case (an unrelated adjacent shape typically fails on an early vertex) and
 * is the actual, correct definition of containment for two simple polygons
 * that don't cross.
 */
function loopFullyInside(inner: Polygon, outer: Polygon): boolean {
  for (const v of inner) {
    if (!pointInPolygon(v, outer)) return false;
  }
  return true;
}

/**
 * Groups closed loops into `{ outline, holes }` pairs by containment depth
 * (see this file's header comment for the even-odd rule and its
 * assumptions).
 */
function groupLoopsIntoParts(loops: Polygon[]): { outline: Polygon; holes: Polygon[] }[] {
  const areas = loops.map((loop) => Math.abs(area(loop)));
  const bboxes = loops.map(loopBbox);
  const n = loops.length;

  // containers[j] = indices of loops that strictly contain loop j.
  const containers: number[][] = Array.from({ length: n }, () => []);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j || areas[i] <= areas[j]) continue;
      if (!bboxContains(bboxes[i], bboxes[j])) continue;
      if (loopFullyInside(loops[j], loops[i])) containers[j].push(i);
    }
  }

  const depth = containers.map((list) => list.length);
  const directParent: (number | null)[] = containers.map((list) => {
    if (list.length === 0) return null;
    return list.reduce((tightest, i) => (areas[i] < areas[tightest] ? i : tightest), list[0]);
  });

  const result: { outline: Polygon; holes: Polygon[] }[] = [];
  for (let i = 0; i < n; i++) {
    if (depth[i] % 2 !== 0) continue; // odd depth = a hole, attached to its parent below instead
    const holes = loops.filter((_, j) => depth[j] % 2 === 1 && directParent[j] === i);
    if (holes.length > MAX_HOLES_PER_PART) {
      // A real mechanical part (bolt holes, pockets) rarely has anywhere
      // near this many. This count is a strong signal that `loops[i]` isn't
      // actually a part boundary at all — a decorative/mosaic-pattern DXF
      // with dozens of independent tiles can carry a literal outer
      // artboard/frame rectangle that geometrically contains every tile,
      // which is exactly what a real 85-part shop file hit (collapsed to
      // 1 "part" with 84 "holes"). Back out of the merge entirely rather
      // than silently destroying 84 real, independent parts: every loop
      // involved becomes its own standalone part instead, matching this
      // project's pre-hole-detection behavior for this specific case.
      result.push({ outline: loops[i], holes: [] });
      for (const hole of holes) result.push({ outline: hole, holes: [] });
      continue;
    }
    result.push({ outline: loops[i], holes });
  }
  return result;
}

export function parseDXF(fileContents: string, sourceFileName: string): Part[] {
  let polylines: { vertices: [number, number][] }[];
  let scale: number;
  try {
    const helper = new Helper(fileContents);
    polylines = helper.toPolylines().polylines;
    scale = mmScaleFromInsUnits(helper.parsed.header?.insUnits);
  } catch (err) {
    throw new Error(
      `Failed to parse "${sourceFileName}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const closedLoops: Polygon[] = [];
  const openSegments: Point[][] = [];

  for (const { vertices } of polylines) {
    if (vertices.length < 2) continue;
    const points = vertices.map(([x, y]): Point => ({ x: x * scale, y: y * scale }));
    if (isClosed(points, JOIN_TOLERANCE_MM)) {
      closedLoops.push(points.slice(0, -1));
    } else {
      openSegments.push(points);
    }
  }

  closedLoops.push(...chainIntoClosedLoops(openSegments, JOIN_TOLERANCE_MM));

  const significantLoops = closedLoops.filter((loop) => Math.abs(area(loop)) >= MIN_LOOP_AREA_MM2);

  const parts: Part[] = groupLoopsIntoParts(significantLoops).map(({ outline, holes }) => ({
    id: generatePartId(),
    sourceFileName,
    outline,
    holes: holes.length > 0 ? holes : undefined,
    bbox: boundingBox(outline),
    quantity: 1,
    rotationAllowed: [0, 90, 180, 270],
  }));

  if (parts.length === 0) {
    throw new Error(`No closed part outlines found in "${sourceFileName}"`);
  }

  return parts;
}
