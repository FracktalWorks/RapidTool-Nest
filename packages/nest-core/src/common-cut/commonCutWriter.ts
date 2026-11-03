/**
 * Common-Line Cut Decomposition for DXF and SVG writers.
 *
 * Breaks part boundaries down so that shared segments are isolated onto the
 * COMMON_CUT layer and emitted exactly once, while non-shared boundaries
 * remain on standard cut layers.
 */
import type { Point, Polygon } from '../types';
import { FLOAT_EPSILON_MM } from '../geometry/polygon';
import type { CommonCutSegment } from './commonCut';

function pointDistance(a: Point, b: Point): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/** Below this length (mm), an edge or a would-be remaining sub-segment is treated as degenerate noise, not real geometry worth keeping as its own entity. */
const DEGENERATE_LENGTH_MM = 0.1;

/** Below this length (mm), a candidate covered interval (or the gap between two covered intervals) is too small to be a real common-cut seam — collapses float-noise-sized slivers instead of emitting them as separate tiny entities. */
const MIN_SIGNIFICANT_LENGTH_MM = 0.5;

/**
 * Splits an edge (p1, p2) by subtracting any shared common cut sub-segments.
 * Returns the non-shared outer segments that still need to be cut by this part.
 */
export function subtractCommonIntervals(
  p1: Point,
  p2: Point,
  commonSegments: CommonCutSegment[],
  tolerance = 0.05,
): { start: Point; end: Point }[] {
  const edgeLen = pointDistance(p1, p2);
  if (edgeLen < DEGENERATE_LENGTH_MM) return [];

  const ux = (p2.x - p1.x) / edgeLen;
  const uy = (p2.y - p1.y) / edgeLen;

  // Find all intervals [t0, t1] along [0, edgeLen] that are covered by common cuts
  const coveredIntervals: { t0: number; t1: number }[] = [];

  for (const cs of commonSegments) {
    // Check if cs is collinear with (p1, p2)
    const distS = Math.abs((cs.start.x - p1.x) * uy - (cs.start.y - p1.y) * ux);
    const distE = Math.abs((cs.end.x - p1.x) * uy - (cs.end.y - p1.y) * ux);
    if (distS > tolerance || distE > tolerance) continue;

    // Project cs onto (p1, p2)
    const tS = (cs.start.x - p1.x) * ux + (cs.start.y - p1.y) * uy;
    const tE = (cs.end.x - p1.x) * ux + (cs.end.y - p1.y) * uy;

    const minT = Math.max(0, Math.min(tS, tE));
    const maxT = Math.min(edgeLen, Math.max(tS, tE));

    if (maxT - minT > MIN_SIGNIFICANT_LENGTH_MM) {
      coveredIntervals.push({ t0: minT, t1: maxT });
    }
  }

  if (coveredIntervals.length === 0) {
    return [{ start: p1, end: p2 }];
  }

  // Merge overlapping covered intervals
  coveredIntervals.sort((a, b) => a.t0 - b.t0);
  const merged: { t0: number; t1: number }[] = [];
  for (const iv of coveredIntervals) {
    if (merged.length === 0) {
      merged.push(iv);
    } else {
      const last = merged[merged.length - 1];
      if (iv.t0 <= last.t1 + DEGENERATE_LENGTH_MM) {
        last.t1 = Math.max(last.t1, iv.t1);
      } else {
        merged.push(iv);
      }
    }
  }

  // Invert covered intervals to find remaining uncovered sub-segments
  const remaining: { start: Point; end: Point }[] = [];
  let currentT = 0;

  for (const iv of merged) {
    if (iv.t0 > currentT + MIN_SIGNIFICANT_LENGTH_MM) {
      remaining.push({
        start: { x: p1.x + currentT * ux, y: p1.y + currentT * uy },
        end: { x: p1.x + iv.t0 * ux, y: p1.y + iv.t0 * uy },
      });
    }
    currentT = Math.max(currentT, iv.t1);
  }

  if (currentT < edgeLen - MIN_SIGNIFICANT_LENGTH_MM) {
    remaining.push({
      start: { x: p1.x + currentT * ux, y: p1.y + currentT * uy },
      end: p2,
    });
  }

  return remaining;
}

function pointsCoincide(a: Point, b: Point): boolean {
  return Math.abs(a.x - b.x) < FLOAT_EPSILON_MM && Math.abs(a.y - b.y) < FLOAT_EPSILON_MM;
}

/**
 * Decomposes a closed polygon into open non-shared outer contour polylines by removing
 * any portions that are already emitted as common-line cuts, stitching consecutive
 * still-connected fragments (along one edge, or across an unclipped vertex into the
 * next edge) into the minimum number of polylines instead of one entity per edge.
 * Every loose end that remains corresponds to a real common-cut gap.
 */
export function decomposePolygonOuterSegments(outline: Polygon, commonSegments: CommonCutSegment[]): Point[][] {
  const fragments: { start: Point; end: Point }[] = [];

  for (let i = 0; i < outline.length; i++) {
    const p1 = outline[i];
    const p2 = outline[(i + 1) % outline.length];
    fragments.push(...subtractCommonIntervals(p1, p2, commonSegments));
  }

  if (fragments.length === 0) return [];

  const polylines: Point[][] = [];
  let current: Point[] = [fragments[0].start, fragments[0].end];
  for (let i = 1; i < fragments.length; i++) {
    const frag = fragments[i];
    if (pointsCoincide(current[current.length - 1], frag.start)) {
      current.push(frag.end);
    } else {
      polylines.push(current);
      current = [frag.start, frag.end];
    }
  }
  polylines.push(current);

  // The walk above starts at outline[0], an arbitrary vertex, not necessarily a real
  // gap — if the last and first polylines join up with no gap between them, that's
  // just where the walk happened to start, so splice them back into one polyline.
  if (polylines.length >= 2) {
    const first = polylines[0];
    const last = polylines[polylines.length - 1];
    if (pointsCoincide(last[last.length - 1], first[0])) {
      polylines[0] = [...last, ...first.slice(1)];
      polylines.pop();
    }
  }

  return polylines;
}
