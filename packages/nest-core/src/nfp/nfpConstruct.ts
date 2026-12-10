/**
 * Pairwise NFP (no-fit-polygon) construction and caching — the layer between
 * `clipperInterop.ts`'s raw Minkowski-sum primitive and the placement search
 * (`placement.ts`) that consumes it. Two things this layer owns that the raw
 * primitive doesn't: baking the job's required spacing/clearance into the
 * result (by growing both shapes outward by half the clearance before the
 * Minkowski sum — the standard way to fold a uniform gap into an NFP), and
 * caching by shape+rotation+spacing rather than by instance, so a job with
 * repeated-quantity parts pays for one NFP per distinct shape pair, not one
 * per instance pair. Bbox-based pruning of which pairs are even worth
 * fetching is deliberately NOT this layer's job — that's a placement-search-
 * time decision (`placement.ts`), since skipping a pair here would be a
 * correctness risk (a missed real overlap), not a performance knob.
 *
 * **Safety contract, enforced here, not left to callers:** `getOrCompute`
 * can return more than one path. Clipper's own winding convention would
 * normally read an opposite-wound inner path as a HOLE — a "safe pocket"
 * to subtract from the forbidden region. Clipper's basic Minkowski-sum
 * construction (a quad-per-edge-pair union) can produce a SPURIOUS hole for
 * a concave polygon with long collinear edge runs — exactly the shape of
 * ordinary rectangular sheet-metal plates — placing a translation deep
 * inside solid, unambiguously-overlapping material into what winding alone
 * would call a "safe hole." Rather than document this as a rule every
 * caller must remember, every path returned from here is re-wound to
 * positive (CCW) before caching, so it registers as additively-forbidden
 * area under any standard polygon boolean op a caller runs on it later
 * (union, difference, point-in-polygon) — no hole ever survives this
 * module, spurious or real, and a caller can safely union several of these
 * results together with a plain nonzero-fill union without a cancelled-out
 * hole reappearing. This costs some placement opportunity in a real
 * concave-pocket case (measured on one adversarial test shape: ~121mm² of
 * over-conservative area out of the full forbidden region) in exchange for
 * never risking a real overlap.
 */
import type { Point, Polygon } from '../types';
import { area } from '../geometry/polygon';
import { offsetPolygonOutwardMiter2 as offsetPolygonOutwardMiter, minkowskiSumRaw2 as minkowskiSumRaw } from './clipper2Interop';

/** Re-winds a path to positive (CCW) area if it isn't already — see the module header's safety contract. */
function forcePositiveWinding(path: Polygon): Polygon {
  return area(path) < 0 ? [...path].reverse() : path;
}

/** A part outline already run through `safeSimplify.ts`, at one specific candidate rotation — the unit this module caches NFPs against. */
export interface SimplifiedShape {
  partId: string;
  rotationDeg: number;
  outline: Polygon;
}

/** JSON-encoded rather than manually delimited — a hand-built `partId@rotation` string breaks if a caller ever hands this a partId containing the delimiter. */
function shapeKey(s: SimplifiedShape): string {
  return JSON.stringify([s.partId, s.rotationDeg]);
}

function outlinesEqual(a: Polygon, b: Polygon): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].x !== b[i].x || a[i].y !== b[i].y) return false;
  }
  return true;
}

function negate(polygon: Polygon): Polygon {
  return polygon.map((p): Point => ({ x: -p.x, y: -p.y }));
}

function clonePaths(paths: Polygon[]): Polygon[] {
  return paths.map((path) => path.map((p): Point => ({ x: p.x, y: p.y })));
}

/** Whole quarter turns in `rotationDeg` (0-3), or null for any other angle. */
function quarterTurns(rotationDeg: number): number | null {
  const k = rotationDeg / 90;
  return Number.isInteger(k) ? ((k % 4) + 4) % 4 : null;
}

/** Rotates by `k` quarter turns about the origin — exact in floating point (swap and negate only). */
function rotateQuarter(polygon: Polygon, k: number, dx = 0, dy = 0): Polygon {
  return polygon.map((p): Point => {
    const x = p.x + dx;
    const y = p.y + dy;
    if (k === 1) return { x: -y, y: x };
    if (k === 2) return { x: -x, y: -y };
    if (k === 3) return { x: y, y: -x };
    return { x, y };
  });
}

