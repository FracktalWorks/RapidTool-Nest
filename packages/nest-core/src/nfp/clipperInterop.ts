/**
 * The one file in this package that imports `clipper-lib` — isolating the
 * dependency here means its ESM/CJS interop risk (an older UMD-style
 * package, not native ESM) only has to be verified in one place, not
 * scattered across every file that touches NFP geometry. Pure JS, zero
 * transitive dependencies, no browser/Node-only globals — safe under this
 * package's isomorphism rule (see `packages/nest-core/CLAUDE.md`).
 */
import ClipperLib from 'clipper-lib';
import type { Point, Polygon } from '../types';

/** 1 unit = 1 micron — keeps real mm coordinates well inside Clipper's safe integer range for any realistic sheet size. */
export const CLIPPER_SCALE = 1000;

export function toIntPoints(polygon: Polygon, scale = CLIPPER_SCALE): InstanceType<typeof ClipperLib.IntPoint>[] {
  return polygon.map((p) => new ClipperLib.IntPoint(Math.round(p.x * scale), Math.round(p.y * scale)));
}

export function fromIntPoints(points: Array<{ X: number; Y: number }>, scale = CLIPPER_SCALE): Polygon {
  return points.map((p): Point => ({ x: p.X / scale, y: p.Y / scale }));
}

function largestByArea(paths: ReturnType<typeof ClipperLib.Clipper.MinkowskiSum>, scale: number): Polygon {
  if (paths.length === 0) return [];
  let best = paths[0];
  let bestArea = Math.abs(ClipperLib.Clipper.Area(best));
  for (const path of paths) {
    const a = Math.abs(ClipperLib.Clipper.Area(path));
    if (a > bestArea) {
      best = path;
      bestArea = a;
    }
  }
  return fromIntPoints(best, scale);
}

/**
 * Clipper's own default miter limit (2) truncates a miter join into a flat
 * bevel once the extension would exceed `2 * delta` from the vertex — fine
 * for "does the result contain the original polygon" (verified directly,
 * even at an ~11deg apex), but NOT fine for "does the result contain the
 * full delta-neighborhood around a sharp corner," which is what the
 * clearance-growth use (`nfp/nfpConstruct.ts`) actually needs: a truncated
 * bevel can under-cover a sharp convex corner by up to `delta * (1 - cos(
 * turn/2))`, silently letting two parts end up closer than the configured
 * spacing right at that corner. A much larger miter limit keeps the result
 * generous (over-coverage) instead, at the cost of a bounded, proportional
 * spike for genuinely needle-sharp corners — safe for both of this
 * function's callers, since over-coverage only costs a little conservatism,
 * never a correctness violation.
 */
const MITER_LIMIT = 20;

/**
 * Outward offset by `deltaMm`, always using a **miter** join — never
 * `jtRound`. Round-join offsetting approximates each corner with several
 * small arc segments, which reinflates vertex count on exactly the parts
 * this is meant to simplify (measured directly: it cancelled the entire
 * speed win a Douglas-Peucker simplification pass had just bought). Miter
 * keeps corners sharp (1-2 extra points per corner, not an arc's worth) and
 * stays safe: the result is guaranteed to contain the input polygon, which
 * is what makes this usable both to safely grow a simplified outline back
 * out to its original footprint, and to grow a shape outward by required
 * clearance before a Minkowski sum.
 */
export function offsetPolygonOutwardMiter(polygon: Polygon, deltaMm: number, scale = CLIPPER_SCALE): Polygon {
  if (polygon.length === 0 || deltaMm <= 0) return polygon;
  const offset = new ClipperLib.ClipperOffset(MITER_LIMIT);
  offset.AddPath(toIntPoints(polygon, scale), ClipperLib.JoinType.jtMiter, ClipperLib.EndType.etClosedPolygon);
  const solution: ReturnType<typeof ClipperLib.Clipper.MinkowskiSum> = [];
  offset.Execute(solution, deltaMm * scale);
  return largestByArea(solution, scale);
}

/**
 * Raw Minkowski sum of `stationary` and the reflection of `moving` through
 * the origin — the standard NFP identity: for a translation vector `t`,
 * `stationary` and `moving` translated by `t` overlap iff `t` lies inside
 * this result. No spacing/clearance is baked in here; `nfpConstruct.ts`
 * grows both inputs outward by half the required clearance before calling
 * this, rather than this function trying to do two different jobs at once.
 * Returns every path Clipper's union produces (possibly more than one,
 * possibly with holes) — the caller decides how to use them.
 */
export function minkowskiSumRaw(stationary: Polygon, moving: Polygon, scale = CLIPPER_SCALE): Polygon[] {
  const reflectedMoving = moving.map((p) => new ClipperLib.IntPoint(Math.round(-p.x * scale), Math.round(-p.y * scale)));
  const stationaryPath = toIntPoints(stationary, scale);
  const solution = ClipperLib.Clipper.MinkowskiSum(reflectedMoving, stationaryPath, true);
  return solution.map((path) => fromIntPoints(path, scale));
}

/**
 * Union of every input path, under `pftNonZero` fill. Safe to call with
 * `nfp/nfpConstruct.ts`'s `NfpCache` output directly — that module already
 * re-winds every path it returns to positive before caching, specifically
 * so a plain nonzero union here can never let a spurious or genuine hole
 * cancel part of the forbidden region back out (see that module's header).
 * Passing any caller's own negative-wound path defeats that guarantee —
 * this function doesn't re-check winding itself, it trusts its inputs.
 */
export function unionPolygons(paths: Polygon[], scale = CLIPPER_SCALE): Polygon[] {
  if (paths.length === 0) return [];
  const clipper = new ClipperLib.Clipper();
  clipper.AddPaths(paths.map((p) => toIntPoints(p, scale)), ClipperLib.PolyType.ptSubject, true);
  const solution: ReturnType<typeof ClipperLib.Clipper.MinkowskiSum> = [];
  clipper.Execute(ClipperLib.ClipType.ctUnion, solution, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
  return solution.map((path) => fromIntPoints(path, scale));
}

/** `subject` minus `clip`, under `pftNonZero` fill on both sides — used to carve the forbidden-region union out of the sheet-boundary rectangle, leaving the feasible region. */
export function differencePolygons(subject: Polygon[], clip: Polygon[], scale = CLIPPER_SCALE): Polygon[] {
  if (subject.length === 0) return [];
  const clipper = new ClipperLib.Clipper();
  clipper.AddPaths(subject.map((p) => toIntPoints(p, scale)), ClipperLib.PolyType.ptSubject, true);
  if (clip.length > 0) clipper.AddPaths(clip.map((p) => toIntPoints(p, scale)), ClipperLib.PolyType.ptClip, true);
  const solution: ReturnType<typeof ClipperLib.Clipper.MinkowskiSum> = [];
  clipper.Execute(ClipperLib.ClipType.ctDifference, solution, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
  return solution.map((path) => fromIntPoints(path, scale));
}
