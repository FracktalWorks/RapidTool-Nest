/**
 * NFP (no-fit-polygon) based nesting — the precision-over-speed alternative
 * to `nestBLF.ts`'s shelf packing (docs/PRD.md's v1.1 upgrade). Same
 * `NestResult` contract and rotation convention as `nestBLF`, but
 * genuinely different placement mechanics: every candidate's exact
 * reference-point feasible region is computed directly, by subtracting the
 * union of every already-placed instance's forbidden region (that
 * instance's NFP against the candidate, translated to its own placed
 * position) from the sheet-boundary rectangle. This is what lets a
 * candidate thread into a previously-placed part's own concave notch — the
 * one thing `nestBLF`'s hull-based collision structurally cannot do.
 *
 * No plug-in point exists in `nestBLF.ts` for an alternate placement
 * strategy (its shelf/column state and `runWithInstances` are tightly
 * coupled), so this is a wholly independent top-level function, not a
 * strategy swapped into that file. Both engines are meant to coexist,
 * selected by a user-facing choice — `nestBLF` stays the default.
 *
 * Hole-rescue (instances the main search couldn't place anywhere, tried
 * against the interior holes of instances it DID place) is wired in via
 * the same `holeSubNest.ts` module `nestBLF.ts` uses, unmodified — that
 * module's own placement search already works on exact, real outlines with
 * no simplification involved, so it needs no extra verification layer the
 * way the main NFP search does. Shelf-floor-sliver rescue and proactive
 * hole-backfill (relocating already-placed regular instances even when
 * nothing failed to place) are NOT included — slivers are a shelf/column
 * concept with no NFP equivalent, and backfill is a real future lever but
 * not required for this engine to be correct, so it's left out rather than
 * added speculatively. Also not included: `compactSheetPlacementsDownward`
 * — an NFP placement is already touching-tight by construction at the
 * moment it's placed, so a post-hoc "slide down" pass has nothing
 * legitimate left to close, and risks reintroducing float-edge
 * disagreements between two different placement mechanisms.
 *
 * Multi-start (Phase 2): unlike `nestBLF`, where each ordering is cheap
 * enough alone that multi-start is a flat 3x cost, every ordering pass here
 * shares ONE `NfpCache` — since every pass explores the same fixed universe
 * of `(partId, rotation)` pairs regardless of sequence, an NFP computed by
 * an earlier pass is simply reused by every later one, making 4 orderings +
 * up to 3 overflow-targeted perturbations cost far less than 7x a single
 * pass. Bounded by a wall-clock time budget (`NestNFPOptions.timeBudgetMs`,
 * default 8s — see `DEFAULT_TIME_BUDGET_MS`), not an instance-count cutoff:
 * the budget itself is the safety valve against a pathologically large job.
 */
import type { NestResult, NestSheet, Part, Placement, Point, Polygon, SheetConfig } from '../types';
import { boundingBox, boundingBoxMin, area, rotateAbout, centroid, translate, pointInPolygon, polygonsCollide, convexHull, FLOAT_EPSILON_MM } from '../geometry/polygon';
import {
  effectiveSpacing,
  buildInstanceOrderings,
  usableSheetConfig,
  spliceSubNestResultsBeforeHosts,
  instanceTemplateForPart,
  expandInstancesRaw,
  ORDERING_STRATEGIES,
  CONCAVITY_DESCENDING_ORDERING,
  type Instance,
} from '../algorithms/placementUtils';
import { subNestIntoHoles } from '../algorithms/holeSubNest';
import { simplifyOutlineSafe, nfpEpsilonForSpacing } from './safeSimplify';
import { NfpCache, type SimplifiedShape } from './nfpConstruct';
import { unionPolygons, differencePolygons } from './clipperInterop';
import { ensureClipper2ModuleLoaded } from './clipper2Interop';

interface Bbox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function outlineBbox(outline: Polygon): Bbox {
  const { width, height } = boundingBox(outline);
  const min = boundingBoxMin(outline);
  return { minX: min.x, minY: min.y, maxX: min.x + width, maxY: min.y + height };
}

interface NfpPlacedInstance {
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
}

