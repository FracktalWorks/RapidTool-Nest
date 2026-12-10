/**
 * Shared state of the true-shape engine: placed-instance and sheet types, bounding-box helpers, the simplified-outline cache, placed-instance construction, the true-outline collision check and the used extent.
 */
import type { Part, Placement, Point, Polygon, SheetConfig } from '../types';
import { boundingBox, boundingBoxMin, area, rotateAbout, centroid, translate, pointInPolygon, polygonsCollide, convexHull, FLOAT_EPSILON_MM, CONTACT_TOLERANCE_MM } from '../geometry/polygon';
import { effectiveSpacing, type Instance } from '../algorithms/placementUtils';
import { simplifyOutlineSafe } from './safeSimplify';
import { overlapWiderThan2 } from './clipper2Interop';
import { type AlignmentSegment, MIN_CANDIDATE_ALIGN_SEGMENT_MM, outlineAlignmentSegments } from './edgeAlign';

export interface Bbox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function offsetBbox(b: Bbox, dx: number, dy: number): Bbox {
  return { minX: b.minX + dx, minY: b.minY + dy, maxX: b.maxX + dx, maxY: b.maxY + dy };
}

export function outlineBbox(outline: Polygon): Bbox {
  const { width, height } = boundingBox(outline);
  const min = boundingBoxMin(outline);
  return { minX: min.x, minY: min.y, maxX: min.x + width, maxY: min.y + height };
}

export interface NfpPlacedInstance {
  partId: string;
  rotationDeg: number;
  /** Rotated, but NOT yet translated — this instance's own local frame, the exact shape `NfpCache` was keyed against when this instance was placed. */
  localSimplifiedOutline: Polygon;
  dx: number;
  dy: number;
  /** Placed (translated) real outline — the ground truth every new candidate is exactly re-verified against before being committed (see `verifyNoRealCollision`), and kept for e2e collision checks and hole-sub-nest reuse; never substituted for the simplified version in NFP math. */
  trueOutline: Polygon;
  /** Convex hull of `trueOutline` — lets `verifyNoRealCollision` pre-filter against a cheap hull before paying for the full true-outline check, same "hull always contains outline" discipline `nestBLF.ts` already uses. */
  trueHull: Polygon;
  /** Whether this PART (not its placement) is concave enough that its hull can't stand in for its outline in a final collision check — see `placementUtils.ts`'s `CONCAVITY_AREA_RATIO`. Precomputed once per instance, not derived from vertex count, since a high-vertex shape can still be near-convex (e.g. a finely-tessellated arc). */
  collisionIsConcave: boolean;
  /** Placed (translated) bbox of `localSimplifiedOutline` — what the bbox pre-filter below checks against. */
  bbox: Bbox;
  hasBendLines: boolean;
  /** This instance's own long straight TRUE-outline edges (world frame), precomputed once at placement time — `computeAlignedEdgeLength` reuses this for every later candidate scored against it, instead of re-extracting it from `trueOutline` on every call. */
  trueLongSegments: AlignmentSegment[];
}

export interface NfpSheetState {
  placed: NfpPlacedInstance[];
  placements: Placement[];
}

/**
 * Above this many vertices, a part's Minkowski-sum cost against its
 * neighbors starts to dominate `nestNFP`'s own runtime disproportionately —
 * profiled directly against a real 31-part job where the one outlier above
 * this threshold (2135 raw vertices, 107 after the job's own safety
 * epsilon) accounted for a large share of total Minkowski-sum time. Chosen
 * comfortably above the ~32-vertex average the same job's other 30 parts
 * land at post-simplification, so only genuine outliers get the extra
 * epsilon step below, not the common case.
 */
const NFP_VERTEX_CAP = 45;

/** Ceiling on how far `getBaseSimplifiedOutline` will adaptively grow epsilon past the job's own `nfpEpsilonForSpacing` value — stops an extreme outlier from eroding real small features into nothing just to hit `NFP_VERTEX_CAP`. Safe at any value up to this: `simplifyOutlineSafe`'s containment proof holds for any epsilon, and `verifyNoRealCollision` (always against the true, unsimplified outline) is what actually guarantees no real overlap — raising epsilon only costs placement-search coarseness for that one part, never safety. */
const NFP_MAX_ADAPTIVE_EPSILON_MM = 1.0;

