/**
 * Safety-corrected polygon simplification for NFP construction: Douglas-
 * Peucker alone (`geometry/douglasPeucker.ts`) can shrink a part below its
 * true material at convex features, which is unsafe to collide/NFP against
 * — a neighbor could then be placed close enough to the simplified boundary
 * to actually overlap the real part. Growing the simplified result back
 * outward by the same `epsilon` (via `offsetPolygonOutwardMiter`, never a
 * round join — see that function's own comment) is the fix: the result is
 * guaranteed to contain the original polygon, measured directly across real
 * DXF fixtures at zero unsafe protrusion.
 */
import type { Polygon } from '../types';
import { simplifyPolygon } from '../geometry/douglasPeucker';
import { offsetPolygonOutwardMiter } from './clipperInterop';

/**
 * How coarse a simplification is safe for a job with this much configured
 * `sheet.spacing`. Two effects both want epsilon small relative to spacing:
 * the outward-regrowth step above makes every simplified part up to
 * `epsilon` bigger than true, and two neighboring parts each grown this way
 * erode real clearance by up to `2*epsilon` combined — `spacing / 10` caps
 * that erosion at 20% of the configured gap (`2 * (spacing/10)`). The `0.2`
 * ceiling exists separately so a job with a large bend-clearance spacing
 * (e.g. 20mm) doesn't get an arbitrarily coarse epsilon that could erase
 * real small features — simplification coarseness and clearance erosion
 * are two different costs, and this formula bounds both independently.
 */
export function nfpEpsilonForSpacing(spacing: number): number {
  return Math.min(0.2, spacing / 10);
}

/**
 * Douglas-Peucker simplify, then regrow outward by the same `epsilon` — safe
 * to use in place of the true outline for NFP construction. Never use this
 * for a HOLE's own boundary: growing a hole polygon outward makes it falsely
 * appear bigger than it really is, the opposite of the safety direction
 * this function provides for an obstacle's outer outline.
 *
 * The regrowth step is skipped when DP removed nothing (`simplified.length
 * === polygon.length`) — DP only ever removes vertices, never adds any, so
 * an unchanged vertex count means every original point survived exactly,
 * with zero deviation to correct for. Paying the regrowth cost anyway would
 * inflate every already-simple shape (a plain rectangle, say) by `epsilon`
 * in every direction for no reason — still safe, just needless lost yield
 * on exactly the shapes that needed no simplification at all.
 */
export function simplifyOutlineSafe(polygon: Polygon, epsilon: number): Polygon {
  if (epsilon <= 0) return polygon;
  const simplified = simplifyPolygon(polygon, epsilon);
  if (simplified.length === polygon.length) return polygon;
  return offsetPolygonOutwardMiter(simplified, epsilon);
}
