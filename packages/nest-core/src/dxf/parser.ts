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
 * Known limitation (flagged, not solved here): a part with an internal
 * hole is two closed loops (outer boundary + inner hole), but `Part` only
 * has a single `outline` ring — there's no hole representation yet. For
 * now every closed loop becomes its own `Part`, which is wrong for holed
 * parts. Revisit if/when `Part` grows a `holes?: Polygon[]` field.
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
import { area, boundingBox } from '../geometry/polygon';

/** Endpoints within this distance (mm) are treated as the same point when chaining segments. */
const JOIN_TOLERANCE_MM = 0.01;

/** Degenerate loops smaller than this (mm^2) are dropped as parsing noise, not real parts. */
const MIN_LOOP_AREA_MM2 = 1e-4;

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

  const parts: Part[] = closedLoops
    .filter((loop) => Math.abs(area(loop)) >= MIN_LOOP_AREA_MM2)
    .map((outline) => ({
      id: generatePartId(),
      sourceFileName,
      outline,
      bbox: boundingBox(outline),
      quantity: 1,
      rotationAllowed: [0, 90, 180, 270],
    }));

  if (parts.length === 0) {
    throw new Error(`No closed part outlines found in "${sourceFileName}"`);
  }

  return parts;
}