/**
 * Per-part safety-simplified base outline (rotation 0), computed once and
 * reused for every rotation/instance of that part — rotating an
 * already-simplified outline is cheap and exact; re-simplifying per
 * rotation would be redundant, wasted work.
 *
 * Starts at the job's own `epsilon` (`nfpEpsilonForSpacing`, shared by every
 * part); if the result is still above `NFP_VERTEX_CAP`, doubles epsilon and
 * re-simplifies, repeating up to `NFP_MAX_ADAPTIVE_EPSILON_MM` — bounded to
 * a handful of iterations regardless of outcome, and applied per-part (only
 * the actual outlier pays the extra cost), not as a single global epsilon
 * bump that would needlessly coarsen every already-small part in the job.
 */
export function getBaseSimplifiedOutline(part: Part, epsilon: number, cache: Map<string, Polygon>): Polygon {
  const cached = cache.get(part.id);
  if (cached) return cached;
  let simplified = simplifyOutlineSafe(part.outline, epsilon);
  let stepEpsilon = epsilon > 0 ? epsilon : 0.05;
  while (simplified.length > NFP_VERTEX_CAP && stepEpsilon < NFP_MAX_ADAPTIVE_EPSILON_MM) {
    stepEpsilon = Math.min(NFP_MAX_ADAPTIVE_EPSILON_MM, stepEpsilon * 2);
    simplified = simplifyOutlineSafe(part.outline, stepEpsilon);
  }
  cache.set(part.id, simplified);
  return simplified;
}

/**
 * Safe, deliberately generous bbox pre-filter: skip fetching/unioning an
 * already-placed instance's NFP only when its bbox, inflated by the
 * candidate's own full bbox reach plus clearance, cannot possibly overlap
 * the sheet at all. Over-inclusion (checking a pair that turns out
 * irrelevant) only costs a little wasted work — under-inclusion would be a
 * real missed-overlap bug, so this inflation is intentionally generous
 * rather than tight, and this can never become an approximate/windowed
 * skip the way `nestBLF.ts`'s `SHELF_WINDOW` is.
 */
export function couldAffectRange(placedBbox: Bbox, reach: number, range: Bbox): boolean {
  return !(
    placedBbox.maxX + reach < range.minX ||
    placedBbox.minX - reach > range.maxX ||
    placedBbox.maxY + reach < range.minY ||
    placedBbox.minY - reach > range.maxY
  );
}

/**
 * Cheap bbox-vs-bbox pre-filter for `verifyNoRealCollision` — mirrors
 * `nestBLF.ts`'s `rectsOverlap`, including its `FLOAT_EPSILON_MM` margin
 * (an NFP-derived candidate vertex sits deliberately exactly on a boundary,
 * same as a shelf x-candidate does, so this can't be more optimistic than
 * `polygonsCollide`'s own tolerance without risking a skipped real
 * violation). Safe regardless of which side is a true-geometry bbox and
 * which is a superset (e.g. `placed.bbox`, the safety-simplified outline's
 * bbox): a superset bbox clearing `spacing` apart proves the real geometry
 * it contains clears too.
 */
export function bboxesOverlap(a: Bbox, b: Bbox, spacing: number): boolean {
  const margin = spacing - FLOAT_EPSILON_MM;
  return !(
    a.maxX + margin <= b.minX ||
    b.maxX + margin <= a.minX ||
    a.maxY + margin <= b.minY ||
    b.maxY + margin <= a.minY
  );
}

/**
 * Signed containment vote across every path of a region — `+1` per
 * positively-wound (outer) path a point is inside, `-1` per negatively-
 * wound (hole) path, matching the nonzero fill rule Clipper itself used to
 * produce this difference/union result. Nonzero sum = inside the region.
 * Only valid for genuine Clipper boolean-op output; `NfpCache`'s own output
 * is deliberately flattened to all-positive-wound instead (see that
 * module's header), so a forbidden-region check elsewhere in this file
 * reads it as "inside ANY path = forbidden," not via this vote.
 */
export function insideRegion(point: Point, region: Polygon[]): boolean {
  let vote = 0;
  for (const path of region) {
    if (pointInPolygon(point, path)) vote += area(path) >= 0 ? 1 : -1;
  }
  return vote !== 0;
}