/** `polygon` moved so its first vertex sits on the origin. */
function anchorAtFirstVertex(polygon: Polygon): Polygon {
  const { x, y } = polygon[0];
  return polygon.map((p): Point => ({ x: p.x - x, y: p.y - y }));
}

/**
 * How far two quarter-turn copies of one outline may disagree and still share
 * an NFP — far below Clipper's 1 µm grid, so a shared NFP is the one either
 * copy would have produced on its own up to that grid's rounding.
 */
const QUARTER_TURN_TOLERANCE_MM = 1e-6;

function outlinesClose(a: Polygon, b: Polygon): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (Math.abs(a[i].x - b[i].x) > QUARTER_TURN_TOLERANCE_MM || Math.abs(a[i].y - b[i].y) > QUARTER_TURN_TOLERANCE_MM) return false;
  }
  return true;
}

function computeNfp(stationary: Polygon, moving: Polygon, spacing: number): Polygon[] {
  const grownStationary = spacing > 0 ? offsetPolygonOutwardMiter(stationary, spacing / 2) : stationary;
  const grownMoving = spacing > 0 ? offsetPolygonOutwardMiter(moving, spacing / 2) : moving;
  return minkowskiSumRaw(grownStationary, grownMoving).map(forcePositiveWinding);
}

/**
 * Caches one Minkowski-sum NFP per unordered `(shape, shape, spacing)` key.
 * `NFP(moving, stationary)` is always the point-reflection through the
 * origin of `NFP(stationary, moving)` (`B ⊕ (-A) = -(A ⊕ (-B))`), so only
 * one Minkowski sum is ever computed per unordered pair, regardless of
 * which order a caller asks for first — the real payoff for a job with
 * repeated-quantity parts, where the same unordered pair is asked for many
 * times as placement proceeds.
 *
 * The cache key is `partId@rotationDeg` only, not the outline's own content
 * — so correctness depends on every caller's `partId@rotationDeg`
 * combination mapping to exactly one outline for this cache's whole
 * lifetime. `knownOutlines` enforces that as a loud failure (not silent
 * wrong-NFP corruption) if it's ever violated — e.g. a cache instance
 * accidentally reused across two jobs that simplified the same part at two
 * different epsilons. This check is a correctness safety net, not a
 * performance-critical path — it pays one `outlinesEqual` comparison per
 * `getOrCompute` call (bounded by the simplified outline's own, typically
 * small, vertex count post-Phase-4c), independent of whether the pairwise
 * NFP itself is a cache hit or miss.
 */
export class NfpCache {
  private cache = new Map<string, Polygon[]>();
  private knownOutlines = new Map<string, Polygon>();
  private hitCount = 0;
  private missCount = 0;
  /** NFPs of quarter-turn-normalised pairs — see `computeByQuarterTurn`. */
  private quarterTurnCache = new Map<string, Polygon[]>();
  /** First normalised outline seen per `partId` and relative quarter turn, to check later copies against. */
  private quarterTurnOutlines = new Map<string, Polygon>();

  private checkConsistent(shape: SimplifiedShape): void {
    const key = shapeKey(shape);
    const known = this.knownOutlines.get(key);
    if (known === undefined) {
      // Cloned, not the caller's own array reference — otherwise a caller
      // mutating that same array later would make this comparison trivially
      // match itself, defeating the one thing this check exists to catch.
      this.knownOutlines.set(key, clonePaths([shape.outline])[0]);
    } else if (!outlinesEqual(known, shape.outline)) {
      throw new Error(
        `NfpCache: partId "${shape.partId}" at rotation ${shape.rotationDeg} was given two different outlines — ` +
        'the cache key doesn\'t include outline content, so this would silently return a wrong NFP. ' +
        'Create a fresh NfpCache per job, and simplify each distinct (partId, rotation) pair exactly once.',
      );
    }
  }

