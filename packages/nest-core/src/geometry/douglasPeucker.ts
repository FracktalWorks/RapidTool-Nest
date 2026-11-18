/**
 * Douglas-Peucker polygon simplification, adapted for a CLOSED ring rather
 * than an open polyline. `Part.outline` is always closed, and naive open-
 * polyline DP (treating index 0 as a fixed anchor) would special-case
 * whichever vertex happens to be index 0 — splitting at the two
 * farthest-apart vertices instead means the simplification doesn't depend
 * on where the ring's data happened to start.
 *
 * Deliberately NOT safety-guaranteed on its own: this can cut a convex
 * bump off entirely, making the result SMALLER than the input at that
 * point (measured directly on real DXF parts — up to ~epsilon mm of real
 * material sitting outside the simplified boundary). `nfp/safeSimplify.ts`
 * is what makes this safe to use for collision/NFP purposes, by growing the
 * result back outward by `epsilon` afterward.
 */
import type { Point, Polygon } from '../types';
import { pointToSegmentDistance } from './polygon';

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Standard recursive Douglas-Peucker over an open chain (keeps both endpoints always). */
function simplifyChain(points: Point[], epsilon: number): Point[] {
  if (points.length < 3) return points;
  const first = points[0];
  const last = points[points.length - 1];
  let maxDist = -1;
  let maxIndex = -1;
  for (let i = 1; i < points.length - 1; i++) {
    const d = pointToSegmentDistance(points[i], first, last);
    if (d > maxDist) {
      maxDist = d;
      maxIndex = i;
    }
  }
  if (maxDist <= epsilon) return [first, last];
  const left = simplifyChain(points.slice(0, maxIndex + 1), epsilon);
  const right = simplifyChain(points.slice(maxIndex), epsilon);
  return [...left.slice(0, -1), ...right];
}

/** The two vertex indices farthest apart — used as the split points for simplifying a closed ring as two independent open chains. */
function farthestPairIndices(polygon: Polygon): [number, number] {
  let maxDist = -1;
  let pair: [number, number] = [0, Math.floor(polygon.length / 2)];
  for (let i = 0; i < polygon.length; i++) {
    for (let j = i + 1; j < polygon.length; j++) {
      const d = distance(polygon[i], polygon[j]);
      if (d > maxDist) {
        maxDist = d;
        pair = [i, j];
      }
    }
  }
  return pair;
}

/**
 * Simplifies a closed polygon ring, tolerating up to `epsilon` mm of
 * perpendicular deviation from the simplified chord at any removed vertex.
 * Returns the input unchanged if it's already too small a ring to simplify
 * (a triangle or smaller) or if `epsilon` is non-positive.
 */
export function simplifyPolygon(polygon: Polygon, epsilon: number): Polygon {
  if (polygon.length <= 3 || epsilon <= 0) return polygon;
  const [i, j] = farthestPairIndices(polygon);
  const [lo, hi] = i < j ? [i, j] : [j, i];
  const chainA = polygon.slice(lo, hi + 1);
  const chainB = [...polygon.slice(hi), ...polygon.slice(0, lo + 1)];
  const simplifiedA = simplifyChain(chainA, epsilon);
  const simplifiedB = simplifyChain(chainB, epsilon);
  return [...simplifiedA.slice(0, -1), ...simplifiedB.slice(0, -1)];
}