/** Valid reference-point `(dx, dy)` range such that `translate(rotatedOutline, dx, dy)`'s bbox stays within `[0, sheetWidth] x [0, sheetHeight]` — the sheet-boundary feasible rectangle before any already-placed instance is considered. Plain interval arithmetic, not a Minkowski difference: the sheet boundary is always an axis-aligned rectangle, so this keeps Clipper's cost scoped to inter-instance NFPs only. */
export function sheetBoundaryRange(rotatedOutline: Polygon, sheetWidth: number, sheetHeight: number): Bbox | null {
  const { width, height } = boundingBox(rotatedOutline);
  const min = boundingBoxMin(rotatedOutline);
  const minDx = -min.x;
  const maxDx = sheetWidth - width - min.x;
  const minDy = -min.y;
  const maxDy = sheetHeight - height - min.y;
  if (maxDx < minDx || maxDy < minDy) return null;
  return { minX: minDx, maxX: maxDx, minY: minDy, maxY: maxDy };
}

export function rectPolygon(rect: Bbox): Polygon {
  return [
    { x: rect.minX, y: rect.minY },
    { x: rect.maxX, y: rect.minY },
    { x: rect.maxX, y: rect.maxY },
    { x: rect.minX, y: rect.maxY },
  ];
}

export interface Fit {
  x: number;
  y: number;
  rotationDeg: number;
}

/** How close two candidates' `usedPrimaryAfter`/`primaryMax` must be (in mm) to count as "tied" for Phase C's sort below — small enough that a real difference (even tens of mm) always wins on the primary axis alone, generous enough to absorb simplification/offset noise between two genuinely equally-compact candidates, letting `pocket-score`'s own intrusion/contact bonus decide between THOSE instead. */
export const HEIGHT_TIE_EPSILON_MM = 1;

/**
 * The real, final arbiter of safety: does translating `candidateTrueOutline`
 * (already rotated, not yet translated) by `(vx, vy)` actually keep it clear
 * of every already-placed instance's TRUE outline, at the real required
 * spacing? NFP-based vertex selection below is a geometric approximation —
 * built on safety-simplified outlines, and picking an exact boundary vertex
 * means occasionally landing on a point where ray-casting containment
 * against a DIFFERENT instance's nearly-coincident boundary is ambiguous
 * (confirmed directly: a vertex can read as "feasible" by the NFP
 * construction while the true outlines genuinely overlap at that exact
 * point). This is the same "cheap filter, then exact check" discipline
 * `nestBLF.ts` already applies everywhere (bbox pre-filter then
 * `polygonsCollide`) — here the NFP/feasible-region machinery is the cheap
 * filter, and this is the exact check no candidate skips before being
 * committed.
 */
export function verifyNoRealCollision(
  candidateTrueOutline: Polygon,
  candidateHull: Polygon,
  candidateIsConcave: boolean,
  candidateHasBendLines: boolean,
  vx: number,
  vy: number,
  state: NfpSheetState,
  sheet: SheetConfig,
): boolean {
  // Same "hull stands in for outline when near-convex" convention
  // `nestBLF.ts`'s `candidateCollides` already applies — a genuinely concave
  // shape keeps its full outline (so a neighbor can still thread into ITS
  // own notch), a near-convex one collapses to its hull for every check
  // below, including the final one, since within `CONCAVITY_AREA_RATIO` the
  // two are the same practical shape and this file's own profiling found
  // one real fixture with 2135 true-outline vertices that's otherwise
  // non-concave — checking against its hull instead is the actual fix.
  const candidateShape = candidateIsConcave ? candidateTrueOutline : candidateHull;
  const translatedShape = translate(candidateShape, vx, vy);
  const translatedHull = candidateIsConcave ? translate(candidateHull, vx, vy) : translatedShape;
  const candidateBbox = outlineBbox(translatedShape);
  for (const placed of state.placed) {
    const spacing = effectiveSpacing(candidateHasBendLines, placed.hasBendLines, sheet.spacing, sheet.bendClearance);
    // Bbox pre-filter against `placed.bbox` (the safety-simplified outline's
    // bbox, a superset of its true geometry) before paying for any polygon
    // check at all.
    if (!bboxesOverlap(candidateBbox, placed.bbox, spacing)) continue;
    // Hull-vs-hull pre-filter, skipped only when BOTH sides are already
    // hull-substituted (then it would just repeat the final check below).
    // Clearance may fall short by `CONTACT_TOLERANCE_MM`: the candidate came
    // from an NFP on a 1 µm grid, so a flush contact can land a hair close.
    const required = Math.max(0, spacing - CONTACT_TOLERANCE_MM);
    if (!(!candidateIsConcave && !placed.collisionIsConcave)) {
      if (!polygonsCollide(translatedHull, placed.trueHull, required)) continue;
    }
    const otherShape = placed.collisionIsConcave ? placed.trueOutline : placed.trueHull;
    if (!polygonsCollide(translatedShape, otherShape, required)) continue;
    // With a real clearance, touching or overlapping is a collision. At zero
    // spacing parts may touch (a shared, common-cut edge); only an overlap
    // wider than the grid tolerance somewhere is real.
    if (required > 0) return false;
    if (overlapWiderThan2(translatedShape, otherShape, CONTACT_TOLERANCE_MM)) return false;
  }
  return true;
}