  /** `NFP(stationary, moving)` at `spacing` clearance — the forbidden region for `moving`'s reference point, given `stationary` already placed at the origin of this shared coordinate frame. */
  getOrCompute(stationary: SimplifiedShape, moving: SimplifiedShape, spacing: number): Polygon[] {
    this.checkConsistent(stationary);
    this.checkConsistent(moving);

    const keyStationary = shapeKey(stationary);
    const keyMoving = shapeKey(moving);
    const swapped = keyStationary > keyMoving;
    const cacheKey = swapped
      ? JSON.stringify([keyMoving, keyStationary, spacing])
      : JSON.stringify([keyStationary, keyMoving, spacing]);

    let result = this.cache.get(cacheKey);
    if (!result) {
      this.missCount++;
      // Canonical computation order matches the cache key's order (smaller
      // shapeKey first), independent of which argument order this call used.
      const [first, second] = swapped ? [moving, stationary] : [stationary, moving];
      result = this.computeByQuarterTurn(first, second, spacing) ?? computeNfp(first.outline, second.outline, spacing);
      this.cache.set(cacheKey, result);
    } else {
      this.hitCount++;
    }
    // Always a fresh copy — a caller mutating the returned polygons must
    // never be able to corrupt what's cached for the next lookup.
    return swapped ? result.map(negate) : clonePaths(result);
  }

  /**
   * NFP(A at rA, B at rB) is NFP(A at 0, B at rB − rA) turned by rA and
   * shifted — Minkowski sums commute with rotation and translation. With
   * every rotation a whole quarter turn, a job allowing 0/90/180/270 needs a
   * quarter of the Minkowski sums, and the turn itself is exact. Each
   * outline is turned back by rA about the origin and moved to put its first
   * vertex on the origin; pairs that normalise to the same outlines share
   * one NFP. Returns null
   * (compute directly) for any other angle, or when a part's turned copies
   * don't actually match — the caller's outlines, not this cache, decide
   * what the shapes are.
   */
  private computeByQuarterTurn(first: SimplifiedShape, second: SimplifiedShape, spacing: number): Polygon[] | null {
    const turnFirst = quarterTurns(first.rotationDeg);
    const turnSecond = quarterTurns(second.rotationDeg);
    if (turnFirst === null || turnSecond === null || first.outline.length === 0 || second.outline.length === 0) return null;
    const back = (4 - turnFirst) % 4;
    const relative = (turnSecond - turnFirst + 4) % 4;
    const turnedFirst = rotateQuarter(first.outline, back);
    const turnedSecond = rotateQuarter(second.outline, back);
    const normalFirst = anchorAtFirstVertex(turnedFirst);
    const normalSecond = anchorAtFirstVertex(turnedSecond);
    if (!this.matchesQuarterTurnCopy(first.partId, 0, normalFirst) || !this.matchesQuarterTurnCopy(second.partId, relative, normalSecond)) return null;

    const key = JSON.stringify([first.partId, second.partId, relative, spacing]);
    let base = this.quarterTurnCache.get(key);
    if (!base) {
      base = computeNfp(normalFirst, normalSecond, spacing);
      this.quarterTurnCache.set(key, base);
    }
    const dx = turnedFirst[0].x - turnedSecond[0].x;
    const dy = turnedFirst[0].y - turnedSecond[0].y;
    return base.map((path) => rotateQuarter(path, turnFirst, dx, dy));
  }

  private matchesQuarterTurnCopy(partId: string, turn: number, normalised: Polygon): boolean {
    const key = JSON.stringify([partId, turn]);
    const known = this.quarterTurnOutlines.get(key);
    if (!known) {
      this.quarterTurnOutlines.set(key, normalised);
      return true;
    }
    return outlinesClose(known, normalised);
  }

  /** Number of distinct shape-pair NFPs actually computed so far — the direct measure of how much caching amortized a job's repeated-quantity instances. */
  get size(): number {
    return this.cache.size;
  }

  /** Cumulative hit/miss counts since this cache was created (or last `clear()`d) — `nestNFP`'s multi-start loop snapshots this before/after each ordering pass to report per-pass cache amortization. */
  get stats(): { hits: number; misses: number } {
    return { hits: this.hitCount, misses: this.missCount };
  }

  clear(): void {
    this.cache.clear();
    this.knownOutlines.clear();
    this.quarterTurnCache.clear();
    this.quarterTurnOutlines.clear();
    this.hitCount = 0;
    this.missCount = 0;
  }
}