interface NfpSheetState {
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
function getBaseSimplifiedOutline(part: Part, epsilon: number, cache: Map<string, Polygon>): Polygon {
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
function couldAffectRange(placedBbox: Bbox, reach: number, range: Bbox): boolean {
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
function bboxesOverlap(a: Bbox, b: Bbox, spacing: number): boolean {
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
function insideRegion(point: Point, region: Polygon[]): boolean {
  let vote = 0;
  for (const path of region) {
    if (pointInPolygon(point, path)) vote += area(path) >= 0 ? 1 : -1;
  }
  return vote !== 0;
}

/** Valid reference-point `(dx, dy)` range such that `translate(rotatedOutline, dx, dy)`'s bbox stays within `[0, sheetWidth] x [0, sheetHeight]` — the sheet-boundary feasible rectangle before any already-placed instance is considered. Plain interval arithmetic, not a Minkowski difference: the sheet boundary is always an axis-aligned rectangle, so this keeps Clipper's cost scoped to inter-instance NFPs only. */
function sheetBoundaryRange(rotatedOutline: Polygon, sheetWidth: number, sheetHeight: number): Bbox | null {
  const { width, height } = boundingBox(rotatedOutline);
  const min = boundingBoxMin(rotatedOutline);
  const minDx = -min.x;
  const maxDx = sheetWidth - width - min.x;
  const minDy = -min.y;
  const maxDy = sheetHeight - height - min.y;
  if (maxDx < minDx || maxDy < minDy) return null;
  return { minX: minDx, maxX: maxDx, minY: minDy, maxY: maxDy };
}

function rectPolygon(rect: Bbox): Polygon {
  return [
    { x: rect.minX, y: rect.minY },
    { x: rect.maxX, y: rect.minY },
    { x: rect.maxX, y: rect.maxY },
    { x: rect.minX, y: rect.maxY },
  ];
}

interface Fit {
  x: number;
  y: number;
  rotationDeg: number;
}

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
function verifyNoRealCollision(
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
    if (!(!candidateIsConcave && !placed.collisionIsConcave)) {
      if (!polygonsCollide(translatedHull, placed.trueHull, spacing)) continue;
    }
    const otherShape = placed.collisionIsConcave ? placed.trueOutline : placed.trueHull;
    if (polygonsCollide(translatedShape, otherShape, spacing)) return false;
  }
  return true;
}

/**
 * Tries every allowed rotation of `instance` against `state`'s already-
 * placed instances, returning the globally lowest-(y, then x) feasible
 * reference point found across all rotations, or null if none exists on
 * this sheet in any rotation. Every candidate vertex is re-verified against
 * real geometry (`verifyNoRealCollision`) before being accepted — see that
 * function's own comment for why the NFP-based search alone isn't enough.
 */
function findBestFit(
  state: NfpSheetState,
  instance: Instance,
  part: Part,
  sheet: SheetConfig,
  epsilon: number,
  baseSimplifiedCache: Map<string, Polygon>,
  nfpCache: NfpCache,
): Fit | null {
  const baseSimplified = getBaseSimplifiedOutline(part, epsilon, baseSimplifiedCache);
  const sheetWorldBbox: Bbox = { minX: 0, minY: 0, maxX: sheet.width, maxY: sheet.height };
  let best: Fit | null = null;
  // World-frame Y (not a `(dx,dy)` reference-point translation — those are
  // rotation-frame-relative and can't be compared directly across different
  // rotations' local bboxes) of the best-so-far candidate's simplified-outline
  // bbox bottom. Lets later rotations prune neighbors that provably cannot
  // produce anything at least as good as what's already been found — see
  // the per-neighbor check below.
  let bestWorldMinY: number | null = null;

  // Shared pivot (the TRUE outline's own centroid) for BOTH the simplified
  // and true-outline rotations below — rotating each about its own
  // separate centroid would offset the simplified (NFP-lookup/bbox) frame
  // from the true (verified/output) geometry by a rotation-dependent
  // amount once simplification shifts the vertex-average centroid. Not a
  // safety gap (`verifyNoRealCollision` below is unconditional regardless),
  // but a real search-accuracy one, worth closing outright.
  const pivot = centroid(instance.outline);

  for (const rotationDeg of instance.rotations) {
    const rotatedSimplified = rotateAbout(baseSimplified, rotationDeg, pivot);
    const rotatedTrueOutline = rotateAbout(instance.outline, rotationDeg, pivot);
    // Computed once per rotation, not per candidate vertex — `findBestFit`
    // can call `verifyNoRealCollision` many times per rotation (once per
    // vertex tried before one passes), and the candidate's own shape is
    // identical across all of them. Computed unconditionally, even for a
    // near-convex instance: "non-concave" only bounds AREA difference
    // (`CONCAVITY_AREA_RATIO`), not vertex count — the real fixture that
    // motivated this pre-filter (2135 true-outline vertices) is itself
    // non-concave, so skipping the hull computation here would skip the
    // exact case this exists to fix.
    const rotatedTrueHull = convexHull(rotatedTrueOutline);
    const range = sheetBoundaryRange(rotatedSimplified, sheet.width, sheet.height);
    if (!range) continue;

    const candidateShape: SimplifiedShape = { partId: instance.partId, rotationDeg, outline: rotatedSimplified };
    const { width: cw, height: ch } = boundingBox(rotatedSimplified);
    const candidateReach = Math.max(cw, ch);
    const localMinY = boundingBoxMin(rotatedSimplified).y;

    const forbiddenPaths: Polygon[] = [];
    for (const placed of state.placed) {
      const spacing = effectiveSpacing(instance.hasBendLines, placed.hasBendLines, sheet.spacing, sheet.bendClearance);
      // A neighbor whose own bbox sits entirely above
      // `bestWorldMinY + ch + spacing` cannot be reached by any candidate
      // placement at or below the best Y already found — the candidate's
      // own bbox (height `ch`) would have to extend above that neighbor's
      // bottom (minus spacing) to ever overlap it, which only happens at a
      // worse (higher) Y than `bestWorldMinY`. Skipping its NFP entirely
      // can't lose a genuinely better result, only neighbors that are
      // provably irrelevant to beating what's already been found. No
      // pruning happens until a first `best` exists (`bestWorldMinY` null).
      if (bestWorldMinY !== null && placed.bbox.minY > bestWorldMinY + ch + spacing) continue;
      if (!couldAffectRange(placed.bbox, candidateReach + spacing, sheetWorldBbox)) continue;
      const stationaryShape: SimplifiedShape = { partId: placed.partId, rotationDeg: placed.rotationDeg, outline: placed.localSimplifiedOutline };
      const nfp = nfpCache.getOrCompute(stationaryShape, candidateShape, spacing);
      for (const path of nfp) forbiddenPaths.push(translate(path, placed.dx, placed.dy));
    }

    const sheetRect = rectPolygon(range);
    const unioned = forbiddenPaths.length === 0 ? [] : unionPolygons(forbiddenPaths);
    const feasible = unioned.length === 0 ? [sheetRect] : differencePolygons([sheetRect], unioned);
    if (feasible.length === 0) continue;
    // Nothing placed yet could possibly forbid any point of the plain sheet
    // rectangle — skip the ray-casting containment check for this case
    // specifically. It matters in practice: a part sized exactly to one of
    // the sheet's own usable dimensions (e.g. a full-width panel) makes
    // `range` degenerate (zero width or height), and ray-casting
    // `pointInPolygon` is unreliable on a zero-area polygon — confirmed
    // directly, it wrongly rejected the sheet's own corner point. The real
    // safety guarantee here is `verifyNoRealCollision` below regardless.
    const skipContainmentCheck = forbiddenPaths.length === 0;

    // A piecewise-linear region's lowest-(y,then x) point is always
    // achieved at a vertex — enumerating every vertex of every path
    // (outer and hole boundaries alike) is complete, not a heuristic
    // sample. Vertices that fail the real-geometry re-check are skipped,
    // not trusted — the next vertex in sorted order is tried instead.
    const vertices = feasible.flat().slice().sort((a, b) => a.y - b.y || a.x - b.x);
    for (const v of vertices) {
      if (!skipContainmentCheck && !insideRegion(v, feasible)) continue;
      if (!verifyNoRealCollision(rotatedTrueOutline, rotatedTrueHull, instance.collisionIsConcave, instance.hasBendLines, v.x, v.y, state, sheet)) continue;
      if (!best || v.y < best.y || (v.y === best.y && v.x < best.x)) {
        best = { x: v.x, y: v.y, rotationDeg };
        bestWorldMinY = localMinY + v.y;
      }
      break;
    }
  }
  return best;
}

/** Shared construction logic for an `NfpPlacedInstance` — used both by the main search's own commit path and by the hole-rescue conversion below, so the two can never drift on what "placed" bookkeeping means. Rotates the simplified AND true outlines about the SAME pivot (the true outline's own centroid) — see `findBestFit`'s matching comment on why a shared pivot matters here. */
function buildNfpPlacedInstance(partId: string, rotationDeg: number, x: number, y: number, unrotatedTrueOutline: Polygon, baseSimplified: Polygon, hasBendLines: boolean, collisionIsConcave: boolean): NfpPlacedInstance {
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
  };
}

function commitPlacement(state: NfpSheetState, instance: Instance, fit: Fit, baseSimplified: Polygon): void {
  const placed = buildNfpPlacedInstance(instance.partId, fit.rotationDeg, fit.x, fit.y, instance.outline, baseSimplified, instance.hasBendLines, instance.collisionIsConcave);
  state.placed.push(placed);
  state.placements.push({ partId: instance.partId, x: fit.x, y: fit.y, rotationDeg: fit.rotationDeg });
}

function partFitsSheetInSomeRotation(part: Part, instance: Instance, sheet: SheetConfig, epsilon: number, baseSimplifiedCache: Map<string, Polygon>): boolean {
  const baseSimplified = getBaseSimplifiedOutline(part, epsilon, baseSimplifiedCache);
  // Pivot choice can't actually change this function's yes/no answer
  // (rotating about any pivot preserves a rigid shape's own bbox
  // width/height, only its position) — using `instance.outline`'s centroid
  // anyway, for the same reason `findBestFit` does: one consistent pivot
  // convention everywhere this file rotates a part, not a style-only
  // difference someone has to re-derive is harmless on every read.
  const pivot = centroid(instance.outline);
  return instance.rotations.some((deg) => sheetBoundaryRange(rotateAbout(baseSimplified, deg, pivot), sheet.width, sheet.height) !== null);
}

/**
 * Hole-rescue: tries whatever the main search couldn't place anywhere
 * (`unplacedInstances`, a pool shared across every sheet so a rescued
 * instance is never attempted twice) into the interior holes of instances
 * the main search DID place on this sheet — `holeSubNest.ts`'s own
 * `subNestIntoHoles`, unmodified, the exact function `nestBLF.ts` uses for
 * the same purpose. That module's placement search already works on exact,
 * real outlines (never simplified), so its output needs no extra
 * verification layer — only converting into this file's own
 * `NfpPlacedInstance` bookkeeping shape and splicing into `state` at the
 * cut-order-correct position (`spliceSubNestResultsBeforeHosts`, shared
 * with `nestBLF.ts` so both engines enforce Invariant 1's ordering
 * contract identically).
 */
function rescueIntoHoles(
  state: NfpSheetState,
  parts: Part[],
  unplacedInstances: Instance[],
  sheet: SheetConfig,
  epsilon: number,
  baseSimplifiedCache: Map<string, Polygon>,
): number {
  if (unplacedInstances.length === 0) return 0;
  const results = subNestIntoHoles(state.placements, parts, unplacedInstances, sheet);
  if (results.length === 0) return 0;

  const converted = results.map((r) => {
    const part = parts.find((p) => p.id === r.placement.partId);
    if (!part) throw new Error(`rescueIntoHoles: subNestIntoHoles returned a result for partId "${r.placement.partId}", which isn't in the parts list this nestNFP call was given — this should be unreachable.`);
    const baseSimplified = getBaseSimplifiedOutline(part, epsilon, baseSimplifiedCache);
    const placed = buildNfpPlacedInstance(r.placement.partId, r.placement.rotationDeg, r.placement.x, r.placement.y, part.outline, baseSimplified, part.bendLines !== undefined && part.bendLines.length > 0, instanceTemplateForPart(part).collisionIsConcave);
    return { placed, placement: r.placement, insertBeforeHost: r.insertBeforeHost };
  });
  spliceSubNestResultsBeforeHosts(state, converted);
  return converted.length;
}

interface NfpPassResult {
  sheetsState: NfpSheetState[];
  placedCount: number;
}

/**
 * One full placement pass over `instances` — the entire body `nestNFP` used
 * to run unconditionally exactly once; now the unit `runPass` below repeats
 * per ordering/perturbation, sharing `partsById`/`baseSimplifiedCache`/
 * `nfpCache` across every call (none of those three depend on ordering).
 */
function runOneNfpPass(
  instances: Instance[],
  parts: Part[],
  partsById: Map<string, Part>,
  usableSheet: SheetConfig,
  epsilon: number,
  baseSimplifiedCache: Map<string, Polygon>,
  nfpCache: NfpCache,
  maxSheets: number,
): NfpPassResult {
  const sheetsState: NfpSheetState[] = [];
  let placedCount = 0;
  // Instances this pass couldn't place anywhere at all — handed to
  // hole-rescue below as the only candidates it's allowed to try (same
  // shared-shrinking-pool contract `nestBLF.ts`'s own rescue pass uses).
  const unplacedInstances: Instance[] = [];

  for (const instance of instances) {
    const part = partsById.get(instance.partId);
    if (!part) {
      // Unreachable today (`instances` is always expanded from this same
      // `parts` array), but if that ever changes, an instance must still be
      // accounted for in `requested` vs `placed` — never silently dropped.
      unplacedInstances.push(instance);
      continue;
    }

    let placedOnExisting = false;
    for (const state of sheetsState) {
      const fit = findBestFit(state, instance, part, usableSheet, epsilon, baseSimplifiedCache, nfpCache);
      if (fit) {
        commitPlacement(state, instance, fit, getBaseSimplifiedOutline(part, epsilon, baseSimplifiedCache));
        placedCount++;
        placedOnExisting = true;
        break;
      }
    }
    if (placedOnExisting) continue;

    let placedOnNewSheet = false;
    if (sheetsState.length < maxSheets) {
      const newSheet: NfpSheetState = { placed: [], placements: [] };
      const fit = findBestFit(newSheet, instance, part, usableSheet, epsilon, baseSimplifiedCache, nfpCache);
      if (fit) {
        commitPlacement(newSheet, instance, fit, getBaseSimplifiedOutline(part, epsilon, baseSimplifiedCache));
        sheetsState.push(newSheet);
        placedCount++;
        placedOnNewSheet = true;
      }
    }
    if (!placedOnNewSheet) unplacedInstances.push(instance);
  }

  for (const state of sheetsState) {
    if (unplacedInstances.length === 0) break;
    placedCount += rescueIntoHoles(state, parts, unplacedInstances, usableSheet, epsilon, baseSimplifiedCache);
  }

  return { sheetsState, placedCount };
}

/** The TRUE top-Y extent actually occupied on the last (highest-index) sheet — the specific thing Sheet-2-overflow perturbations are trying to shrink, not a cross-sheet total (`nestBLF.ts`'s own multi-start tie-break sums across all sheets instead, a different question: "most compact overall," not "is the tail sheet nearly empty"). */
function lastSheetUsedHeight(sheetsState: NfpSheetState[]): number {
  if (sheetsState.length === 0) return 0;
  const last = sheetsState[sheetsState.length - 1];
  let maxY = 0;
  for (const p of last.placed) {
    const { height } = boundingBox(p.trueOutline);
    maxY = Math.max(maxY, boundingBoxMin(p.trueOutline).y + height);
  }
  return maxY;
}

/** (most placed, fewest sheets, smallest used height on the tail sheet) — same priority order as `nestBLF.ts`'s own multi-start tie-break, with the third criterion swapped for the tail-sheet-specific measure above. */
function isBetterPass(candidate: NfpPassResult, best: NfpPassResult | null): boolean {
  if (!best) return true;
  if (candidate.placedCount !== best.placedCount) return candidate.placedCount > best.placedCount;
  if (candidate.sheetsState.length !== best.sheetsState.length) return candidate.sheetsState.length < best.sheetsState.length;
  return lastSheetUsedHeight(candidate.sheetsState) < lastSheetUsedHeight(best.sheetsState);
}

/** Consumes one matching-`partId` instance per overflow placement from `ordering` (by object identity, not just partId) — correct even when a repeated-quantity part has some instances on the tail sheet and others elsewhere, since each is claimed at most once. */
function pickOverflowInstances(ordering: Instance[], overflowPlacements: Placement[]): Instance[] {
  const remaining = [...ordering];
  const picked: Instance[] = [];
  for (const placement of overflowPlacements) {
    const idx = remaining.findIndex((inst) => inst.partId === placement.partId);
    if (idx === -1) continue; // bookkeeping mismatch should be unreachable; never crash a perturbation attempt over it
    picked.push(remaining[idx]);
    remaining.splice(idx, 1);
  }
  return picked;
}

function promoteToFront(ordering: Instance[], toPromote: Instance[]): Instance[] {
  const promotedSet = new Set(toPromote);
  const rest = ordering.filter((inst) => !promotedSet.has(inst));
  return [...toPromote, ...rest];
}

function insertAfterAnchors(ordering: Instance[], toInsert: Instance[], anchorCount: number): Instance[] {
  const insertSet = new Set(toInsert);
  const anchors = ordering.slice(0, anchorCount).filter((inst) => !insertSet.has(inst));
  const restAfter = ordering.slice(anchorCount).filter((inst) => !insertSet.has(inst));
  return [...anchors, ...toInsert, ...restAfter];
}

/**
 * Builds up to 3 perturbed orderings targeting whatever landed on `best`'s
 * tail sheet — always built from the area-descending base ordering (its
 * first few elements are the natural "anchor parts" variant (b) inserts
 * after), regardless of which ordering actually produced `best`, so the
 * three variants stay directly comparable to each other. A single
 * promoted-to-front tiny part can fragment the floor (nothing left to
 * anchor a shelf against), hence three different positions rather than only
 * ever dumping overflow at index 0.
 */
function buildOverflowPerturbations(areaDescendingBase: Instance[], best: NfpPassResult): Array<{ label: string; ordering: Instance[] }> {
  if (best.sheetsState.length < 2) return [];
  const overflowPlacements = best.sheetsState[best.sheetsState.length - 1].placements;
  if (overflowPlacements.length === 0) return [];

  const overflowInstances = pickOverflowInstances(areaDescendingBase, overflowPlacements);
  if (overflowInstances.length === 0) return [];
  const largest = overflowInstances.reduce((a, b) => (b.areaValue > a.areaValue ? b : a));
  const sortedOverflowDesc = [...overflowInstances].sort((a, b) => b.areaValue - a.areaValue);

  return [
    { label: 'promote-largest-overflow', ordering: promoteToFront(areaDescendingBase, [largest]) },
    { label: 'insert-overflow-after-anchors', ordering: insertAfterAnchors(areaDescendingBase, sortedOverflowDesc, 4) },
    { label: 'promote-all-overflow', ordering: promoteToFront(areaDescendingBase, sortedOverflowDesc) },
  ];
}

/** Default wall-clock budget for `nestNFP`'s whole multi-start search (4 base orderings + up to 3 overflow perturbations). Pass #1 (area-descending) still takes ~3s cold on a real 31-part job even after Phase 1's speedup, and later passes have some cold `NfpCache` misses of their own (`bestY` pruning means no single pass explores every pair) — 8s leaves real room for orderings #2-4 plus perturbations once pass #1's cache-warming is accounted for, not just the raw per-pass cost. Configurable via `NestNFPOptions.timeBudgetMs` so tests can pass a tight budget instead of waiting out the default. */
const DEFAULT_TIME_BUDGET_MS = 8000;

export interface NestNFPPassTelemetry {
  label: string;
  elapsedMs: number;
  cacheHits: number;
  cacheMisses: number;
  placed: number;
  requested: number;
  sheets: number;
}

export interface NestNFPOptions {
  /** Wall-clock budget, in ms, for the whole multi-start search — see `DEFAULT_TIME_BUDGET_MS`. Pass #1 always runs regardless of this value (there must always be a real result); every later pass checks the deadline before starting, never mid-pass. */
  timeBudgetMs?: number;
  /** Fires once per ordering/perturbation pass actually run — purely an observability hook (benchmarking, debugging cache amortization), never consulted by `nestNFP` itself. Omit it in production call sites; every existing caller already does. */
  onPassComplete?: (telemetry: NestNFPPassTelemetry) => void;
}

/**
 * Async — unlike `nestBLF` — because `nfpConstruct.ts`'s Minkowski-sum/
 * offset calls now run through `clipper2-wasm` (`clipper2Interop.ts`),
 * whose WASM module loads asynchronously. Awaited once, here, before any of
 * this function's own (synchronous) placement logic runs; every embind
 * call made after that point is a plain, synchronous function call, so
 * nothing downstream of this await needed to change shape.
 */
export async function nestNFP(parts: Part[], sheet: SheetConfig, options?: NestNFPOptions): Promise<NestResult> {
  await ensureClipper2ModuleLoaded();
  const requested = parts.reduce((sum, p) => sum + Math.max(0, p.quantity), 0);
  if (requested === 0) {
    return { sheets: [], requested: 0, placed: 0, failureReason: 'no_solution' };
  }

  const borderGap = Math.max(0, sheet.borderGap);
  const usableSheet = usableSheetConfig(sheet);
  const maxSheets = Math.max(1, sheet.sheetCount);
  const epsilon = nfpEpsilonForSpacing(sheet.spacing);
  const deadline = Date.now() + (options?.timeBudgetMs ?? DEFAULT_TIME_BUDGET_MS);

  const partsById = new Map(parts.map((p) => [p.id, p]));
  const baseSimplifiedCache = new Map<string, Polygon>();
  // Shared across every ordering/perturbation pass below — the whole point
  // of multi-start here (unlike `nestBLF`'s, where each ordering is cheap
  // enough alone not to need this): every pass explores the same fixed
  // universe of `(partId, rotation)` pairs, so an NFP computed by an
  // earlier pass is reused by every later one instead of recomputed.
  const nfpCache = new NfpCache();

  const baseOrderingLabels = ['area-desc', 'perimeter-desc', 'max-dim-desc', 'concavity-desc'];
  const baseOrderings = [...ORDERING_STRATEGIES, CONCAVITY_DESCENDING_ORDERING].map((cmp) => expandInstancesRaw(parts).sort(cmp));

  function runPass(label: string, instances: Instance[]): NfpPassResult {
    const t0 = performance.now();
    const before = nfpCache.stats;
    const result = runOneNfpPass(instances, parts, partsById, usableSheet, epsilon, baseSimplifiedCache, nfpCache, maxSheets);
    const after = nfpCache.stats;
    options?.onPassComplete?.({
      label,
      elapsedMs: performance.now() - t0,
      cacheHits: after.hits - before.hits,
      cacheMisses: after.misses - before.misses,
      placed: result.placedCount,
      requested,
      sheets: result.sheetsState.length,
    });
    return result;
  }

  // Pass #1 always runs unconditionally, regardless of the time budget —
  // there must always be at least one real result, the same "never worse
  // than before" guarantee every perf change in this file has kept so far.
  let best = runPass(baseOrderingLabels[0], baseOrderings[0]);

  for (let i = 1; i < baseOrderings.length; i++) {
    if (Date.now() >= deadline) break;
    const pass = runPass(baseOrderingLabels[i], baseOrderings[i]);
    if (isBetterPass(pass, best)) best = pass;
  }

  // Only worth trying when the 4 fixed orderings left something spilled
  // onto a 2nd+ sheet — already-1-sheet (the common "exit early" case) has
  // nothing left for a reordering pass to usefully target; squeezing the
  // one sheet's own used height further is Phase 3's job (per-vertex
  // scoring), not a reordering lever.
  if (best.sheetsState.length > 1 && Date.now() < deadline) {
    const perturbations = buildOverflowPerturbations(baseOrderings[0], best);
    for (const { label, ordering } of perturbations) {
      if (Date.now() >= deadline) break;
      const pass = runPass(label, ordering);
      if (isBetterPass(pass, best)) best = pass;
    }
  }

  const sheets: NestSheet[] = best.sheetsState.map((state) => ({
    placements: state.placements.map((p) => ({ ...p, x: p.x + borderGap, y: p.y + borderGap })),
  }));
  const placedCount = best.placedCount;

  let failureReason: NestResult['failureReason'] = null;
  if (placedCount === 0) {
    const anyPartFits = parts.some((p) => {
      if (p.quantity <= 0) return false;
      const instance = buildInstanceOrderings([p])[0]?.[0];
      return instance ? partFitsSheetInSomeRotation(p, instance, usableSheet, epsilon, baseSimplifiedCache) : false;
    });
    failureReason = anyPartFits ? 'no_solution' : 'plate_too_small';
  }

  return { sheets, requested, placed: placedCount, failureReason };
}