/** Shared construction logic for an `NfpPlacedInstance` — used both by the main search's own commit path and by the hole-rescue conversion below, so the two can never drift on what "placed" bookkeeping means. Rotates the simplified AND true outlines about the SAME pivot (the true outline's own centroid) — see `findBestFit`'s matching comment on why a shared pivot matters here. */
export function buildNfpPlacedInstance(partId: string, rotationDeg: number, x: number, y: number, unrotatedTrueOutline: Polygon, baseSimplified: Polygon, hasBendLines: boolean, collisionIsConcave: boolean): NfpPlacedInstance {
  const pivot = centroid(unrotatedTrueOutline);
  const rotatedSimplified = rotateAbout(baseSimplified, rotationDeg, pivot);
  const rotatedTrueOutline = rotateAbout(unrotatedTrueOutline, rotationDeg, pivot);
  const trueOutline = translate(rotatedTrueOutline, x, y);
  return {
    partId,
    rotationDeg,
    localSimplifiedOutline: rotatedSimplified,
    dx: x,
    dy: y,
    trueOutline,
    trueHull: convexHull(trueOutline),
    collisionIsConcave,
    bbox: outlineBbox(translate(rotatedSimplified, x, y)),
    hasBendLines,
    trueLongSegments: outlineAlignmentSegments(trueOutline, MIN_CANDIDATE_ALIGN_SEGMENT_MM),
  };
}

export function commitPlacement(state: NfpSheetState, instance: Instance, fit: Fit, baseSimplified: Polygon): void {
  const placed = buildNfpPlacedInstance(instance.partId, fit.rotationDeg, fit.x, fit.y, instance.outline, baseSimplified, instance.hasBendLines, instance.collisionIsConcave);
  state.placed.push(placed);
  state.placements.push({ partId: instance.partId, x: fit.x, y: fit.y, rotationDeg: fit.rotationDeg });
}

export interface NfpPassResult {
  sheetsState: NfpSheetState[];
  placedCount: number;
  /** Which host placements this pass already put something into (via `packLargestIntoHostHoles` or `rescueIntoHoles`), per sheet — `backfillTopIntoHoles` must exclude these from its own host pool, see that function's own comment. */
  hostsAlreadyTouched: Map<NfpSheetState, Set<Placement>>;
  /** Whatever this pass couldn't place anywhere, even after hole-rescue — gives `compareCost`/`promoteTopOffenderMutation` a real gradient to work with while `unplacedCount` itself is stuck at a positive constant across LAHC iterations (see `PassCost.unplacedArea`'s own comment). */
  unplacedInstances: Instance[];
}

/**
 * Max extent actually occupied ALONG ONE AXIS, over the given sheets,
 * measured against each instance's TRUE (unsimplified) outline — on one
 * sheet, the "used length" a competitor reports. `axisIsWidth` picks X (for a landscape sheet's own
 * primary axis) or Y (portrait) — see `findBestFit`'s own `primaryOf`
 * comment for why this file threads that flag everywhere instead of ever
 * transforming coordinates. Deliberately `trueOutline`, not the cheaper
 * `bbox` (the SIMPLIFIED-outline bbox each `NfpPlacedInstance` already
 * carries) — found directly, not assumed: using the simplified bbox here
 * let two candidate arrangements that differ only by a safety-epsilon-sized
 * margin (e.g. the same part at two different rotations) compare as a tie,
 * or even the WRONG one winning, exactly the kind of tiny real difference
 * this cost function exists to resolve correctly (see the acceptance tests
 * this fixed).
 */
export function totalUsedExtent(sheetsState: NfpSheetState[], axisIsWidth: boolean): number {
  let max = 0;
  for (const state of sheetsState) {
    for (const p of state.placed) {
      const { width, height } = boundingBox(p.trueOutline);
      const min = boundingBoxMin(p.trueOutline);
      const extent = axisIsWidth ? min.x + width : min.y + height;
      max = Math.max(max, extent);
    }
  }
  return max;
}
