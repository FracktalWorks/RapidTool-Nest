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
 * way the main NFP search does. Hole BACKFILL (relocating already-placed
 * *regular* instances into Sheet 1's holes even when nothing failed to
 * place — the common case rescue structurally can't help with, since a
 * sheet where everything placed fine never reaches rescue's own
 * empty-pool early-return) is also wired in, as `backfillTopIntoHoles`
 * below — applied once, to the final winning pass only, not per ordering
 * attempt (unlike `nestBLF.ts`'s own equivalent, which runs inside every
 * ordering attempt; not worth the extra cost against this engine's
 * already-tight wall-clock budget, since backfill can only ever improve
 * whatever pass already won the placedCount/sheetCount/usedHeight
 * comparison, never change which pass that is). Shelf-floor-sliver rescue
 * is NOT included — a shelf/column concept with no NFP equivalent. Also
 * not included: `compactSheetPlacementsDownward`
 * — an NFP placement is already touching-tight by construction at the
 * moment it's placed, so a post-hoc "slide down" pass has nothing
 * legitimate left to close, and risks reintroducing float-edge
 * disagreements between two different placement mechanisms.
 *
 * Multi-start (Phase 2): unlike `nestBLF`, where each ordering is cheap
 * enough alone that multi-start is a flat 3x cost, every ordering pass here
 * shares ONE `NfpCache` — since every pass explores the same fixed universe
 * of `(partId, rotation)` pairs regardless of sequence, an NFP computed by
 * an earlier pass is simply reused by every later one, making the anchor
 * pass plus a whole Time-Budgeted LAHC sequence search (see `optimizeSequence`)
 * cost far less than re-deriving every NFP from scratch each iteration.
 * Bounded by a wall-clock time budget (`NestNFPOptions.timeBudgetMs`,
 * default adaptive by instance count — see `defaultTimeBudgetMs`), not an
 * instance-count cutoff: the budget itself is the safety valve against a
 * pathologically large job.
 *
 * Concavity & contact scoring (Phase 3, `findBestFit`): the old rule —
 * lowest-(y, then x) wins, verified in that order, first safe one kept —
 * can't tell a `0°` placement sitting on the floor apart from a `180°` one
 * that tucks deep into a side-facing U-cavity at the same floor Y; nothing
 * in "lowest Y" rewards horizontal compaction or pocket intrusion. Score-
 * First, Verify-Lazy fixes this without paying for it: every rotation's own
 * feasible-region vertices within a cheap band ALONG THE PRIMARY AXIS
 * (`globalMinFeasiblePrimary` .. `+ maxRotationPrimaryExtent`, widened to
 * the largest such extent across every candidate rotation, not just the
 * one being collected — see `maxRotationPrimaryExtent`'s own comment for
 * the real regression this fixed) are collected and scored (bbox-overlap
 * "intrusion" against already-placed neighbors, contact count, primary/
 * secondary extents — all O(k) arithmetic, no polygon collision calls),
 * sorted with `usedPrimaryAfter`/`primaryMax` as the PRIMARY key in every
 * mode (see Phase C's own comment), and only THEN is
 * `verifyNoRealCollision` — the one genuinely expensive, unconditional
 * safety check — run, in that order, stopping at the first safe one. The
 * expensive call still only runs until the first success, same as before;
 * everything scoring adds is cheap bbox math on a candidate pool that's a
 * strict superset of what the old "lowest Y only" rule ever looked at (that
 * rule's own winner is always still in the pool, guaranteed by construction
 * — see `globalMinFeasiblePrimary`'s definition). "PRIMARY" is Y (portrait)
 * or X (landscape) per `sheet.width > sheet.height` — see `findBestFit`'s
 * own `primaryOf` comment for why this is a native in-coordinate-frame
 * flag, never a transform. If
 * every in-band candidate somehow fails verification (the same rare ray-
 * casting-ambiguity edge case `verifyNoRealCollision`'s own comment
 * describes), a fallback exhaustively walks every rotation's full vertex
 * list the old way — completeness (parts placed) must never regress for a
 * quality improvement, even in that edge case.
 */
import type { NestResult, NestSheet, Part, Placement, Point, Polygon, SheetConfig } from '../types';
import { boundingBox, boundingBoxMin, area, rotateAbout, centroid, translate, pointInPolygon, polygonsCollide, polygonsOverlap, convexHull, FLOAT_EPSILON_MM, CONTACT_TOLERANCE_MM } from '../geometry/polygon';
import {
  effectiveSpacing,
  buildInstanceOrderings,
  usableSheetConfig,
  spliceSubNestResultsBeforeHosts,
  instanceTemplateForPart,
  instancesFromPlacements,
  expandInstancesRaw,
  ORDERING_STRATEGIES,
  type Instance,
} from '../algorithms/placementUtils';
import { subNestIntoHoles, packInstancesIntoHost, type HostCandidate } from '../algorithms/holeSubNest';
import { simplifyOutlineSafe, nfpEpsilonForSpacing } from './safeSimplify';
import { NfpCache, type SimplifiedShape } from './nfpConstruct';
import { ensureClipper2ModuleLoaded, differencePolygons2, unionPolygons2, offsetPolygonOutwardMiter2, overlapWiderThan2 } from './clipper2Interop';
import { getCollinearOverlap } from '../common-cut/commonCut';
import { compactStrip, type CompactionItem, type CompactionShape } from './overlapCompaction';
import { fillRegion, type FillCandidate, type FillObstacle } from './containerFill';
import { remnantAreaOfBoxes, stairArea, type RemnantBox } from '../remnant/remnant';
import { OFFCUT_TIE_MM2 } from '../algorithms/resultCost';

interface Bbox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function offsetBbox(b: Bbox, dx: number, dy: number): Bbox {
  return { minX: b.minX + dx, minY: b.minY + dy, maxX: b.maxX + dx, maxY: b.maxY + dy };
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

/** Same separating-axis shape as `bboxesOverlap`/`couldAffectRange`, but asking the opposite question: could these two bboxes possibly be within `maxGap` of each other, rather than whether they already overlap. Used to pre-filter `computeAlignedEdgeLength`'s per-neighbor segment loop — a neighbor whose bbox sits further than `maxGap` away can't have an edge within alignment tolerance, regardless of how many segments it has. */
function bboxesWithinGap(a: Bbox, b: Bbox, maxGap: number): boolean {
  return !(
    a.maxX + maxGap < b.minX ||
    b.maxX + maxGap < a.minX ||
    a.maxY + maxGap < b.minY ||
    b.maxY + maxGap < a.minY
  );
}

/** A straight outline edge long enough that flush alignment against it is a genuine signal, not fillet/notch noise. */
export interface AlignmentSegment {
  a: Point;
  b: Point;
  length: number;
  dirX: number;
  dirY: number;
}

/** Below this, a candidate's own straight edge is too short to be worth checking for flush-alignment opportunities at all — matches the plan's own "length >= 30mm" bar for what counts as a real edge, not an incidental short run. */
const MIN_CANDIDATE_ALIGN_SEGMENT_MM = 30;
/** Shorter feasible-region/border edges produce too many false "alignment" hits relative to their real cutting value — a straight run has to span at least this far before it's considered as a snap target. */
const MIN_FEASIBLE_ALIGN_SEGMENT_MM = 20;
/** `|cross product of two unit directions|` below this counts as "parallel" — ~2 degrees, generous enough to absorb the same simplification/offset noise every other tolerance in this file already tolerates (`HEIGHT_TIE_EPSILON_MM`, `CONTACT_EPS_EXTRA_MM`), tight enough that a genuinely angled edge never false-positives as aligned. */
const ALIGN_PARALLEL_CROSS_TOLERANCE = 0.035;
/** How close two parallel edges' perpendicular distance must be to the pair's own `effectiveSpacing` (or `0` for a sheet border) to count as "flush" — see `getCollinearOverlap`'s own `expectedOffset` comment in `commonCut.ts`. */
const ALIGN_OFFSET_TOLERANCE_MM = 0.35;
/** Caps how many extra snap-candidate reference points Phase A injects per rotation, on top of the feasible region's own vertices — bounds Phase B's cost to a small, fixed addition regardless of how many (feasible edge, candidate edge) parallel pairs exist for a complex part. */
const SNAP_CANDIDATES_PER_ROTATION_CAP = 10;
/** Per-feasible-edge sub-cap, applied before the rotation-wide cap above — without it, a single long wall matching many candidate segments could fill every rotation-wide slot by itself, starving every OTHER feasible edge's own alignment opportunity (e.g. a different wall on a different side of the candidate) out of the pool entirely. */
const SNAP_CANDIDATES_PER_EDGE_CAP = 3;
/** Starting weight for `scoreCandidate`'s new edge-alignment term — same "needs empirical adjustment" status as this file's other score weights (see the block comment above `SCORE_ALPHA_PART_MAX_Y`). Smaller than `SCORE_DELTA_CONTACT_COUNT` (a coarse touching-or-not signal) since alignment is a finer-grained bonus on top of contact, not a replacement for it. */
const SCORE_EPSILON_EDGE_ALIGN = 1.5;

/**
 * Every long straight edge of `outline`, paired with its length and unit
 * direction — used both to generate flush-alignment snap candidates (Phase
 * A) and to score genuine edge-alignment against placed neighbors/borders
 * (`scoreCandidate`). Exported for `tests/unit/nestNFPScoring.test.ts` only, same
 * "internal heuristic, not part of the package's real contract" status as
 * `scoreCandidate` itself — not on the public `@rapidtool/nest-core` barrel.
 */
export function outlineAlignmentSegments(outline: Polygon, minLength: number): AlignmentSegment[] {
  const segments: AlignmentSegment[] = [];
  for (let i = 0; i < outline.length; i++) {
    const a = outline[i];
    const b = outline[(i + 1) % outline.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = Math.hypot(dx, dy);
    if (length < minLength) continue;
    segments.push({ a, b, length, dirX: dx / length, dirY: dy / length });
  }
  return segments;
}

function segmentsNearlyParallel(a: AlignmentSegment, b: AlignmentSegment): boolean {
  const cross = a.dirX * b.dirY - a.dirY * b.dirX;
  return Math.abs(cross) < ALIGN_PARALLEL_CROSS_TOLERANCE;
}

/**
 * Extra reference-point candidates beyond the feasible region's own
 * vertices: for every (feasible-region edge, candidate's own local edge)
 * pair that's parallel, anchors the candidate edge flush against the
 * feasible edge at each of its two ends. Not a claim this is the unique or
 * provably optimal snap point along that edge — a bounded, heuristic SOURCE
 * of extra candidates that goes through the exact same scoring/sort/
 * `verifyNoRealCollision` pipeline as every other candidate. Capped twice:
 * per-edge first (`SNAP_CANDIDATES_PER_EDGE_CAP`, so one long wall can't
 * crowd out every other edge's own alignment opportunity), then
 * rotation-wide (`SNAP_CANDIDATES_PER_ROTATION_CAP`) — both bound the work
 * to small, fixed sorts regardless of how many parallel pairs exist.
 *
 * Every generated point is explicitly checked against `range` before being
 * kept — NOT redundant with the feasible region's own vertices already
 * being within `range` by construction: a snap point is an arithmetic
 * translation, not a point Clipper itself produced, so it needs its own
 * bounds check. This matters even when the caller's `skipContainmentCheck`
 * shortcut is active (the sheet's very first instance, where ray-casting
 * containment is skipped downstream entirely) — found directly: an
 * unfiltered snap point once placed the first instance at a wildly
 * out-of-sheet position once that shortcut let it through unchecked.
 */
function generateEdgeAlignSnapPoints(
  feasible: Polygon[],
  candidateLocalSegments: AlignmentSegment[],
  primaryOf: (p: Point) => number,
  range: Bbox,
): Point[] {
  if (candidateLocalSegments.length === 0) return [];
  const feasibleEdges: AlignmentSegment[] = [];
  for (const path of feasible) feasibleEdges.push(...outlineAlignmentSegments(path, MIN_FEASIBLE_ALIGN_SEGMENT_MM));
  if (feasibleEdges.length === 0) return [];

  const inRange = (p: Point): boolean =>
    p.x >= range.minX - FLOAT_EPSILON_MM && p.x <= range.maxX + FLOAT_EPSILON_MM &&
    p.y >= range.minY - FLOAT_EPSILON_MM && p.y <= range.maxY + FLOAT_EPSILON_MM;

  const perEdgeBest: Point[] = [];
  for (const fe of feasibleEdges) {
    const edgeAnchors: Point[] = [];
    for (const cs of candidateLocalSegments) {
      if (!segmentsNearlyParallel(fe, cs)) continue;
      const anchors: Point[] = [
        { x: fe.a.x - cs.a.x, y: fe.a.y - cs.a.y },
        { x: fe.b.x - cs.a.x, y: fe.b.y - cs.a.y },
        { x: fe.a.x - cs.b.x, y: fe.a.y - cs.b.y },
        { x: fe.b.x - cs.b.x, y: fe.b.y - cs.b.y },
      ];
      for (const p of anchors) if (inRange(p)) edgeAnchors.push(p);
    }
    if (edgeAnchors.length === 0) continue;
    if (edgeAnchors.length > SNAP_CANDIDATES_PER_EDGE_CAP) {
      edgeAnchors.sort((p1, p2) => primaryOf(p1) - primaryOf(p2));
      edgeAnchors.length = SNAP_CANDIDATES_PER_EDGE_CAP;
    }
    perEdgeBest.push(...edgeAnchors);
  }
  if (perEdgeBest.length > SNAP_CANDIDATES_PER_ROTATION_CAP) {
    perEdgeBest.sort((p1, p2) => primaryOf(p1) - primaryOf(p2));
    perEdgeBest.length = SNAP_CANDIDATES_PER_ROTATION_CAP;
  }
  return perEdgeBest;
}

/**
 * Total length of `candidateSegmentsLocal` (translated to world frame by
 * `(tx, ty)`) that runs flush — parallel, at the pair's own
 * `effectiveSpacing` apart — against an already-placed neighbor's own long
 * edges, plus flush-against-border length at zero offset (a part can sit
 * directly against the usable sheet edge with no extra clearance, same
 * convention `sheetBoundaryRange` already uses). Reuses `commonCut.ts`'s
 * `getCollinearOverlap` with its `expectedOffset` param rather than
 * duplicating the projection/distance math — see that function's own
 * comment for why it generalizes cleanly to a non-zero offset.
 *
 * Exported for `tests/unit/nestNFPScoring.test.ts` only — same "internal
 * heuristic, not part of the package's real contract" status as
 * `scoreCandidate` itself.
 */
export function computeAlignedEdgeLength(
  candidateSegmentsLocal: AlignmentSegment[],
  tx: number,
  ty: number,
  candidateHasBendLines: boolean,
  placedNeighbors: NfpPlacedInstance[],
  borderSegments: AlignmentSegment[],
  baseSpacing: number,
  bendClearance: number | undefined,
  candidateWorldBbox?: Bbox,
): number {
  if (candidateSegmentsLocal.length === 0) return 0;
  let total = 0;
  for (const cs of candidateSegmentsLocal) {
    const ca: Point = { x: cs.a.x + tx, y: cs.a.y + ty };
    const cb: Point = { x: cs.b.x + tx, y: cs.b.y + ty };
    for (const border of borderSegments) {
      const overlap = getCollinearOverlap(border.a, border.b, ca, cb, ALIGN_OFFSET_TOLERANCE_MM, MIN_FEASIBLE_ALIGN_SEGMENT_MM, 0);
      if (overlap) total += overlap.length;
    }
    for (const placed of placedNeighbors) {
      const spacing = effectiveSpacing(candidateHasBendLines, placed.hasBendLines, baseSpacing, bendClearance);
      // Cheap bbox pre-filter before paying for the segment-pair loop below
      // — a neighbor whose bbox sits further than `spacing +
      // ALIGN_OFFSET_TOLERANCE_MM` away from the candidate's own bbox can't
      // possibly have an edge within alignment tolerance, regardless of how
      // many long segments it has. Real cost center on a job with many
      // already-placed instances, since this runs per scored candidate.
      if (candidateWorldBbox && !bboxesWithinGap(candidateWorldBbox, placed.bbox, spacing + ALIGN_OFFSET_TOLERANCE_MM)) continue;
      for (const ns of placed.trueLongSegments) {
        const overlap = getCollinearOverlap(ns.a, ns.b, ca, cb, ALIGN_OFFSET_TOLERANCE_MM, MIN_FEASIBLE_ALIGN_SEGMENT_MM, spacing);
        if (overlap) total += overlap.length;
      }
    }
  }
  return total;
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
 * Phase 3 scoring weights — starting points, not a derived optimum; tuned
 * against the acceptance tests (a T-part seating into a U-frame, two
 * C/L-notched parts interlocking) and the real 31-part benchmark job, the
 * same honest "needs empirical adjustment" spirit as this file's other
 * tuned constants (`NFP_VERTEX_CAP`, `nfpEpsilonForSpacing`). All five
 * terms are kept in the same (mm) unit scale specifically so these weights
 * are comparable, dimensionless multipliers rather than hiding a unit
 * mismatch — see `scoreCandidate`'s own comment on why `aabbIntrusionArea`
 * needs normalizing before it can be combined with the others at all.
 */
// `SCORE_ALPHA_PART_MAX_Y`/`SCORE_BETA_PART_MAX_X` apply to whichever axis
// `scoreCandidate`'s own `axisIsWidth` param designates PRIMARY/SECONDARY
// for this job (`nestNFP`'s own `sheet.width > sheet.height` landscape
// check) — the names are historical (every job used to treat Y as primary
// unconditionally), not a claim that ALPHA always means literal Y.
const SCORE_ALPHA_PART_MAX_Y = 0.1;
/** Smaller than `SCORE_ALPHA_PART_MAX_Y` — compaction along the SECONDARY axis is a real goal (this is the whole point of rewarding a 180° side-cavity tuck), but compaction along the PRIMARY axis (how much of the sheet's own length is used, in whichever direction this job treats as primary) stays the dominant signal via `usedPrimaryAfter`. */
const SCORE_BETA_PART_MAX_X = 0.05;
/** The main lever for concave-pocket tucking — large enough that a genuinely deep intrusion (tens of normalized mm) can outweigh a small `usedPrimaryAfter`/`primaryMax` increase, without letting it override a placement that would noticeably raise the sheet's own used extent along the primary axis. */
const SCORE_GAMMA_AABB_INTRUSION = 2.0;
/** Flat bonus per already-placed neighbor the candidate's bbox touches — rewards interlocking against MULTIPLE neighbors at once, not just whichever single pocket is deepest. */
const SCORE_DELTA_CONTACT_COUNT = 5.0;
/** Extra slack (mm) added on top of the job's own `sheet.spacing` before two bboxes count as "touching" for `contactCount` — a plain `0` gap would miss the common case where a real placement sits at exactly the configured clearance, which is already "touching" in every practical sense for this domain. */
const CONTACT_EPS_EXTRA_MM = 0.5;
/**
 * Found via a real multi-instance job (5x `Top_Plate`, 25 total instances):
 * a part with its own bbox-filling hollow/concave region can have its AABB
 * graze another placed neighbor's AABB by a tiny sliver — a corner chamfer,
 * a thin notch edge — well under any genuine "tucked into a pocket" amount,
 * yet `SCORE_GAMMA_AABB_INTRUSION` still rewarded it as if it were. Since
 * nothing else in `scoreCandidate` checks "is this candidate actually
 * resting on something" (only real-collision safety is checked later, by
 * `verifyNoRealCollision`), that false reward could out-score a position
 * genuinely sitting on the sheet floor or another part, landing the winner
 * floating with a large, real empty Y-gap beneath it. Gating out anything
 * below this fraction of the CANDIDATE's own area means only an intrusion
 * large enough to plausibly be genuine pocket-tucking (not an incidental
 * graze) can ever earn the bonus — `SCORE_ALPHA_PART_MAX_Y`/
 * `usedPrimaryAfter` are then free to dominate for every ordinary,
 * non-concave placement, which is what makes gravity (along whichever axis
 * is primary) win by default.
 */
const INTRUSION_MIN_AREA_FRACTION = 0.05;

/** How close two candidates' `usedPrimaryAfter`/`primaryMax` must be (in mm) to count as "tied" for Phase C's sort below — small enough that a real difference (even tens of mm) always wins on the primary axis alone, generous enough to absorb simplification/offset noise between two genuinely equally-compact candidates, letting `pocket-score`'s own intrusion/contact bonus decide between THOSE instead. */
const HEIGHT_TIE_EPSILON_MM = 1;

/**
 * Cheap O(k) score for one already-feasible, NOT yet real-geometry-verified
 * candidate — lower is better, see the file header's Phase 3 note for the
 * formula's rationale. `candidateWorldBbox` is the candidate's own
 * SIMPLIFIED-outline bbox (the same representation `NfpPlacedInstance.bbox`
 * already uses for every placed neighbor) — this is a heuristic ranking
 * signal, not a safety check, so the small conservatism from using the
 * safety-grown outline instead of the true one doesn't matter here the way
 * it does in `verifyNoRealCollision`.
 *
 * Exported for `tests/unit/nestNFPScoring.test.ts` only — a direct, isolated unit
 * test of `INTRUSION_MIN_AREA_FRACTION`'s gating arithmetic, since the
 * floating-part bug it fixes depends on exact candidate-pool/band
 * interactions that are impractical to force deterministically through the
 * full `nestNFP()` entry point. Not on the public `@rapidtool/nest-core`
 * barrel (`index.ts`) — internal scoring heuristic, not part of the
 * package's real contract.
 *
 * `axisIsWidth` (from `nestNFP`'s own `sheet.width > sheet.height` check,
 * threaded all the way down here) picks which of the candidate's own
 * bbox extents counts as PRIMARY (the compactness direction this whole
 * job is trying to minimize — height for a portrait sheet, width for a
 * landscape one) versus SECONDARY — the native, no-coordinate-transform
 * way of making a landscape sheet pack along its own long axis instead of
 * its short one, see the file header's own note on why this exists.
 */
export function scoreCandidate(candidateWorldBbox: Bbox, state: NfpSheetState, currentUsedPrimary: number, normalizer: number, spacing: number, axisIsWidth: boolean, alignedEdgeLength = 0): number {
  const primaryMax = axisIsWidth ? candidateWorldBbox.maxX : candidateWorldBbox.maxY;
  const secondaryMax = axisIsWidth ? candidateWorldBbox.maxY : candidateWorldBbox.maxX;
  const usedPrimaryAfter = Math.max(currentUsedPrimary, primaryMax);
  let aabbIntrusionArea = 0;
  let contactCount = 0;
  const contactEps = spacing + CONTACT_EPS_EXTRA_MM;
  for (const placed of state.placed) {
    // Intrusion/contact are measured over the FULL 2D overlap regardless of
    // which axis is primary — concavity/interlocking is a genuinely 2D
    // phenomenon, not an axis-specific one.
    const ox = Math.max(0, Math.min(candidateWorldBbox.maxX, placed.bbox.maxX) - Math.max(candidateWorldBbox.minX, placed.bbox.minX));
    const oy = Math.max(0, Math.min(candidateWorldBbox.maxY, placed.bbox.maxY) - Math.max(candidateWorldBbox.minY, placed.bbox.minY));
    if (ox > 0 && oy > 0) aabbIntrusionArea += ox * oy;
    const xGap = Math.max(candidateWorldBbox.minX - placed.bbox.maxX, placed.bbox.minX - candidateWorldBbox.maxX);
    const yGap = Math.max(candidateWorldBbox.minY - placed.bbox.maxY, placed.bbox.minY - candidateWorldBbox.maxY);
    if (xGap <= contactEps && yGap <= contactEps) contactCount++;
  }
  // `normalizer` is always `sqrt(candidate's own areaValue)` (see this
  // function's only call site) — reconstructing the area here keeps the
  // gate self-contained without adding a parameter only this check needs.
  const candidateAreaValue = normalizer * normalizer;
  if (aabbIntrusionArea < INTRUSION_MIN_AREA_FRACTION * candidateAreaValue) aabbIntrusionArea = 0;
  const normalizedIntrusion = aabbIntrusionArea / normalizer;
  const normalizedAlignedEdgeLength = alignedEdgeLength / normalizer;
  return usedPrimaryAfter
    + SCORE_ALPHA_PART_MAX_Y * primaryMax
    + SCORE_BETA_PART_MAX_X * secondaryMax
    - SCORE_GAMMA_AABB_INTRUSION * normalizedIntrusion
    - SCORE_DELTA_CONTACT_COUNT * contactCount
    - SCORE_EPSILON_EDGE_ALIGN * normalizedAlignedEdgeLength;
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

/** Everything `findBestFit`'s first (per-rotation) pass needs to retain for the second (merge/score) pass, without recomputing any of it. */
interface RotationCandidateSet {
  rotationDeg: number;
  rotatedSimplified: Polygon;
  rotatedTrueOutline: Polygon;
  rotatedTrueHull: Polygon;
  /** Converts a feasible-region vertex's `(dx,dy)` translation into world-frame PRIMARY coordinate: `localMinOffset + (axisIsWidth ? v.x : v.y)`. */
  localMinOffset: number;
  feasible: Polygon[];
  skipContainmentCheck: boolean;
  /** Every feasible-region vertex, sorted by `(primary, then secondary)` — unfiltered; the band filter is applied in the merge pass below, once every rotation's own minimum is known. */
  vertices: Point[];
  /** This rotation's own cheapest CONTAINMENT-passed (NOT YET real-collision-verified) world-frame PRIMARY coordinate — cheap, since it only costs a ray-cast, not a full polygon collision check. */
  localMinPrimary: number;
  /** This rotation's own long straight TRUE-outline edges, in the same rotated-but-untranslated local frame `vertices`' translations apply to — `computeAlignedEdgeLength` translates these by each scored candidate's own `(v.x, v.y)` rather than re-rotating the true outline per candidate. */
  candidateTrueSegments: AlignmentSegment[];
}

/**
 * Tries every allowed rotation of `instance` against `state`'s already-
 * placed instances. Score-First, Verify-Lazy (see the file header's Phase 3
 * note): collects every rotation's feasible-region vertices that fall
 * within a cheap band ALONG THE PRIMARY AXIS (`axisIsWidth`: X for a
 * landscape sheet, Y for portrait — `nestNFP`'s own
 * `sheet.width > sheet.height` check), scores all of them, and only then
 * runs the expensive `verifyNoRealCollision` check, in score order,
 * stopping at the first safe one. Falls back to the old exhaustive
 * lowest-(primary, then secondary)-first walk if every in-band candidate
 * fails verification, so this can never place fewer parts than the
 * pre-Phase-3 version did.
 */
function findBestFit(
  state: NfpSheetState,
  instance: Instance,
  part: Part,
  sheet: SheetConfig,
  epsilon: number,
  baseSimplifiedCache: Map<string, Polygon>,
  nfpCache: NfpCache,
  usePocketScoring: boolean,
  axisIsWidth: boolean,
  /**
   * Ranks the candidates by the offcut a position leaves (given its true
   * world bounding box) right after the used length — ahead of the lowest
   * spot, which can lie further out. For moving a part on a finished sheet.
   */
  preferBy?: (trueBox: Bbox) => OffcutCost,
): Fit | null {
  const baseSimplified = getBaseSimplifiedOutline(part, epsilon, baseSimplifiedCache);
  const sheetWorldBbox: Bbox = { minX: 0, minY: 0, maxX: sheet.width, maxY: sheet.height };
  // Picks which of a vertex's/bbox's two coordinates is the PRIMARY
  // compactness axis for this whole job — `nestNFP`'s own
  // `sheet.width > sheet.height` landscape check, passed down unchanged.
  // Every decision below that used to hardcode Y (the old, portrait-only
  // design) now goes through these two tiny accessors instead, so a
  // landscape sheet packs along its own long axis natively, with no
  // coordinate transform and no touching of any part's own `rotationDeg`.
  const primaryOf = (p: Point): number => (axisIsWidth ? p.x : p.y);
  const secondaryOf = (p: Point): number => (axisIsWidth ? p.y : p.x);

  // Shared pivot (the TRUE outline's own centroid) for BOTH the simplified
  // and true-outline rotations below — rotating each about its own
  // separate centroid would offset the simplified (NFP-lookup/bbox) frame
  // from the true (verified/output) geometry by a rotation-dependent
  // amount once simplification shifts the vertex-average centroid. Not a
  // safety gap (`verifyNoRealCollision` below is unconditional regardless),
  // but a real search-accuracy one, worth closing outright.
  const pivot = centroid(instance.outline);

  // The 4 usable-sheet-boundary edges, world frame — a candidate can sit
  // flush against these at zero extra clearance (same convention
  // `sheetBoundaryRange` already uses), unlike a real neighbor edge which
  // needs `effectiveSpacing` between it and the candidate. Independent of
  // rotation, computed once per `findBestFit` call.
  const usableBorderSegments: AlignmentSegment[] = [
    { a: { x: 0, y: 0 }, b: { x: sheet.width, y: 0 }, length: sheet.width, dirX: 1, dirY: 0 },
    { a: { x: sheet.width, y: 0 }, b: { x: sheet.width, y: sheet.height }, length: sheet.height, dirX: 0, dirY: 1 },
    { a: { x: sheet.width, y: sheet.height }, b: { x: 0, y: sheet.height }, length: sheet.width, dirX: -1, dirY: 0 },
    { a: { x: 0, y: sheet.height }, b: { x: 0, y: 0 }, length: sheet.height, dirX: 0, dirY: -1 },
  ].filter((s) => s.length >= MIN_FEASIBLE_ALIGN_SEGMENT_MM);

  // Precompute every candidate rotation's own bbox extent ALONG THE PRIMARY
  // AXIS upfront — cheap (bbox arithmetic only, no NFP/forbidden-region
  // work yet) — so the neighbor-pruning window below can use the LARGEST
  // such extent across every rotation this instance might use, not
  // whichever rotation's own (often much smaller) extent happens to be
  // active when it's processed. Found via a real regression: a short/wide
  // rotation (e.g. a 603x120mm strip lying flat) processed AFTER a
  // tall/narrow one (which can set a much lower `runningBandFloor`, since
  // it reaches the floor through a narrow gap) got an insufficiently
  // generous prune window for its OWN neighbor search — using its own
  // small extent instead of the instance's largest — silently excluding a
  // real neighbor constraint and losing its true best (most compact)
  // candidate, letting the tall rotation win purely because its floor
  // contact happened to be a few mm lower, even though it raised the
  // sheet's own used extent by hundreds of mm. Using the max extent across
  // all rotations is conservative (can only WIDEN the window, never narrow
  // it below what any single rotation needed), so this can only improve
  // candidate discovery, never regress a correctness guarantee.
  const maxRotationPrimaryExtent = Math.max(
    ...instance.rotations.map((deg) => {
      const bb = boundingBox(rotateAbout(baseSimplified, deg, pivot));
      return axisIsWidth ? bb.width : bb.height;
    }),
  );

  // Phase A — one pass per rotation: compute its feasible region and its
  // own cheap (unverified) local minimum ALONG THE PRIMARY AXIS.
  // `runningBandFloor` is a deliberately GENEROUS, continuously-tightening
  // NFP-fetch prune bound — not an exact "best so far" the way the
  // pre-Phase-3 version had, since nothing is accepted yet at this point to
  // prune precisely against (that only happens in Phase C, after every
  // rotation's region is already built). A neighbor whose bbox sits
  // entirely beyond `runningBandFloor + 2*maxRotationPrimaryExtent +
  // spacing` (along the primary axis) cannot be reached by ANY candidate
  // within ANY rotation's own eventual band (`runningBandFloor` ..
  // `runningBandFloor + maxRotationPrimaryExtent`, a deliberately generous
  // superset of every individual rotation's own narrower band), so
  // skipping its NFP here can't exclude anything Phase B would otherwise
  // have kept.
  const rotationSets: RotationCandidateSet[] = [];
  let runningBandFloor: number | null = null;

  for (const rotationDeg of instance.rotations) {
    const rotatedSimplified = rotateAbout(baseSimplified, rotationDeg, pivot);
    const rotatedTrueOutline = rotateAbout(instance.outline, rotationDeg, pivot);
    // Computed unconditionally, even for a near-convex instance:
    // "non-concave" only bounds AREA difference (`CONCAVITY_AREA_RATIO`),
    // not vertex count — the real fixture that motivated this pre-filter
    // (2135 true-outline vertices) is itself non-concave, so skipping the
    // hull computation here would skip the exact case this exists to fix.
    const rotatedTrueHull = convexHull(rotatedTrueOutline);
    const range = sheetBoundaryRange(rotatedSimplified, sheet.width, sheet.height);
    if (!range) continue;

    // Candidate's own long straight edges in this rotation, local (not yet
    // translated) frame — the SIMPLIFIED version feeds snap-point generation
    // below (same frame `feasible`'s own geometry is expressed in), the TRUE
    // version feeds `computeAlignedEdgeLength`'s real-geometry scoring later.
    const candidateLocalSegments = outlineAlignmentSegments(rotatedSimplified, MIN_CANDIDATE_ALIGN_SEGMENT_MM);
    const candidateTrueSegments = outlineAlignmentSegments(rotatedTrueOutline, MIN_CANDIDATE_ALIGN_SEGMENT_MM);

    const candidateShape: SimplifiedShape = { partId: instance.partId, rotationDeg, outline: rotatedSimplified };
    const { width: cw, height: ch } = boundingBox(rotatedSimplified);
    const candidateReach = Math.max(cw, ch);
    const rotatedMin = boundingBoxMin(rotatedSimplified);
    const localMinOffset = axisIsWidth ? rotatedMin.x : rotatedMin.y;

    const forbiddenPaths: Polygon[] = [];
    for (const placed of state.placed) {
      const spacing = effectiveSpacing(instance.hasBendLines, placed.hasBendLines, sheet.spacing, sheet.bendClearance);
      const placedMinPrimary = axisIsWidth ? placed.bbox.minX : placed.bbox.minY;
      if (runningBandFloor !== null && placedMinPrimary > runningBandFloor + 2 * maxRotationPrimaryExtent + spacing) continue;
      if (!couldAffectRange(placed.bbox, candidateReach + spacing, sheetWorldBbox)) continue;
      const stationaryShape: SimplifiedShape = { partId: placed.partId, rotationDeg: placed.rotationDeg, outline: placed.localSimplifiedOutline };
      const nfp = nfpCache.getOrCompute(stationaryShape, candidateShape, spacing);
      for (const path of nfp) {
        const translatedPath = translate(path, placed.dx, placed.dy);
        // `differencePolygons2([sheetRect], forbiddenPaths)` below only ever
        // subtracts FROM `range`'s own rectangle — any forbidden-region path
        // whose bbox doesn't even touch `range` can't change that
        // subtraction's result, so there's no reason to pay for it in that
        // call below. Provably safe, not just a generous heuristic: a clip
        // path entirely disjoint from the subject rectangle changes nothing
        // about a set difference.
        const pathBbox = outlineBbox(translatedPath);
        if (pathBbox.maxX < range.minX || pathBbox.minX > range.maxX || pathBbox.maxY < range.minY || pathBbox.minY > range.maxY) continue;
        forbiddenPaths.push(translatedPath);
      }
    }

    const sheetRect = rectPolygon(range);
    // Deliberately NOT `differencePolygons2(sheetRect, unionPolygons2(forbiddenPaths))`
    // — see `differencePolygons2`'s own comment in `clipper2Interop.ts` for
    // why a pre-union pass can seal an enclosed feasible pocket shut.
    // `Difference64`'s `NonZero` fill already computes the union-with-holes
    // of the raw paths in one pass, so any enclosed pocket (winding 0 across
    // every individual NFP) is correctly preserved as feasible.
    const feasible = forbiddenPaths.length === 0 ? [sheetRect] : differencePolygons2([sheetRect], forbiddenPaths);
    if (feasible.length === 0) continue;
    // Nothing placed yet could possibly forbid any point of the plain sheet
    // rectangle — skip the ray-casting containment check for this case
    // specifically. It matters in practice: a part sized exactly to one of
    // the sheet's own usable dimensions (e.g. a full-width panel) makes
    // `range` degenerate (zero width or height), and ray-casting
    // `pointInPolygon` is unreliable on a zero-area polygon — confirmed
    // directly, it wrongly rejected the sheet's own corner point. The real
    // safety guarantee here is `verifyNoRealCollision` regardless.
    const skipContainmentCheck = forbiddenPaths.length === 0;

    // A piecewise-linear region's lowest-(primary, then secondary) point is
    // always achieved at a vertex — enumerating every vertex of every path
    // (outer and hole boundaries alike) is complete, not a heuristic sample,
    // for COMPACTNESS alone. The snap points below are a SEPARATE addition,
    // for a different goal: a flush edge-alignment opportunity can sit
    // anywhere along a long straight run between two such vertices, not just
    // at its ends — see `generateEdgeAlignSnapPoints`'s own comment.
    const edgeAlignSnapPoints = generateEdgeAlignSnapPoints(feasible, candidateLocalSegments, primaryOf, range);
    const vertices = [...feasible.flat(), ...edgeAlignSnapPoints].sort((a, b) => primaryOf(a) - primaryOf(b) || secondaryOf(a) - secondaryOf(b));
    let localMinPrimary: number | null = null;
    for (const v of vertices) {
      if (!skipContainmentCheck && !insideRegion(v, feasible)) continue;
      localMinPrimary = localMinOffset + primaryOf(v);
      break;
    }
    if (localMinPrimary === null) continue; // every vertex failed containment — nothing usable from this rotation

    rotationSets.push({ rotationDeg, rotatedSimplified, rotatedTrueOutline, rotatedTrueHull, localMinOffset, feasible, skipContainmentCheck, vertices, localMinPrimary, candidateTrueSegments });
    runningBandFloor = runningBandFloor === null ? localMinPrimary : Math.min(runningBandFloor, localMinPrimary);
  }

  if (rotationSets.length === 0) return null;

  // Phase B — now that every rotation's own minimum is known, the true
  // cross-rotation floor is known too. Collect every rotation's vertices
  // that fall within `globalMinFeasiblePrimary` .. `+ maxRotationPrimaryExtent`
  // (every rotation's own band, widened to the largest across all of them —
  // same reasoning and same real regression as `maxRotationPrimaryExtent`'s
  // own comment above: a short rotation's candidates must never be excluded
  // from this pool just because some OTHER, larger rotation set a lower
  // global floor) into one merged, scored pool. The rotation that actually
  // achieves `globalMinFeasiblePrimary` always contributes at least its own
  // cheapest vertex (trivially `<= globalMinFeasiblePrimary +
  // maxRotationPrimaryExtent`), so this pool is a strict superset of what
  // the pre-Phase-3 "lowest primary coordinate wins" rule ever considered —
  // a safe, correctness-preserving generalization, never a narrowing.
  const globalMinFeasiblePrimary = Math.min(...rotationSets.map((r) => r.localMinPrimary));
  const currentUsedPrimary = state.placed.reduce((max, p) => Math.max(max, axisIsWidth ? p.bbox.maxX : p.bbox.maxY), 0);
  const normalizer = Math.max(1, Math.sqrt(instance.areaValue));

  interface ScoredCandidate {
    x: number;
    y: number;
    rotationDeg: number;
    rotatedTrueOutline: Polygon;
    rotatedTrueHull: Polygon;
    usedPrimaryAfter: number;
    primaryMax: number;
    primaryMin: number;
    secondaryMin: number;
    score: number;
    offcut: OffcutCost | null;
  }
  const candidates: ScoredCandidate[] = [];
  const trueBoxes = preferBy ? new Map(rotationSets.map((rs) => [rs, outlineBbox(rs.rotatedTrueOutline)])) : null;
  const bandLimit = globalMinFeasiblePrimary + maxRotationPrimaryExtent;

  for (const rs of rotationSets) {
    for (const v of rs.vertices) {
      const worldPrimary = rs.localMinOffset + primaryOf(v);
      if (worldPrimary > bandLimit) continue;
      if (!rs.skipContainmentCheck && !insideRegion(v, rs.feasible)) continue;
      // Computed for EVERY candidate, in both modes — just bbox arithmetic
      // (cheap), not `scoreCandidate`'s own O(k) intrusion/contact loop
      // (still skipped for `pure-blf`, below). Needed by both modes now:
      // see `candidates.sort`'s own comment for why `usedPrimaryAfter`/
      // `primaryMax` must be the PRIMARY sort key everywhere, not just
      // inside `scoreCandidate`'s additive formula.
      const candidateWorldBbox = outlineBbox(translate(rs.rotatedSimplified, v.x, v.y));
      const primaryMax = axisIsWidth ? candidateWorldBbox.maxX : candidateWorldBbox.maxY;
      const primaryMin = axisIsWidth ? candidateWorldBbox.minX : candidateWorldBbox.minY;
      const secondaryMin = axisIsWidth ? candidateWorldBbox.minY : candidateWorldBbox.minX;
      const usedPrimaryAfter = Math.max(currentUsedPrimary, primaryMax);
      // `pure-blf` mode skips this too (same "no scoring at all" contract as
      // the bbox-intrusion/contact-count terms above) — only pays for the
      // segment-overlap arithmetic when pocket scoring is actually in play.
      const alignedEdgeLength = usePocketScoring
        ? computeAlignedEdgeLength(rs.candidateTrueSegments, v.x, v.y, instance.hasBendLines, state.placed, usableBorderSegments, sheet.spacing, sheet.bendClearance, candidateWorldBbox)
        : 0;
      const score = usePocketScoring ? scoreCandidate(candidateWorldBbox, state, currentUsedPrimary, normalizer, sheet.spacing, axisIsWidth, alignedEdgeLength) : 0;
      candidates.push({
        x: v.x,
        y: v.y,
        rotationDeg: rs.rotationDeg,
        rotatedTrueOutline: rs.rotatedTrueOutline,
        rotatedTrueHull: rs.rotatedTrueHull,
        usedPrimaryAfter,
        primaryMax,
        primaryMin,
        secondaryMin,
        score,
        offcut: preferBy && trueBoxes ? preferBy(offsetBbox(trueBoxes.get(rs)!, v.x, v.y)) : null,
      });
    }
  }

  // Phase C — the only expensive check, run lazily in sorted order; the
  // first candidate to pass wins. Never skipped, never approximated: this
  // is the same unconditional safety gate as before, just visited in a
  // different order. `usedPrimaryAfter` is the PRIMARY key in BOTH modes
  // now — found via a real regression: a tall/narrow rotation (e.g. a
  // 603x120mm strip standing on its short edge) could reach the sheet
  // floor through a gap a wide/short rotation of the SAME part can't fit
  // through, giving it a marginally LOWER bottom edge (on the primary
  // axis) — under the old `pure-blf` plain-`(y,x)`-on-the-raw-translation-
  // offset sort (not even world-consistent across rotations with different
  // local bbox origins) or `pocket-score`'s own additive bonus terms, that
  // marginal advantage could win outright even though the tall rotation's
  // own far edge sat hundreds of mm further out, needlessly inflating the
  // sheet's own used extent.
  //
  // `score` (pocket-score only) is checked BEFORE the raw `primaryMax`
  // nudge, not after — found via a second real regression, caught before
  // this shipped: when `usedPrimaryAfter` ties (the common case once some
  // OTHER, larger already-placed instance already sets the sheet's own
  // ceiling along this axis — e.g. a small part being scored against a
  // much larger neighbor's own footprint), BOTH candidates are already
  // "free": neither one's own `primaryMax` affects the sheet's real
  // reported extent at all, so discriminating between them by raw
  // `primaryMax` first was actively WRONG — it silently overrode genuine
  // concavity/contact bonuses (broke a real U-cavity threading case, where
  // the nested position's own `primaryMax` happens to be larger than a
  // non-nested alternative, even though BOTH sit well under the
  // already-placed host's own extent). `primaryMax` still matters as a
  // final nudge once the primary extent AND score both tie, and as
  // `pure-blf`'s own 2nd key (score is always `0` there, so it never
  // blocks this fallthrough).
  candidates.sort((a, b) => {
    if (Math.abs(a.usedPrimaryAfter - b.usedPrimaryAfter) > HEIGHT_TIE_EPSILON_MM) return a.usedPrimaryAfter - b.usedPrimaryAfter;
    const byOffcut = a.offcut && b.offcut ? compareOffcut(a.offcut, b.offcut) : 0;
    if (byOffcut !== 0) return byOffcut;
    if (usePocketScoring && Math.abs(a.score - b.score) > FLOAT_EPSILON_MM) return a.score - b.score;
    if (Math.abs(a.primaryMax - b.primaryMax) > HEIGHT_TIE_EPSILON_MM) return a.primaryMax - b.primaryMax;
    if (a.primaryMin !== b.primaryMin) return a.primaryMin - b.primaryMin;
    return a.secondaryMin - b.secondaryMin;
  });
  for (const c of candidates) {
    if (!verifyNoRealCollision(c.rotatedTrueOutline, c.rotatedTrueHull, instance.collisionIsConcave, instance.hasBendLines, c.x, c.y, state, sheet)) continue;
    return { x: c.x, y: c.y, rotationDeg: c.rotationDeg };
  }

  // Fallback — every in-band candidate failed verification (rare: the same
  // ray-casting-ambiguity edge case `verifyNoRealCollision`'s own comment
  // describes). Re-walk every rotation's FULL vertex list the old,
  // exhaustive lowest-(primary, then secondary)-first way — `rs.vertices`
  // is already sorted that way from Phase A above, axis-aware — reusing
  // the regions already built in Phase A — no new NFP computation, just
  // cheap containment+verify checks on vertices outside the band Phase B
  // never got to.
  for (const rs of rotationSets) {
    for (const v of rs.vertices) {
      if (!rs.skipContainmentCheck && !insideRegion(v, rs.feasible)) continue;
      if (!verifyNoRealCollision(rs.rotatedTrueOutline, rs.rotatedTrueHull, instance.collisionIsConcave, instance.hasBendLines, v.x, v.y, state, sheet)) continue;
      return { x: v.x, y: v.y, rotationDeg: rs.rotationDeg };
    }
  }
  return null;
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
 *
 * Returns which host placements got used, not just a count — `nestBLF.ts`'s
 * own rescue pass tracks the identical thing (`hostsUsedByRescue`) for the
 * identical reason: `subNestIntoHoles` has no persistent memory of a hole's
 * already-consumed capacity across separate calls, so `backfillTopIntoHoles`
 * below must be told which hosts this pass already put something into, or
 * it could offer that same hole's capacity a second time and double-book it.
 */
function rescueIntoHoles(
  state: NfpSheetState,
  parts: Part[],
  unplacedInstances: Instance[],
  sheet: SheetConfig,
  epsilon: number,
  baseSimplifiedCache: Map<string, Polygon>,
  hostsAlreadyTouched: Set<Placement> | undefined,
): { placedCount: number; hostsUsed: Set<Placement> } {
  if (unplacedInstances.length === 0) return { placedCount: 0, hostsUsed: new Set() };
  // Same reasoning as `backfillTopIntoHoles`'s own `hostsAlreadyTouched`
  // exclusion, applied here too: `packLargestIntoHostHoles` runs earlier in
  // THIS SAME pass's main loop and may have already packed one or more
  // instances into a host's hole — `subNestIntoHoles` has no memory of that
  // (a fresh `packInstancesIntoHost` call per invocation, see that
  // function's own doc comment), so without this filter it can re-discover
  // the same hole as empty and place something directly on top of what's
  // already there. A real collision this caused was confirmed directly
  // (real DXF job, true-outline overlap check) before this fix.
  const availableHosts = hostsAlreadyTouched
    ? state.placements.filter((p) => !hostsAlreadyTouched.has(p))
    : state.placements;
  const results = subNestIntoHoles(availableHosts, parts, unplacedInstances, sheet);
  if (results.length === 0) return { placedCount: 0, hostsUsed: new Set() };

  const converted = results.map((r) => {
    const part = parts.find((p) => p.id === r.placement.partId);
    if (!part) throw new Error(`rescueIntoHoles: subNestIntoHoles returned a result for partId "${r.placement.partId}", which isn't in the parts list this nestNFP call was given — this should be unreachable.`);
    const baseSimplified = getBaseSimplifiedOutline(part, epsilon, baseSimplifiedCache);
    const placed = buildNfpPlacedInstance(r.placement.partId, r.placement.rotationDeg, r.placement.x, r.placement.y, part.outline, baseSimplified, part.bendLines !== undefined && part.bendLines.length > 0, instanceTemplateForPart(part).collisionIsConcave);
    return { placed, placement: r.placement, insertBeforeHost: r.insertBeforeHost };
  });
  spliceSubNestResultsBeforeHosts(state, converted);
  return { placedCount: converted.length, hostsUsed: new Set(results.map((r) => r.insertBeforeHost)) };
}

interface NfpPassResult {
  sheetsState: NfpSheetState[];
  placedCount: number;
  /** Which host placements this pass already put something into (via `packLargestIntoHostHoles` or `rescueIntoHoles`), per sheet — `backfillTopIntoHoles` must exclude these from its own host pool, see that function's own comment. */
  hostsAlreadyTouched: Map<NfpSheetState, Set<Placement>>;
  /** Whatever this pass couldn't place anywhere, even after hole-rescue — gives `compareCost`/`promoteTopOffenderMutation` a real gradient to work with while `unplacedCount` itself is stuck at a positive constant across LAHC iterations (see `PassCost.unplacedArea`'s own comment). */
  unplacedInstances: Instance[];
}

/** Per-part stats for `packLargestIntoHostHoles`'s own O(1) gate — area and bbox of the single largest-by-area hole only (not every hole), matching what the gate actually checks against. */
interface HoleStats {
  maxArea: number;
  maxWidth: number;
  maxHeight: number;
}

/** Computed once per `nestNFP` call (every part's holes are fixed geometry, independent of ordering/pass), not per-pass or per-placement. */
function computeHoleStatsByPart(parts: Part[]): Map<string, HoleStats> {
  const stats = new Map<string, HoleStats>();
  for (const part of parts) {
    if (!part.holes?.length) continue;
    let best: { area: number; width: number; height: number } | null = null;
    for (const hole of part.holes) {
      const holeArea = Math.abs(area(hole));
      if (!best || holeArea > best.area) {
        const { width, height } = boundingBox(hole);
        best = { area: holeArea, width, height };
      }
    }
    if (best) stats.set(part.id, { maxArea: best.area, maxWidth: best.width, maxHeight: best.height });
  }
  return stats;
}

/**
 * Largest-fitting-first hole packing, inline: the moment a holed host is
 * committed during the main placement loop below, immediately try to pack
 * the LARGEST still-unplaced instances (by area — not `backfillTopIntoHoles`'s
 * own topmost-first ordering, a different goal) into its interior holes, so
 * a part big enough to be worth a whole host's hole capacity never even
 * gets a chance to consume separate main-sheet space first. Found via a
 * real competitor comparison: `backfillTopIntoHoles` alone only ever pulled
 * small top-row scraps into a host's hole, leaving most of a large interior
 * hole empty, where a real nesting job wants the single largest part that
 * fits placed there directly (e.g. an electronics plate inside a top
 * plate's own cutout).
 *
 * Calls `packInstancesIntoHost` directly (not `subNestIntoHoles`'s thin
 * per-call wrapper around it) specifically so `PackedInstance.instance`
 * gives back the exact `Instance` object reference each result came from —
 * lets the caller mark it consumed by object identity, with none of
 * `backfillTopIntoHoles`'s own per-partId origin-stack bookkeeping (that
 * workaround exists only because `subNestIntoHoles` discards this
 * reference; calling the lower-level function directly avoids needing it).
 *
 * `pool` is a fresh array built fresh by the caller each time (every
 * instance not yet placed anywhere, area-descending) — this function
 * mutates it via `packInstancesIntoHost`'s own in-place splice contract,
 * but the caller is responsible for reflecting any removal back into the
 * real `unplacedInstances`/`consumed` bookkeeping, since this function has
 * no visibility into which instances the pool was built from.
 */
function packLargestIntoHostHoles(
  state: NfpSheetState,
  hostPlacement: Placement,
  hostPart: Part,
  pool: Instance[],
  partsById: Map<string, Part>,
  epsilon: number,
  baseSimplifiedCache: Map<string, Polygon>,
  sheet: SheetConfig,
): Instance[] {
  if (!hostPart.holes?.length || pool.length === 0) return [];

  const pivot = centroid(hostPart.outline);
  const hostHasBendLines = (hostPart.bendLines?.length ?? 0) > 0;
  const holeCandidates: HostCandidate[] = hostPart.holes
    .map((hole) => {
      const placedHole = translate(rotateAbout(hole, hostPlacement.rotationDeg, pivot), hostPlacement.x, hostPlacement.y);
      const { width, height } = boundingBox(placedHole);
      return { polygon: placedHole, bboxWidth: width, bboxHeight: height, bboxMin: boundingBoxMin(placedHole), hostHasBendLines };
    })
    .sort((a, b) => b.bboxWidth * b.bboxHeight - a.bboxWidth * a.bboxHeight);

  const results: Array<{ placed: NfpPlacedInstance; placement: Placement; insertBeforeHost: Placement }> = [];
  const packedInstances: Instance[] = [];
  for (const hole of holeCandidates) {
    if (pool.length === 0) break;
    const packed = packInstancesIntoHost(hole, pool, sheet);
    for (const p of packed) {
      const part = partsById.get(p.partId);
      if (!part) throw new Error(`packLargestIntoHostHoles: packInstancesIntoHost returned a result for partId "${p.partId}", which isn't in the parts list this nestNFP call was given — this should be unreachable.`);
      const baseSimplified = getBaseSimplifiedOutline(part, epsilon, baseSimplifiedCache);
      const placedInstance = buildNfpPlacedInstance(
        p.partId,
        p.rotationDeg,
        p.x,
        p.y,
        part.outline,
        baseSimplified,
        part.bendLines !== undefined && part.bendLines.length > 0,
        instanceTemplateForPart(part).collisionIsConcave,
      );
      results.push({
        placed: placedInstance,
        placement: { partId: p.partId, x: p.x, y: p.y, rotationDeg: p.rotationDeg, nestedInHoleOfPartId: hostPlacement.partId },
        insertBeforeHost: hostPlacement,
      });
      packedInstances.push(p.instance);
    }
  }
  if (results.length > 0) spliceSubNestResultsBeforeHosts(state, results);
  return packedInstances;
}

/**
 * One full placement pass over `instances` — the entire body `nestNFP` used
 * to run unconditionally exactly once; now the unit `runPass` below repeats
 * per ordering/scorer/perturbation, sharing `partsById`/
 * `baseSimplifiedCache`/`nfpCache` across every call (none of those three
 * depend on ordering or scoring mode). `usePocketScoring` is threaded
 * straight through to every `findBestFit` call in this pass — see that
 * function's own comment on the dual-scorer non-regression guarantee.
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
  usePocketScoring: boolean,
  axisIsWidth: boolean,
  holeStatsByPart: Map<string, HoleStats>,
): NfpPassResult {
  const sheetsState: NfpSheetState[] = [];
  let placedCount = 0;
  // Instances this pass couldn't place anywhere at all — handed to
  // hole-rescue below as the only candidates it's allowed to try (same
  // shared-shrinking-pool contract `nestBLF.ts`'s own rescue pass uses).
  const unplacedInstances: Instance[] = [];
  // Instances consumed by `packLargestIntoHostHoles` below — by object
  // identity, not partId, since a later index in `instances` might be a
  // DIFFERENT instance of the same partId that's still perfectly eligible
  // for ordinary main-sheet placement. Checked at the top of the loop so an
  // instance pulled into an earlier host's hole (possibly from AHEAD of its
  // own position in `instances`) is never also attempted on the main sheet.
  const consumedByHolePack = new Set<Instance>();
  const hostsAlreadyTouched = new Map<NfpSheetState, Set<Placement>>();

  const recordHostsTouched = (state: NfpSheetState, hosts: Set<Placement>) => {
    if (hosts.size === 0) return;
    const existing = hostsAlreadyTouched.get(state);
    if (existing) for (const h of hosts) existing.add(h);
    else hostsAlreadyTouched.set(state, new Set(hosts));
  };

  for (let idx = 0; idx < instances.length; idx++) {
    const instance = instances[idx];
    if (consumedByHolePack.has(instance)) continue;
    const part = partsById.get(instance.partId);
    if (!part) {
      // Unreachable today (`instances` is always expanded from this same
      // `parts` array), but if that ever changes, an instance must still be
      // accounted for in `requested` vs `placed` — never silently dropped.
      unplacedInstances.push(instance);
      continue;
    }

    const afterHostCommitted = (state: NfpSheetState, hostPlacement: Placement) => {
      if (!part.holes?.length) return;
      const holeStats = holeStatsByPart.get(part.id);
      if (!holeStats) return;
      // O(1) gate: scan for the smallest-by-area remaining candidate WITHOUT
      // building or sorting the real pool array — if even that one can't
      // possibly fit this host's single largest hole (by area, or by bbox in
      // either 0°/90° orientation), nothing else needs trying either, since
      // every other candidate is at least as large by area. Deliberately a
      // heuristic, not exact: checks only the single largest-by-area hole
      // (not every hole), only the smallest-by-area candidate (an oddly
      // elongated small-area part could in theory have a bigger bbox than a
      // compact larger-area one), and only 0°/90° (a free-rotation part can
      // use any of 8 angles — see `FREE_ROTATIONS` — so a non-axis-aligned
      // orientation this gate never checks could occasionally still fit).
      // Safe to be this approximate specifically because a FALSE skip here
      // never loses an instance: it just falls through to ordinary main-sheet
      // placement, then `rescueIntoHoles` (end of this same pass) and
      // `backfillTopIntoHoles`/`compactSkylinePeaks` (on the winning pass) —
      // none of which share this gate — so the worst case is a missed inline
      // optimization, never a `requested`/`placed` drop.
      let smallest: Instance | null = null;
      let smallestArea = Infinity;
      for (const inst of unplacedInstances) {
        if (inst.areaValue < smallestArea) {
          smallestArea = inst.areaValue;
          smallest = inst;
        }
      }
      for (let j = idx + 1; j < instances.length; j++) {
        const cand = instances[j];
        if (consumedByHolePack.has(cand)) continue;
        if (cand.areaValue < smallestArea) {
          smallestArea = cand.areaValue;
          smallest = cand;
        }
      }
      if (!smallest) return;
      if (holeStats.maxArea < smallestArea) return;
      const candBbox = boundingBox(smallest.outline);
      const fitsUnrotated = candBbox.width <= holeStats.maxWidth && candBbox.height <= holeStats.maxHeight;
      const fitsRotated = candBbox.height <= holeStats.maxWidth && candBbox.width <= holeStats.maxHeight;
      if (!fitsUnrotated && !fitsRotated) return;

      // "Remaining unplaced" = whatever this pass has already failed to
      // place so far, PLUS whatever it hasn't reached yet in `instances` —
      // area-descending regardless of this pass's own main ordering, since
      // the goal here ("the single largest thing that still fits in this
      // hole") is a different question than whatever heuristic is ordering
      // the main sheet-placement sweep.
      const pool = unplacedInstances
        .concat(instances.slice(idx + 1).filter((i) => !consumedByHolePack.has(i)))
        .sort((a, b) => b.areaValue - a.areaValue);
      if (pool.length === 0) return;
      const packed = packLargestIntoHostHoles(state, hostPlacement, part, pool, partsById, epsilon, baseSimplifiedCache, usableSheet);
      if (packed.length === 0) return;
      placedCount += packed.length;
      for (const inst of packed) {
        consumedByHolePack.add(inst);
        const idxInUnplaced = unplacedInstances.indexOf(inst);
        if (idxInUnplaced !== -1) unplacedInstances.splice(idxInUnplaced, 1);
      }
      recordHostsTouched(state, new Set([hostPlacement]));
    };

    let placedOnExisting = false;
    for (const state of sheetsState) {
      const fit = findBestFit(state, instance, part, usableSheet, epsilon, baseSimplifiedCache, nfpCache, usePocketScoring, axisIsWidth);
      if (fit) {
        commitPlacement(state, instance, fit, getBaseSimplifiedOutline(part, epsilon, baseSimplifiedCache));
        placedCount++;
        placedOnExisting = true;
        afterHostCommitted(state, state.placements[state.placements.length - 1]);
        break;
      }
    }
    if (placedOnExisting) continue;

    let placedOnNewSheet = false;
    if (sheetsState.length < maxSheets) {
      const newSheet: NfpSheetState = { placed: [], placements: [] };
      const fit = findBestFit(newSheet, instance, part, usableSheet, epsilon, baseSimplifiedCache, nfpCache, usePocketScoring, axisIsWidth);
      if (fit) {
        commitPlacement(newSheet, instance, fit, getBaseSimplifiedOutline(part, epsilon, baseSimplifiedCache));
        sheetsState.push(newSheet);
        placedCount++;
        placedOnNewSheet = true;
        afterHostCommitted(newSheet, newSheet.placements[newSheet.placements.length - 1]);
      }
    }
    if (!placedOnNewSheet) unplacedInstances.push(instance);
  }

  for (const state of sheetsState) {
    if (unplacedInstances.length === 0) break;
    const rescued = rescueIntoHoles(state, parts, unplacedInstances, usableSheet, epsilon, baseSimplifiedCache, hostsAlreadyTouched.get(state));
    placedCount += rescued.placedCount;
    recordHostsTouched(state, rescued.hostsUsed);
  }

  return { sheetsState, placedCount, hostsAlreadyTouched, unplacedInstances };
}

/**
 * Hole backfill: unlike `rescueIntoHoles` above (which only ever sees
 * instances nothing could place anywhere), this proactively relocates
 * already-placed *regular* instances into empty interior-hole capacity on
 * every sheet (a cut-out on sheet i takes parts from sheet i or later)
 * even when every instance placed fine on its own — the common
 * case rescue structurally can't help with (a roomy job where everything
 * succeeds outside a hole never reaches rescue's own empty-pool
 * early-return, even with a large hole sitting completely empty; see a real
 * user-reported case: a closed frame's entire interior left 100% empty
 * while parts piled up at the top of the sheet).
 *
 * Candidates are drawn from EVERY sheet, ordered overflow-sheets-first
 * (sheet index descending — draining an overflow sheet can eliminate that
 * whole sheet, a strictly bigger win than shrinking Sheet 1's own used
 * extent) and, within a sheet, primary-axis-first (`bbox.maxX` descending
 * for a landscape sheet, `bbox.maxY` for portrait — `axisIsWidth`, same
 * flag every other Y-primary decision in this file threads through). This
 * ordering is the actual point of the pass: Sheet 1's own reported used
 * extent along the primary axis is set by whichever instance reaches
 * furthest, so backfilling an arbitrary same-size candidate instead of the
 * real offender wouldn't move that number at all, even if it raised
 * density somewhere else on the sheet. A fully-drained overflow sheet is
 * left as an empty entry in
 * `sheetsState` here — `nestNFP`'s own final assembly step filters it out,
 * since this function only tracks placements, not sheet-count accounting.
 *
 * Reuses `subNestIntoHoles` exactly as `rescueIntoHoles` does — same
 * exact-outline containment/clearance search (never the simplified outline
 * the main NFP search uses), same cut-order splice via
 * `spliceSubNestResultsBeforeHosts`. Two things it can't tell `nestNFP` on
 * its own: (1) WHICH of possibly several same-partId candidate placements a
 * given result came from (`SubNestResult` carries no origin reference) —
 * resolved with a per-partId stack of origins built in the same order the
 * candidate pool was fed in, same shape `nestBLF.ts`'s own backfill pass
 * uses; since same-part instances are physically fungible, which specific
 * one gets removed is inconsequential to correctness, only to bookkeeping.
 * (2) Whether a host's hole capacity was already partially consumed by an
 * EARLIER, separate call this same pass made — either `rescueIntoHoles` or
 * `packLargestIntoHostHoles`'s own inline pack. `hostsAlreadyTouched`
 * (passed in from the winning pass) is excluded from this function's own
 * host pool for exactly that reason, mirroring `nestBLF.ts`'s own
 * `hostsUsedByRescue` safeguard (there, only one earlier pass needs
 * excluding; here, two do).
 */
export function backfillTopIntoHoles(
  sheetsState: NfpSheetState[],
  hostsAlreadyTouched: Map<NfpSheetState, Set<Placement>>,
  parts: Part[],
  sheet: SheetConfig,
  epsilon: number,
  baseSimplifiedCache: Map<string, Polygon>,
  axisIsWidth: boolean,
): void {
  // Sheet by sheet, so a cut-out on sheet i only ever takes parts from sheet
  // i or later — moving a part backwards is what can empty a tail sheet.
  for (let hostSheetIdx = 0; hostSheetIdx < sheetsState.length; hostSheetIdx++) {
    backfillSheetHoles(sheetsState, hostSheetIdx, hostsAlreadyTouched.get(sheetsState[hostSheetIdx]), parts, sheet, epsilon, baseSimplifiedCache, axisIsWidth);
  }
}

function backfillSheetHoles(
  sheetsState: NfpSheetState[],
  hostSheetIdx: number,
  hostsAlreadyTouched: Set<Placement> | undefined,
  parts: Part[],
  sheet: SheetConfig,
  epsilon: number,
  baseSimplifiedCache: Map<string, Polygon>,
  axisIsWidth: boolean,
): void {
  const hostSheet = sheetsState[hostSheetIdx];
  const partsById = new Map(parts.map((part) => [part.id, part]));
  const isHost = (placement: Placement) => (partsById.get(placement.partId)?.holes?.length ?? 0) > 0;

  const backfillHosts = hostSheet.placements.filter(
    (p) => isHost(p) && !p.nestedInHoleOfPartId && !hostsAlreadyTouched?.has(p),
  );
  if (backfillHosts.length === 0) return;

  interface Origin {
    sheetIdx: number;
    placementIdx: number;
  }
  const orderedCandidates: Placement[] = [];
  const origins: Origin[] = [];
  for (let si = sheetsState.length - 1; si >= hostSheetIdx; si--) {
    const state = sheetsState[si];
    // A host carrying hole-nested children stays put: moving it alone would
    // leave its children behind on this sheet with no host after them.
    const carriesChildren = new Set<number>();
    for (let i = 0; i < state.placements.length; i++) {
      if (!state.placements[i].nestedInHoleOfPartId) continue;
      const host = state.placements.findIndex((p, j) => j > i && !p.nestedInHoleOfPartId);
      if (host !== -1) carriesChildren.add(host);
    }
    const regular = state.placements
      .map((p, pi) => ({ p, pi }))
      .filter(({ p, pi }) => !p.nestedInHoleOfPartId && !carriesChildren.has(pi));
    regular.sort((a, b) =>
      (axisIsWidth ? state.placed[b.pi].bbox.maxX : state.placed[b.pi].bbox.maxY) -
      (axisIsWidth ? state.placed[a.pi].bbox.maxX : state.placed[a.pi].bbox.maxY));
    for (const { p, pi } of regular) {
      orderedCandidates.push(p);
      origins.push({ sheetIdx: si, placementIdx: pi });
    }
  }
  if (orderedCandidates.length === 0) return;

  const candidateInstances = instancesFromPlacements(orderedCandidates, parts);
  const backfillResults = subNestIntoHoles(backfillHosts, parts, candidateInstances, sheet);
  if (backfillResults.length === 0) return;

  // Same "a placement that's an `insertBeforeHost` target for THIS pass's
  // own results must never also be removed as a candidate" protection
  // `nestBLF.ts`'s own backfill pass uses — a host whose hole is roomy
  // enough to receive something else is, by the same containment check,
  // necessarily also a valid relocation target for anything smaller, so
  // leaving it unprotected risks fabricating a duplicate placement.
  const hostsProposed = new Set(backfillResults.map((r) => r.insertBeforeHost));

  const originsByPartId = new Map<string, Origin[]>();
  for (let i = 0; i < orderedCandidates.length; i++) {
    const placement = orderedCandidates[i];
    if (hostsProposed.has(placement)) continue; // protected as a host target — never a removable origin
    const pool = originsByPartId.get(placement.partId);
    if (pool) pool.push(origins[i]);
    else originsByPartId.set(placement.partId, [origins[i]]);
  }

  const removalsBySheet = new Map<number, Set<number>>();
  const acceptedResults: Array<{ placed: NfpPlacedInstance; placement: Placement; insertBeforeHost: Placement }> = [];
  for (const result of backfillResults) {
    const origin = originsByPartId.get(result.placement.partId)?.pop();
    if (!origin) continue; // no provably-safe original left — drop this relocation, keep the instance where it already is
    const part = partsById.get(result.placement.partId);
    if (!part) throw new Error(`backfillTopIntoHoles: subNestIntoHoles returned a result for partId "${result.placement.partId}", which isn't in the parts list this nestNFP call was given — this should be unreachable.`);
    const baseSimplified = getBaseSimplifiedOutline(part, epsilon, baseSimplifiedCache);
    const placed = buildNfpPlacedInstance(
      result.placement.partId,
      result.placement.rotationDeg,
      result.placement.x,
      result.placement.y,
      part.outline,
      baseSimplified,
      part.bendLines !== undefined && part.bendLines.length > 0,
      instanceTemplateForPart(part).collisionIsConcave,
    );
    let set = removalsBySheet.get(origin.sheetIdx);
    if (!set) {
      set = new Set<number>();
      removalsBySheet.set(origin.sheetIdx, set);
    }
    set.add(origin.placementIdx);
    acceptedResults.push({ placed, placement: result.placement, insertBeforeHost: result.insertBeforeHost });
  }
  if (acceptedResults.length === 0) return;

  for (const [sheetIdx, indices] of removalsBySheet) {
    const state = sheetsState[sheetIdx];
    const newPlacements: Placement[] = [];
    const newPlaced: NfpPlacedInstance[] = [];
    for (let i = 0; i < state.placements.length; i++) {
      if (indices.has(i)) continue;
      newPlacements.push(state.placements[i]);
      newPlaced.push(state.placed[i]);
    }
    state.placements = newPlacements;
    state.placed = newPlaced;
  }

  spliceSubNestResultsBeforeHosts(hostSheet, acceptedResults);
}

/** How many of `sheetsState`'s own top-of-skyline (along whichever axis is primary) placements `compactSkylinePeaks` tries relocating — a real user-reported gap: a single small/narrow part sitting alone at the skyline's peak can hold the WHOLE sheet's used extent up by itself, even though every bigger part below it is already packed tightly. Checking a few, not just the single tallest, since relocating the tallest one can reveal the SECOND-tallest as the new bottleneck in the very same pass. */
const SKYLINE_PEAK_COMPACTION_COUNT = 3;

/**
 * Lightweight post-placement compaction, applied once to the final winning
 * pass (same timing as `backfillTopIntoHoles`, right after it): take the
 * top `SKYLINE_PEAK_COMPACTION_COUNT` highest-placed-ALONG-THE-PRIMARY-AXIS
 * (true-outline) regular placements across EVERY sheet, and for each one,
 * try relocating it via a fresh `findBestFit` call against everything ELSE
 * already placed (every rotation the part's own job configuration allows —
 * never more, see this function's own `instanceTemplateForPart` reuse —
 * including any interior pocket/cavity a DIFFERENT already-placed instance
 * now exposes with this peak temporarily out of the way). Commits the
 * relocation only if the WHOLE arrangement's used extent along the primary
 * axis strictly decreases (or, tied on that, the secondary axis does —
 * same `compareCost` tie-break, same real regression that required it);
 * otherwise reverts the peak to its exact original placement, unchanged.
 *
 * Skips any placement that's hole-nested itself, or that HOSTS a
 * hole-nested child (array-order-adjacency, same convention
 * `backfillTopIntoHoles` already uses) — relocating either would silently
 * break the hole-nest position/cut-order invariant this file otherwise
 * guarantees, and this pass has no mechanism to carry a host's children
 * along with it.
 */
function compactSkylinePeaks(
  sheetsState: NfpSheetState[],
  parts: Part[],
  usableSheet: SheetConfig,
  epsilon: number,
  baseSimplifiedCache: Map<string, Polygon>,
  nfpCache: NfpCache,
  axisIsWidth: boolean,
): void {
  const partsById = new Map(parts.map((p) => [p.id, p]));

  interface PeakCandidate {
    sheetIdx: number;
    placementRef: Placement;
    truePrimaryExtent: number;
  }
  const peaks: PeakCandidate[] = [];
  for (let si = 0; si < sheetsState.length; si++) {
    const state = sheetsState[si];
    const hostsWithChildren = new Set<Placement>();
    for (let i = 0; i < state.placements.length; i++) {
      if (!state.placements[i].nestedInHoleOfPartId) continue;
      for (let j = i + 1; j < state.placements.length; j++) {
        if (!state.placements[j].nestedInHoleOfPartId) {
          hostsWithChildren.add(state.placements[j]);
          break;
        }
      }
    }
    for (let pi = 0; pi < state.placements.length; pi++) {
      const placement = state.placements[pi];
      if (placement.nestedInHoleOfPartId) continue;
      if (hostsWithChildren.has(placement)) continue;
      const { width, height } = boundingBox(state.placed[pi].trueOutline);
      const min = boundingBoxMin(state.placed[pi].trueOutline);
      const truePrimaryExtent = axisIsWidth ? min.x + width : min.y + height;
      peaks.push({ sheetIdx: si, placementRef: placement, truePrimaryExtent });
    }
  }
  peaks.sort((a, b) => b.truePrimaryExtent - a.truePrimaryExtent);

  for (const peak of peaks.slice(0, SKYLINE_PEAK_COMPACTION_COUNT)) {
    const state = sheetsState[peak.sheetIdx];
    // Re-resolved by object identity, not the original snapshot's numeric
    // index — an earlier peak's own successful relocation on the SAME
    // sheet shifts every later index via splice/push.
    const idx = state.placements.indexOf(peak.placementRef);
    if (idx === -1) continue; // defensive only — distinct object refs should never collide
    const part = partsById.get(peak.placementRef.partId);
    if (!part) continue;

    // Judged on the peak's own sheet: over every sheet, a full earlier sheet
    // sets both extents, and a move that lengthens the last sheet could pass.
    const beforePrimary = totalUsedExtent([state], axisIsWidth);
    const beforeSecondary = totalUsedExtent([state], !axisIsWidth);

    const removedPlacement = state.placements[idx];
    const removedPlaced = state.placed[idx];
    state.placements.splice(idx, 1);
    state.placed.splice(idx, 1);

    const template = instanceTemplateForPart(part);
    const instanceObj: Instance = { partId: part.id, outline: part.outline, ...template };
    const baseSimplified = getBaseSimplifiedOutline(part, epsilon, baseSimplifiedCache);
    const fit = findBestFit(state, instanceObj, part, usableSheet, epsilon, baseSimplifiedCache, nfpCache, true, axisIsWidth);

    let committed = false;
    if (fit) {
      const relocatedPlaced = buildNfpPlacedInstance(part.id, fit.rotationDeg, fit.x, fit.y, part.outline, baseSimplified, instanceObj.hasBendLines, instanceObj.collisionIsConcave);
      state.placements.push({ partId: part.id, x: fit.x, y: fit.y, rotationDeg: fit.rotationDeg });
      state.placed.push(relocatedPlaced);
      // Same secondary-axis tie-break `compareCost` needs, for the
      // identical reason: whenever some OTHER already-placed instance
      // already sets the sheet's own primary-axis ceiling, this peak's own
      // primary extent can be strictly better (nested into a concave
      // neighbor) while the arrangement's total primary extent reports an
      // exact tie — found directly, not assumed, via the same real
      // scenario `compareCost`'s own fix addressed (a part that could nest
      // inside a taller neighbor's cavity vs. one parked beside it).
      const afterPrimary = totalUsedExtent([state], axisIsWidth);
      const improvedPrimary = afterPrimary < beforePrimary - HEIGHT_TIE_EPSILON_MM;
      const tiedPrimary = Math.abs(afterPrimary - beforePrimary) <= HEIGHT_TIE_EPSILON_MM;
      const improvedSecondary = tiedPrimary && totalUsedExtent([state], !axisIsWidth) < beforeSecondary - HEIGHT_TIE_EPSILON_MM;
      if (improvedPrimary || improvedSecondary) {
        committed = true;
      } else {
        state.placements.pop();
        state.placed.pop();
      }
    }
    if (!committed) {
      // Restore the original placement exactly — this placement was
      // neither a host nor a hole-nested child, so its own position in
      // the array never mattered for the cut-order invariant; re-inserting
      // at its original index is just the simplest way to put it back.
      state.placements.splice(idx, 0, removedPlacement);
      state.placed.splice(idx, 0, removedPlaced);
    }
  }
}

/**
 * Offcut the last sheet leaves: the reusable remnant (what the shop keeps)
 * and, to tell apart layouts the two remnant pieces rank equal, the area
 * no staircase cut from the far corner reaches.
 */
interface OffcutCost {
  remnant: number;
  stair: number;
}


const placedBoxCache = new WeakMap<NfpPlacedInstance, RemnantBox>();

/** True-outline bounding box in sheet coordinates (the search works inside the border gap). */
function placedBox(p: NfpPlacedInstance, borderGap: number): RemnantBox {
  let box = placedBoxCache.get(p);
  if (!box) {
    const { width, height } = boundingBox(p.trueOutline);
    const min = boundingBoxMin(p.trueOutline);
    box = { minX: min.x, minY: min.y, maxX: min.x + width, maxY: min.y + height };
    placedBoxCache.set(p, box);
  }
  return { minX: box.minX + borderGap, minY: box.minY + borderGap, maxX: box.maxX + borderGap, maxY: box.maxY + borderGap };
}

function offcutCost(state: NfpSheetState, sheet: SheetConfig): OffcutCost {
  const boxes = state.placed.map((p) => placedBox(p, sheet.borderGap));
  return { remnant: remnantAreaOfBoxes(boxes, sheet), stair: stairArea(boxes) };
}

/** Negative when `a` leaves the better offcut. */
function compareOffcut(a: OffcutCost, b: OffcutCost): number {
  if (Math.abs(a.remnant - b.remnant) > OFFCUT_TIE_MM2) return b.remnant - a.remnant;
  if (Math.abs(a.stair - b.stair) > OFFCUT_TIE_MM2) return a.stair - b.stair;
  return 0;
}

const SETTLE_MAX_SWEEPS = 4;

/**
 * Re-places parts on the last sheet when that leaves a better offcut
 * (`compareOffcut`). Once one part fixes the used length (a tall part, say),
 * compaction stops at that length and the parts beside it stay where the
 * search left them, strung out and floating; settling them frees the
 * stepped remnant beside it.
 *
 * Moves, smallest first, each kept only if the sheet gets shorter, or stays
 * as long (within the 1 mm band of where settling started) and its offcut
 * improves:
 * - a part on the staircase alone (a part under the stair can't lower it);
 * - that part with its shadow (the parts beneath it, overlapping it across),
 *   which hold it up and gain nothing moving alone;
 * - once a sweep moves nothing, the band: every part the parts fixing the
 *   length don't cover, re-packed whole.
 * A group is re-placed largest first, each part at the spot leaving the best
 * offcut, or else at the lowest spot. Hole-nested parts and the hosts
 * carrying them stay put. Repeats while a sweep moves something, up to
 * `SETTLE_MAX_SWEEPS`; every part is re-placed by `findBestFit`, so it has
 * passed the true-outline check.
 */
function settleLastSheet(
  state: NfpSheetState,
  partsById: Map<string, Part>,
  usableSheet: SheetConfig,
  sheet: SheetConfig,
  epsilon: number,
  baseSimplifiedCache: Map<string, Polygon>,
  nfpCache: NfpCache,
  axisIsWidth: boolean,
  now: () => number,
  stopAt: number,
): void {
  // Ranked as `compareCost` ranks the last sheet: used length (within its band), then offcut.
  const usedLength = () => totalUsedExtent([state], axisIsWidth);
  let current = offcutCost(state, sheet);
  let currentLength = usedLength();
  // Accepted moves are judged against the length settling started from, so
  // ties within the band can't add up to a longer sheet.
  const startLength = currentLength;
  const primaryMin = (b: RemnantBox) => (axisIsWidth ? b.minX : b.minY);
  const primaryMax = (b: RemnantBox) => (axisIsWidth ? b.maxX : b.maxY);
  const acrossMin = (b: RemnantBox) => (axisIsWidth ? b.minY : b.minX);
  const acrossMax = (b: RemnantBox) => (axisIsWidth ? b.maxY : b.maxX);

  /**
   * Re-places `group` (largest first) against the rest, each part at the
   * spot leaving the best offcut or at the lowest spot; keeps it when the
   * sheet gets shorter, or stays as long and leaves a better offcut.
   */
  const tryGroup = (group: Placement[], byOffcut: boolean): boolean => {
    const savedPlacements = state.placements.slice();
    const savedPlaced = state.placed.slice();
    const restore = () => {
      state.placements = savedPlacements;
      state.placed = savedPlaced;
    };
    const members = group
      .map((placement) => ({ placement, part: partsById.get(placement.partId) }))
      .filter((m): m is { placement: Placement; part: Part } => m.part !== undefined)
      .sort((a, b) => Math.abs(area(b.part.outline)) - Math.abs(area(a.part.outline)));
    const keep = state.placements.map((p) => !members.some((m) => m.placement === p));
    state.placements = state.placements.filter((_, i) => keep[i]);
    state.placed = state.placed.filter((_, i) => keep[i]);
    for (const { part } of members) {
      if (now() >= stopAt) {
        restore();
        return false;
      }
      const instance: Instance = { partId: part.id, outline: part.outline, ...instanceTemplateForPart(part) };
      const others = state.placed.map((p) => placedBox(p, sheet.borderGap));
      // Past the time limit every candidate ranks equal, so findBestFit falls
      // back to its own cheap order instead of scoring each one.
      const leaves = (b: Bbox): OffcutCost => {
        if (now() >= stopAt) return { remnant: 0, stair: 0 };
        const boxes = [...others, offsetBbox(b, sheet.borderGap, sheet.borderGap)];
        return { remnant: remnantAreaOfBoxes(boxes, sheet), stair: stairArea(boxes) };
      };
      const fit = findBestFit(state, instance, part, usableSheet, epsilon, baseSimplifiedCache, nfpCache, false, axisIsWidth, byOffcut ? leaves : undefined);
      if (!fit) {
        restore();
        return false;
      }
      const baseSimplified = getBaseSimplifiedOutline(part, epsilon, baseSimplifiedCache);
      state.placements.push({ partId: part.id, x: fit.x, y: fit.y, rotationDeg: fit.rotationDeg });
      state.placed.push(buildNfpPlacedInstance(part.id, fit.rotationDeg, fit.x, fit.y, part.outline, baseSimplified, instance.hasBendLines, instance.collisionIsConcave));
    }
    const cost = offcutCost(state, sheet);
    const length = usedLength();
    const shorter = length < currentLength - HEIGHT_TIE_EPSILON_MM;
    const asLong = length <= Math.min(currentLength, startLength) + HEIGHT_TIE_EPSILON_MM;
    if (shorter || (asLong && compareOffcut(cost, current) < 0)) {
      current = cost;
      currentLength = length;
      return true;
    }
    restore();
    return false;
  };
  // Neither rule wins everywhere: the best-offcut spot for one part can block
  // the next, and the lowest spot can lie further out. A move is kept only
  // when it improves, so trying both never loses one.
  const relocate = (group: Placement[]) => tryGroup(group, true) || tryGroup(group, false);

  let bandTried = false;
  for (let sweep = 0; sweep < SETTLE_MAX_SWEEPS; sweep++) {
    const carriers = hostsCarryingChildren(state);
    const movable = new Set(state.placements.filter((p) => !p.nestedInHoleOfPartId && !carriers.has(p)));
    const boxes = state.placed.map((p) => placedBox(p, sheet.borderGap));
    const onStair = state.placements
      .map((placement, i) => ({ placement, box: boxes[i], i }))
      .filter(({ placement, i }) => movable.has(placement) && stairArea(boxes.filter((_, j) => j !== i)) < current.stair - OFFCUT_TIE_MM2)
      .sort((a, b) => primaryMax(b.box) - primaryMax(a.box))
      .map(({ placement }) => placement);

    const shadowOf = (placement: Placement): Placement[] => {
      const box = placedBox(state.placed[state.placements.indexOf(placement)], sheet.borderGap);
      return state.placements.filter((other, j) => {
        if (other === placement || !movable.has(other)) return false;
        const b = placedBox(state.placed[j], sheet.borderGap);
        return primaryMax(b) <= primaryMin(box) + CONTACT_TOLERANCE_MM
          && acrossMin(b) < acrossMax(box) - CONTACT_TOLERANCE_MM
          && acrossMax(b) > acrossMin(box) + CONTACT_TOLERANCE_MM;
      });
    };

    let moved = false;
    for (const placement of onStair) {
      if (now() >= stopAt) return;
      if (!state.placements.includes(placement)) continue;
      if (relocate([placement])) {
        moved = true;
        continue;
      }
      const shadow = shadowOf(placement);
      if (shadow.length > 0 && relocate([placement, ...shadow])) moved = true;
    }
    if (moved) continue;
    if (bandTried) return;
    // Moves of one part and what it rests on are local: two parts can block
    // each other by a millimetre. The band is every part the parts fixing
    // the used length don't cover (beyond their far corners): what lies
    // beside them. Re-packing it whole is what a person does with parts
    // strung out beside a tall one; parts in a pocket stay covered.
    bandTried = true;
    const currentBoxes = state.placed.map((p) => placedBox(p, sheet.borderGap));
    const usedPrimary = Math.max(...currentBoxes.map(primaryMax));
    const setters = currentBoxes.filter((b) => primaryMax(b) >= usedPrimary - HEIGHT_TIE_EPSILON_MM);
    const band = state.placements.filter((p, i) => movable.has(p) && !setters.some((s) => currentBoxes[i].maxX <= s.maxX + CONTACT_TOLERANCE_MM && currentBoxes[i].maxY <= s.maxY + CONTACT_TOLERANCE_MM));
    if (band.length < 2 || !relocate(band)) return;
  }
}

/** A part's regions other parts can sit in, in its own frame. */
interface FillRegions {
  holes: Polygon[];
  /**
   * Convex hull minus search outline, for a genuinely concave part — the
   * space between a U's or an L's arms. Taken from the search outline (grown
   * from the true one) because every later search and compaction keeps parts
   * clear of that. A near-convex part is collision-checked as its hull, so
   * nothing could sit there.
   */
  pockets: Polygon[];
}

/** The hosts carrying hole-nested parts on a sheet: each nested part's next non-nested placement. */
function hostsCarryingChildren(state: NfpSheetState): Set<Placement> {
  const carrying = new Set<Placement>();
  let nextHost: Placement | undefined;
  for (let i = state.placements.length - 1; i >= 0; i--) {
    const p = state.placements[i];
    if (!p.nestedInHoleOfPartId) nextHost = p;
    else if (nextHost) carrying.add(nextHost);
  }
  return carrying;
}

/**
 * Time each end pass (hole-and-pocket fill, settling the last sheet) may run
 * past the search's deadline, so a job whose budget is already spent still
 * gets it — each its own, since compaction can use the budget up between
 * them. Measured on a 680-part job with no budget: the run ends 3.7 s after
 * its first layout.
 */
const END_PASS_GRACE_MS = 1000;

/**
 * Moves placed parts into the holes and pockets of other placed parts, by
 * exact placement (`fillRegion`). Run once, after the sequence search and
 * before the last sheet's compaction, which then closes up the space the
 * moves freed. Filling inside every search pass slowed each pass and made the
 * order the search tries matter less, so the search found less
 * (docs/research/nfp-baseline.md).
 *
 * A move can only help: a moved part stays inside its host's hole, or inside
 * its host's bounding box, so no sheet reaches further, and the sheet a part
 * leaves can only shrink or empty. Parts come from the last sheet first, largest first, and only ever
 * move to the same or an earlier sheet. A part in a hole becomes the host's
 * child (cut before it, moved and turned with it); a part in a pocket lies
 * outside the host's outline, so it stays an ordinary placement. Mutates `pass`.
 */
function fillHolesAndPockets(
  pass: NfpPassResult,
  parts: Part[],
  partsById: Map<string, Part>,
  sheet: SheetConfig,
  epsilon: number,
  baseSimplifiedCache: Map<string, Polygon>,
  nfpCache: NfpCache,
  axisIsWidth: boolean,
  now: () => number,
  deadline: number,
): void {
  const stopAt = Math.max(deadline, now() + END_PASS_GRACE_MS);
  const areas = parts.filter((p) => p.quantity > 0).map((p) => Math.abs(area(p.outline)));
  if (areas.length === 0) return;
  // A region smaller than the job's smallest part can never take anything.
  const smallest = Math.min(...areas);
  const big = (r: Polygon) => Math.abs(area(r)) >= smallest;
  const regionsByPart = new Map<string, FillRegions>();
  for (const part of parts) {
    const search = getBaseSimplifiedOutline(part, epsilon, baseSimplifiedCache);
    const holes = (part.holes ?? []).filter(big);
    const pockets = instanceTemplateForPart(part).collisionIsConcave ? differencePolygons2([convexHull(search)], [search]).filter(big) : [];
    if (holes.length > 0 || pockets.length > 0) regionsByPart.set(part.id, { holes, pockets });
  }
  if (regionsByPart.size === 0) return;

  const sheets = pass.sheetsState;
  const spacing = (a: boolean, b: boolean) => effectiveSpacing(a, b, sheet.spacing, sheet.bendClearance);
  const reach = sheet.spacing + (sheet.bendClearance ?? 0);
  const innerFitCache = new Map<string, Polygon[]>();
  // A part moves at most once, so a pass can't shuffle the same part around.
  const moved = new Set<Placement>();
  const carryingBySheet = new Map<NfpSheetState, Set<Placement>>();
  const carryingOn = (st: NfpSheetState) => {
    let set = carryingBySheet.get(st);
    if (!set) {
      set = hostsCarryingChildren(st);
      carryingBySheet.set(st, set);
    }
    return set;
  };

  for (let s = 0; s < sheets.length; s++) {
    const state = sheets[s];
    for (const host of state.placements.filter((p) => !p.nestedInHoleOfPartId && regionsByPart.has(p.partId))) {
      if (!state.placements.includes(host)) continue;
      const hostPart = partsById.get(host.partId)!;
      const regions = regionsByPart.get(host.partId)!;
      const pivot = centroid(hostPart.outline);
      const toWorld = (r: Polygon) => translate(rotateAbout(r, host.rotationDeg, pivot), host.x, host.y);
      const list = [
        ...regions.holes.map((r, i) => ({ polygon: toWorld(r), inHole: true, key: `${host.partId}|h${i}|${host.rotationDeg}` })),
        ...regions.pockets.map((r, i) => ({ polygon: toWorld(r), inHole: false, key: `${host.partId}|p${i}|${host.rotationDeg}` })),
      ];
      for (const region of list) {
        if (now() >= stopAt) return;
        const regionArea = Math.abs(area(region.polygon));
        const box = outlineBbox(region.polygon);
        // `placement` null: an instance the search placed nowhere — first in line, since placing it is the biggest gain.
        const candidates: Array<{ placement: Placement | null; sheetIdx: number; inst: Instance }> = pass.unplacedInstances
          .filter((inst) => inst.areaValue <= regionArea)
          .map((inst) => ({ placement: null, sheetIdx: sheets.length, inst }));
        for (let o = sheets.length - 1; o >= s; o--) {
          const carrying = carryingOn(sheets[o]);
          for (const [pi, p] of sheets[o].placements.entries()) {
            if (p === host || p.nestedInHoleOfPartId || carrying.has(p) || moved.has(p)) continue;
            // Already in this region: moving it only reshuffles the space it would be filling.
            const pPlaced = sheets[o].placed[pi];
            if (o === s && bboxesOverlap(pPlaced.bbox, box, 0) && polygonsOverlap(pPlaced.trueOutline, region.polygon)) continue;
            const part = partsById.get(p.partId)!;
            const inst: Instance = { partId: part.id, outline: part.outline, ...instanceTemplateForPart(part) };
            if (inst.areaValue <= regionArea) candidates.push({ placement: p, sheetIdx: o, inst });
          }
        }
        if (candidates.length === 0) continue;
        candidates.sort((a, b) => b.sheetIdx - a.sheetIdx || b.inst.areaValue - a.inst.areaValue);

        const hostPlaced = state.placed[state.placements.indexOf(host)];
        const hostBox = outlineBbox(hostPlaced.trueOutline);
        const obstacles: FillObstacle[] = state.placed
          .filter((p) => p !== hostPlaced && bboxesOverlap(p.bbox, box, reach))
          .map((p) => ({ key: p.partId, rotationDeg: p.rotationDeg, local: p.localSimplifiedOutline, x: p.dx, y: p.dy, hasBendLines: p.hasBendLines }));
        const fillCandidates: FillCandidate[] = candidates.map((c) => ({
          key: c.inst.partId,
          outline: c.inst.outline,
          searchOutline: getBaseSimplifiedOutline(partsById.get(c.inst.partId)!, epsilon, baseSimplifiedCache),
          rotations: c.inst.rotations,
          hasBendLines: c.inst.hasBendLines,
        }));

        fillRegion(region.polygon, fillCandidates, obstacles, {
          spacing,
          regionHasBendLines: hostPlaced.hasBendLines,
          axisIsWidth,
          innerFitCache,
          frame: { key: region.key, dx: host.x, dy: host.y },
          nfp: (stationary, moving, gap) => nfpCache.getOrCompute(
            { partId: stationary.key, rotationDeg: stationary.rotationDeg, outline: stationary.local },
            { partId: moving.key, rotationDeg: moving.rotationDeg, outline: moving.local },
            gap,
          ),
          isClear: (i, x, y, rotationDeg) => {
            const c = candidates[i];
            // Its own current spot doesn't count; inside a hole, the host's outline covers the part.
            const own = c.placement && c.sheetIdx === s ? state.placed[state.placements.indexOf(c.placement)] : undefined;
            const others: NfpSheetState = { placed: state.placed.filter((q) => q !== own && (!region.inHole || q !== hostPlaced)), placements: [] };
            const pivot = centroid(c.inst.outline);
            const rotated = rotateAbout(c.inst.outline, rotationDeg, pivot);
            const range = sheetBoundaryRange(rotateAbout(fillCandidates[i].searchOutline, rotationDeg, pivot), sheet.width, sheet.height);
            if (!range || x < range.minX - FLOAT_EPSILON_MM || x > range.maxX + FLOAT_EPSILON_MM || y < range.minY - FLOAT_EPSILON_MM || y > range.maxY + FLOAT_EPSILON_MM) return false;
            // A pocket's edge follows the host's grown search outline, so it can reach a hair past the host's
            // true outline; inside the host's true box the move can't push any extent out.
            if (!region.inHole) {
              const b = outlineBbox(translate(rotated, x, y));
              if (b.minX < hostBox.minX - FLOAT_EPSILON_MM || b.maxX > hostBox.maxX + FLOAT_EPSILON_MM || b.minY < hostBox.minY - FLOAT_EPSILON_MM || b.maxY > hostBox.maxY + FLOAT_EPSILON_MM) return false;
            }
            return verifyNoRealCollision(rotated, convexHull(rotated), c.inst.collisionIsConcave, c.inst.hasBendLines, x, y, others, sheet);
          },
          commit: ({ candidate, x, y, rotationDeg }) => {
            const c = candidates[candidate];
            if (c.placement) {
              const origin = sheets[c.sheetIdx];
              const at = origin.placements.indexOf(c.placement);
              origin.placements.splice(at, 1);
              origin.placed.splice(at, 1);
            } else {
              pass.unplacedInstances.splice(pass.unplacedInstances.indexOf(c.inst), 1);
              pass.placedCount++;
            }
            const baseSimplified = getBaseSimplifiedOutline(partsById.get(c.inst.partId)!, epsilon, baseSimplifiedCache);
            const placed = buildNfpPlacedInstance(c.inst.partId, rotationDeg, x, y, c.inst.outline, baseSimplified, c.inst.hasBendLines, c.inst.collisionIsConcave);
            if (region.inHole) {
              const placement: Placement = { partId: c.inst.partId, x, y, rotationDeg, nestedInHoleOfPartId: host.partId };
              spliceSubNestResultsBeforeHosts(state, [{ placed, placement, insertBeforeHost: host }]);
              moved.add(placement);
              carryingOn(state).add(host);
              const touched = pass.hostsAlreadyTouched.get(state);
              if (touched) touched.add(host);
              else pass.hostsAlreadyTouched.set(state, new Set([host]));
            } else {
              const placement: Placement = { partId: c.inst.partId, x, y, rotationDeg };
              state.placements.push(placement);
              state.placed.push(placed);
              moved.add(placement);
            }
          },
        });
      }
    }
  }
}

/** An angle in degrees, as `[0, 360)`. */
function normalizeDeg(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

/** How far `compactSheet` may nudge a part that misses the spacing by more than `CONTACT_TOLERANCE_MM`, in mm — five times Clipper's 1 µm grid. */
const COMPACTION_NUDGE_MM = 0.005;
const COMPACTION_NUDGE_DIRECTIONS: Array<[number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

/** Marks a compaction item that stands in as its convex hull — see `compactSheet`. */
const HULL_KEY_SUFFIX = '#hull';
/**
 * Compaction stops once this window shortened the strip by less than this
 * share of its length (`CompactionContext.stall`), so a job doesn't hold its
 * cores for the whole budget after it has stopped paying off. It halves the
 * CPU of a typical run for a small density cost on a few hard instances; the
 * sweep that chose these values is in docs/research/nfp-baseline.md.
 */
const COMPACTION_STALL = { windowMs: 10000, ratio: 0.005 };

/** Minimum real time between progress reports from compaction. */
const PROGRESS_REPORT_INTERVAL_MS = 1500;
const ORIGIN: Point = { x: 0, y: 0 };

/**
 * Runs `compactStrip` (overlap-minimisation strip shrinking, see
 * `overlapCompaction.ts`) on sheet `sheetIdx` of `pass` until `deadline`, and
 * returns a new pass with that sheet rebuilt — or `pass` itself when nothing
 * shorter was found or the result fails the true-outline check.
 *
 * A host carrying hole-nested children moves and turns as one rigid group:
 * each child is re-posed with its host, array order (child before host)
 * untouched. Its outline already covers its holes in every NFP, so the
 * children never need their own overlap terms.
 */
function compactSheet(
  pass: NfpPassResult,
  sheetIdx: number,
  partsById: Map<string, Part>,
  usableSheet: SheetConfig,
  epsilon: number,
  baseSimplifiedCache: Map<string, Polygon>,
  nfpCache: NfpCache,
  axisIsWidth: boolean,
  deadline: number,
  rngSeed: number,
  now: () => number,
  maxAttempts?: number,
  onProgress?: (pass: NfpPassResult) => void,
  /** The whole sheet, given when this is the last sheet: its layouts then rank by the offcut they leave. */
  offcutSheet?: SheetConfig,
): NfpPassResult {
  if (sheetIdx < 0 || sheetIdx >= pass.sheetsState.length || now() >= deadline) return pass;
  const sheetState = pass.sheetsState[sheetIdx];

  // Index of the host each hole-nested child belongs to (the next non-child).
  const hostOf = new Map<number, number>();
  const hasChildren = new Set<number>();
  for (let i = 0; i < sheetState.placements.length; i++) {
    if (!sheetState.placements[i].nestedInHoleOfPartId) continue;
    for (let j = i + 1; j < sheetState.placements.length; j++) {
      if (!sheetState.placements[j].nestedInHoleOfPartId) {
        hostOf.set(i, j);
        hasChildren.add(j);
        break;
      }
    }
    // A child with no host after it breaks the cut-order contract already — don't move anything.
    if (!hostOf.has(i)) return pass;
  }

  // A host turns with its hole-nested children as one rigid group, so only to
  // angles every child may take too. Locking hosts outright stopped earlier
  // sheets shrinking: hosts are usually a sheet's biggest parts, and turning
  // them is most of what compaction does there.
  const groupRotations = (hostIdx: number): number[] => {
    const host = sheetState.placements[hostIdx];
    const children = [...hostOf]
      .filter(([, h]) => h === hostIdx)
      .map(([c]) => ({ deg: sheetState.placements[c].rotationDeg, allowed: instanceTemplateForPart(partsById.get(sheetState.placements[c].partId)!).rotations }));
    const sameAngle = (a: number, b: number) => {
      const d = Math.abs(normalizeDeg(a) - normalizeDeg(b));
      return Math.min(d, 360 - d) < 1e-6;
    };
    return instanceTemplateForPart(partsById.get(host.partId)!).rotations.filter((deg) => {
      const turn = deg - host.rotationDeg;
      return children.every((c) => c.allowed.some((a) => sameAngle(a, c.deg + turn)));
    });
  };

  // How to build each item key's local shape at any rotation — memoised, so
  // every NFP request for a (key, rotation) pair hands `NfpCache` the
  // identical outline it requires.
  const shapeSource = new Map<string, { base: Polygon; pivot: Point; hull: boolean }>();
  const localShapes = new Map<string, Polygon>();
  const localShape = (key: string, deg: number): Polygon => {
    const memoKey = `${key}|${deg}`;
    let shape = localShapes.get(memoKey);
    if (!shape) {
      const src = shapeSource.get(key)!;
      const rotated = rotateAbout(src.base, deg, src.pivot);
      shape = src.hull ? convexHull(rotated) : rotated;
      localShapes.set(memoKey, shape);
    }
    return shape;
  };

  const items: CompactionItem[] = [];
  const itemPlacementIdx: number[] = [];
  for (let i = 0; i < sheetState.placements.length; i++) {
    if (hostOf.has(i)) continue;
    const placement = sheetState.placements[i];
    const part = partsById.get(placement.partId);
    if (!part) return pass;
    const baseSimplified = getBaseSimplifiedOutline(part, epsilon, baseSimplifiedCache);
    const pivot = centroid(part.outline);
    const rotations = hasChildren.has(i) ? groupRotations(i) : [...instanceTemplateForPart(part).rotations];
    if (!rotations.includes(placement.rotationDeg)) rotations.push(placement.rotationDeg);
    // A near-convex part is collision-checked as its hull (`verifyNoRealCollision`),
    // so the overlap search must see the hull too, or it parks neighbours in
    // notches the final check treats as solid.
    const collisionIsConcave = sheetState.placed[i].collisionIsConcave;
    // Distinct NFP-cache key for the hull stand-in — `NfpCache` keys on (partId, rotation) and rejects a second outline under the same key.
    const key = collisionIsConcave ? part.id : `${part.id}${HULL_KEY_SUFFIX}`;
    shapeSource.set(key, { base: baseSimplified, pivot, hull: !collisionIsConcave });
    const shapes: CompactionShape[] = rotations.map((deg) => {
      const local = localShape(key, deg);
      const bb = outlineBbox(local);
      return { rotationDeg: deg, local, minX: bb.minX, minY: bb.minY, maxX: bb.maxX, maxY: bb.maxY };
    });
    items.push({
      partId: key,
      hasBendLines: sheetState.placed[i].hasBendLines,
      shapes,
      shapeIdx: rotations.indexOf(placement.rotationDeg),
      x: placement.x,
      y: placement.y,
    });
    itemPlacementIdx.push(i);
  }

  // Hull shapes, grown by half the spacing each — the same growth `NfpCache` applies.
  const grownHulls = new Map<string, Polygon>();
  const grownHull = (partId: string, shape: CompactionShape, spacing: number): Polygon => {
    const key = `${partId}|${shape.rotationDeg}|${spacing}`;
    let hull = grownHulls.get(key);
    if (!hull) {
      hull = convexHull(spacing > 0 ? offsetPolygonOutwardMiter2(shape.local, spacing / 2) : shape.local);
      grownHulls.set(key, hull);
    }
    return hull;
  };

  /**
   * Turns compacted item positions into a pass with this sheet rebuilt,
   * or `null` when any part fails the true-outline check.
   */
  const materialize = (compactedItems: CompactionItem[]): NfpPassResult | null => {
    // Rebuild every placement on the sheet in its original array order.
    const newPlacements: Placement[] = sheetState.placements.map((p) => ({ ...p }));
    compactedItems.forEach((item, k) => {
      const i = itemPlacementIdx[k];
      const old = sheetState.placements[i];
      newPlacements[i] = { ...old, x: item.x, y: item.y, rotationDeg: item.shapes[item.shapeIdx].rotationDeg };
    });
    // Each child keeps its pose relative to its host: turned about the host's
    // pivot by the host's turn, then carried by the host's move.
    for (const [child, host] of hostOf) {
      const oldHost = sheetState.placements[host];
      const newHost = newPlacements[host];
      const turn = newHost.rotationDeg - oldHost.rotationDeg;
      const c = sheetState.placements[child];
      const hostPivot = centroid(partsById.get(oldHost.partId)!.outline);
      const childPivot = centroid(partsById.get(c.partId)!.outline);
      const [moved] = rotateAbout([{ x: childPivot.x + c.x, y: childPivot.y + c.y }], turn, { x: hostPivot.x + oldHost.x, y: hostPivot.y + oldHost.y });
      newPlacements[child] = {
        ...c,
        rotationDeg: normalizeDeg(c.rotationDeg + turn),
        x: moved.x + newHost.x - oldHost.x - childPivot.x,
        y: moved.y + newHost.y - oldHost.y - childPivot.y,
      };
    }
    const newPlaced = newPlacements.map((p, i) => {
      const part = partsById.get(p.partId)!;
      const old = sheetState.placed[i];
      return buildNfpPlacedInstance(p.partId, p.rotationDeg, p.x, p.y, part.outline, getBaseSimplifiedOutline(part, epsilon, baseSimplifiedCache), old.hasBendLines, old.collisionIsConcave);
    });

    // The overlap search works on simplified outlines; the exact true-outline
    // check (`verifyNoRealCollision`) is still the final word, part by part.
    // Hole-nested children aren't checked separately: each sits inside its
    // host's outer outline, which both the NFPs and `polygonsOverlap`'s
    // containment test treat as solid, so clearing the host clears its children.
    const free: NfpSheetState = { placed: [], placements: [] };
    const fits = (p: NfpPlacedInstance, dx: number, dy: number, localTrue: Polygon, localHull: Polygon): boolean => {
      const range = sheetBoundaryRange(p.localSimplifiedOutline, usableSheet.width, usableSheet.height);
      if (!range || dx < range.minX - FLOAT_EPSILON_MM || dx > range.maxX + FLOAT_EPSILON_MM || dy < range.minY - FLOAT_EPSILON_MM || dy > range.maxY + FLOAT_EPSILON_MM) return false;
      return verifyNoRealCollision(localTrue, localHull, p.collisionIsConcave, p.hasBendLines, dx, dy, free, usableSheet);
    };
    for (const i of itemPlacementIdx) {
      let p = newPlaced[i];
      const localTrue = translate(p.trueOutline, -p.dx, -p.dy);
      const localHull = convexHull(localTrue);
      if (!fits(p, p.dx, p.dy, localTrue, localHull)) {
        // Compaction leaves parts at exact contact on simplified outlines, so
        // a true gap can still miss the spacing by more than
        // CONTACT_TOLERANCE_MM (which `fits` already allows). One such pair
        // used to discard the whole compacted layout; a nudge of a few µm
        // clears it, and a part that needs more fails as before.
        const base = p;
        const nudge = COMPACTION_NUDGE_DIRECTIONS.find(([ux, uy]) => fits(base, base.dx + ux * COMPACTION_NUDGE_MM, base.dy + uy * COMPACTION_NUDGE_MM, localTrue, localHull));
        if (!nudge) return null;
        const ndx = nudge[0] * COMPACTION_NUDGE_MM;
        const ndy = nudge[1] * COMPACTION_NUDGE_MM;
        const part = partsById.get(p.partId)!;
        p = buildNfpPlacedInstance(p.partId, p.rotationDeg, p.dx + ndx, p.dy + ndy, part.outline, getBaseSimplifiedOutline(part, epsilon, baseSimplifiedCache), p.hasBendLines, p.collisionIsConcave);
        newPlaced[i] = p;
        newPlacements[i] = { ...newPlacements[i], x: p.dx, y: p.dy };
        // A host's children move with it by the same few µm.
        for (const [child, host] of hostOf) {
          if (host !== i) continue;
          const c = newPlacements[child];
          const childPart = partsById.get(c.partId)!;
          newPlacements[child] = { ...c, x: c.x + ndx, y: c.y + ndy };
          newPlaced[child] = buildNfpPlacedInstance(c.partId, c.rotationDeg, c.x + ndx, c.y + ndy, childPart.outline, getBaseSimplifiedOutline(childPart, epsilon, baseSimplifiedCache), newPlaced[child].hasBendLines, newPlaced[child].collisionIsConcave);
        }
      }
      free.placed.push(p);
      free.placements.push(newPlacements[i]);
    }

    const state: NfpSheetState = { placed: newPlaced, placements: newPlacements };
    const sheetsState = pass.sheetsState.slice();
    sheetsState[sheetIdx] = state;
    // `hostsAlreadyTouched` is keyed by state and placement identity — carry it over to the rebuilt objects.
    const hostsAlreadyTouched = new Map(pass.hostsAlreadyTouched);
    const touched = hostsAlreadyTouched.get(sheetState);
    hostsAlreadyTouched.delete(sheetState);
    if (touched) {
      const remapped = new Set<Placement>();
      sheetState.placements.forEach((p, i) => {
        if (touched.has(p)) remapped.add(newPlacements[i]);
      });
      hostsAlreadyTouched.set(state, remapped);
    }
    return { sheetsState, placedCount: pass.placedCount, hostsAlreadyTouched, unplacedInstances: pass.unplacedInstances };
  };

  let lastReportAt = -Infinity;
  // compactStrip keeps the shortest layout to shrink further, but one
  // shorter by less than the tie band can be wider, so the result is the
  // best-ranked layout that passed `materialize` — `pass` itself until one beats it.
  const rankOf = (p: NfpPassResult) => ({
    primary: totalUsedExtent([p.sheetsState[sheetIdx]], axisIsWidth),
    secondary: totalUsedExtent([p.sheetsState[sheetIdx]], !axisIsWidth),
    offcut: offcutSheet ? offcutCost(p.sheetsState[sheetIdx], offcutSheet) : null,
  });
  let kept = pass;
  let keptRank = rankOf(pass);
  const relativeNfps = new Map<string, Polygon[]>();
  compactStrip(items, {
    sheetWidth: usableSheet.width,
    sheetHeight: usableSheet.height,
    axisIsWidth,
    nfp: (stationary, moving, spacing) => {
      if (stationary.partId.endsWith(HULL_KEY_SUFFIX) && moving.partId.endsWith(HULL_KEY_SUFFIX)) {
        // Two convex shapes: A ⊕ (−B) is the hull of the vertex differences —
        // no Clipper call, and already a single merged region.
        const a = grownHull(stationary.partId, stationary.shape, spacing);
        const b = grownHull(moving.partId, moving.shape, spacing);
        const diffs: Point[] = [];
        for (const p of a) for (const q of b) diffs.push({ x: p.x - q.x, y: p.y - q.y });
        const hull = convexHull(diffs);
        return [area(hull) < 0 ? [...hull].reverse() : hull];
      }
      // Rotation-equivariant: with S at r1 and M at r2 (each rotated about its
      // own pivot), NFP = R(r1)·N + (pS − pM), where N is the NFP of S at 0°
      // and M at r2 − r1, shifted by −(pS − pM). One Minkowski sum per
      // rotation difference serves every (r1, r2) pair with that difference.
      const r1 = stationary.shape.rotationDeg;
      const delta = (((moving.shape.rotationDeg - r1) % 360) + 360) % 360;
      const pS = shapeSource.get(stationary.partId)!.pivot;
      const pM = shapeSource.get(moving.partId)!.pivot;
      const relKey = `${stationary.partId}|${moving.partId}|${delta}|${spacing}`;
      let rel = relativeNfps.get(relKey);
      if (!rel) {
        // Merged once: the raw Minkowski output can be several overlapping
        // paths, and depth must be measured to the union's boundary.
        rel = unionPolygons2(nfpCache.getOrCompute(
          { partId: stationary.partId, rotationDeg: 0, outline: localShape(stationary.partId, 0) },
          { partId: moving.partId, rotationDeg: delta, outline: localShape(moving.partId, delta) },
          spacing,
        )).map((path) => translate(path, pM.x - pS.x, pM.y - pS.y));
        relativeNfps.set(relKey, rel);
      }
      return rel.map((path) => translate(rotateAbout(path, r1, ORIGIN), pS.x - pM.x, pS.y - pM.y));
    },
    spacing: (a, b) => effectiveSpacing(a, b, usableSheet.spacing, usableSheet.bendClearance),
    rand: mulberry32(rngSeed),
    deadline,
    now,
    maxAttempts,
    stall: COMPACTION_STALL,
    accept: (candidate) => {
      const built = materialize(candidate);
      if (!built) return false;
      const rank = rankOf(built);
      const shorter = rank.primary < keptRank.primary - HEIGHT_TIE_EPSILON_MM;
      const tied = Math.abs(rank.primary - keptRank.primary) <= HEIGHT_TIE_EPSILON_MM;
      const byOffcut = tied && rank.offcut && keptRank.offcut ? compareOffcut(rank.offcut, keptRank.offcut) : 0;
      if (shorter || (tied && (byOffcut < 0 || (byOffcut === 0 && rank.secondary < keptRank.secondary)))) {
        kept = built;
        keptRank = rank;
        // Throttled by real time — it paces the UI, not the search budget.
        if (onProgress && Date.now() - lastReportAt >= PROGRESS_REPORT_INTERVAL_MS) {
          lastReportAt = Date.now();
          onProgress(built);
        }
      }
      return true;
    },
  });
  return kept;
}

/**
 * Moves parts from sheets after `targetIdx` onto sheet `targetIdx` wherever
 * the ordinary placement search (`findBestFit`) now finds room, trailing
 * sheet first, then tries anything still unplaced. Run right after that
 * sheet was compacted: the greedy pass already tried each of these parts
 * there and failed, so only the space compaction freed can take them.
 * Hole-nested children and hosts carrying them stay put — they move as a
 * group, which `findBestFit` doesn't model. Mutates `pass` in place; a sheet
 * it empties stays as an empty entry, dropped at final assembly.
 */
function pullForwardOntoSheet(
  pass: NfpPassResult,
  targetIdx: number,
  partsById: Map<string, Part>,
  parts: Part[],
  usableSheet: SheetConfig,
  epsilon: number,
  baseSimplifiedCache: Map<string, Polygon>,
  nfpCache: NfpCache,
  axisIsWidth: boolean,
  deadline: number,
  now: () => number,
): void {
  const target = pass.sheetsState[targetIdx];
  const place = (instance: Instance, part: Part): boolean => {
    const fit = findBestFit(target, instance, part, usableSheet, epsilon, baseSimplifiedCache, nfpCache, true, axisIsWidth);
    if (!fit) return false;
    commitPlacement(target, instance, fit, getBaseSimplifiedOutline(part, epsilon, baseSimplifiedCache));
    return true;
  };

  for (let si = pass.sheetsState.length - 1; si > targetIdx; si--) {
    const state = pass.sheetsState[si];
    const rigid = new Set<number>();
    for (let i = 0; i < state.placements.length; i++) {
      if (!state.placements[i].nestedInHoleOfPartId) continue;
      rigid.add(i);
      for (let j = i + 1; j < state.placements.length; j++) {
        if (!state.placements[j].nestedInHoleOfPartId) {
          rigid.add(j);
          break;
        }
      }
    }
    const movable = state.placements
      .map((placement, i) => ({ placement, extent: axisIsWidth ? state.placed[i].bbox.maxX : state.placed[i].bbox.maxY }))
      .filter((_, i) => !rigid.has(i))
      .sort((a, b) => b.extent - a.extent);
    for (const { placement } of movable) {
      if (now() >= deadline) return;
      const part = partsById.get(placement.partId);
      if (!part) continue;
      const [instance] = instancesFromPlacements([placement], parts);
      if (!instance || !place(instance, part)) continue;
      const idx = state.placements.indexOf(placement);
      if (idx === -1) throw new Error('pullForwardOntoSheet: a placement it just moved is missing from its own sheet — this should be unreachable.');
      state.placements.splice(idx, 1);
      state.placed.splice(idx, 1);
    }
  }

  for (const instance of pass.unplacedInstances.slice()) {
    if (now() >= deadline) return;
    const part = partsById.get(instance.partId);
    if (!part || !place(instance, part)) continue;
    pass.unplacedInstances.splice(pass.unplacedInstances.indexOf(instance), 1);
    pass.placedCount++;
  }
}

/** Share of the compaction budget spent on the sheets before the last, when a job uses several. */
const EARLIER_SHEETS_COMPACTION_SHARE = 0.5;

/**
 * Compacts every sheet but the last, each followed by `pullForwardOntoSheet`,
 * splitting the time by each sheet's wasted area (used strip minus part
 * area) — the sheets with the most slack get the most search. A shorter
 * earlier sheet saves nothing by itself; parts pulled onto it from later
 * sheets are what shorten or empty the tail.
 */
function compactEarlierSheets(
  pass: NfpPassResult,
  partsById: Map<string, Part>,
  parts: Part[],
  usableSheet: SheetConfig,
  epsilon: number,
  baseSimplifiedCache: Map<string, Polygon>,
  nfpCache: NfpCache,
  axisIsWidth: boolean,
  deadline: number,
  rngSeed: number,
  now: () => number,
  maxAttempts?: number,
  onProgress?: (pass: NfpPassResult) => void,
): NfpPassResult {
  const earlierCount = pass.sheetsState.length - 1;
  const crossWidth = axisIsWidth ? usableSheet.height : usableSheet.width;
  const waste = pass.sheetsState.slice(0, earlierCount).map((state) => {
    const partArea = state.placed.reduce((sum, p) => sum + Math.abs(area(p.trueOutline)), 0);
    return Math.max(1, totalUsedExtent([state], axisIsWidth) * crossWidth - partArea);
  });

  let current = pass;
  for (let k = 0; k < earlierCount; k++) {
    const start = now();
    if (start >= deadline) break;
    const sheetDeadline = k === earlierCount - 1 ? deadline : start + (deadline - start) * (waste[k] / waste.slice(k).reduce((sum, w) => sum + w, 0));
    current = compactSheet(current, k, partsById, usableSheet, epsilon, baseSimplifiedCache, nfpCache, axisIsWidth, sheetDeadline, rngSeed + k, now, maxAttempts, onProgress);
    pullForwardOntoSheet(current, k, partsById, parts, usableSheet, epsilon, baseSimplifiedCache, nfpCache, axisIsWidth, deadline, now);
  }
  return current;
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
function totalUsedExtent(sheetsState: NfpSheetState[], axisIsWidth: boolean): number {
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

/** `(unplacedCount, sheetsUsed, primaryExtent, secondaryExtent)` — all four lower-is-better, compared lexicographically. `unplacedCount` (not raw `placedCount`) so it reads the same direction as the other three ("less of this is better"), per the LAHC optimizer's own framing below. `secondaryExtent` is a tie-break UNDER `primaryExtent`, not a peer to it — the primary goal (matching a competitor's own reported metric, along whichever axis this job treats as primary) always comes first; the secondary extent only ever decides between two arrangements that already tie on everything ahead of it. */
interface PassCost {
  unplaced: number;
  /** Sum of `areaValue` over every still-unplaced instance — found directly, not assumed: once `unplaced` itself plateaus at some positive constant across LAHC iterations (the common case once a job has 1-2 instances nothing can place anywhere), `compareCost` had NO gradient left at all for `optimizeSequence` to climb — every candidate tied on `unplaced` regardless of which specific unplaced instance the mutation tried moving. This term rewards shrinking the unplaced set by AREA even while its COUNT holds steady, giving the search something real to act on. */
  unplacedArea: number;
  sheets: number;
  primaryExtent: number;
  secondaryExtent: number;
  /** Area-weighted mean bbox-centre position along the primary axis, on the last sheet — see `searchCompare`. */
  gravity: number;
  /** The last sheet's offcut — see `compareCost`. */
  offcut: OffcutCost;
}

/** Same tolerance philosophy as `HEIGHT_TIE_EPSILON_MM`, scaled to an area (mm²) instead of a length — absorbs float noise between two passes over the exact same unplaced set without masking a real difference. */
const UNPLACED_AREA_TIE_EPSILON_MM2 = 1;

/**
 * The last sheet holding parts. Extents are ranked on it alone: earlier
 * sheets are used whole, and taking the furthest extent over every sheet let
 * a full first sheet set it, so layouts of a multi-sheet job all tied
 * whatever their last sheet — the one whose offcut is kept.
 */
function lastUsedSheet(sheetsState: NfpSheetState[]): NfpSheetState[] {
  const last = [...sheetsState].reverse().find((state) => state.placed.length > 0);
  return last ? [last] : [];
}

function passCost(result: NfpPassResult, requested: number, axisIsWidth: boolean, sheet: SheetConfig): PassCost {
  const last = lastUsedSheet(result.sheetsState);
  return {
    unplaced: requested - result.placedCount,
    unplacedArea: result.unplacedInstances.reduce((sum, inst) => sum + inst.areaValue, 0),
    // Pull-forward empties sheets in place and they are dropped only at assembly.
    sheets: result.sheetsState.filter((state) => state.placed.length > 0).length,
    primaryExtent: totalUsedExtent(last, axisIsWidth),
    secondaryExtent: totalUsedExtent(last, !axisIsWidth),
    gravity: areaWeightedMeanPrimary(result.sheetsState, axisIsWidth),
    offcut: last.length > 0 ? offcutCost(last[0], sheet) : { remnant: sheet.width * sheet.height, stair: 0 },
  };
}

/** Last non-empty sheet only — pooling every sheet would reward moving material onto a later sheet instead of packing the one whose leftover becomes the remnant. */
function areaWeightedMeanPrimary(sheetsState: NfpSheetState[], axisIsWidth: boolean): number {
  const last = [...sheetsState].reverse().find((state) => state.placed.length > 0);
  if (!last) return 0;
  let weighted = 0;
  let total = 0;
  for (const p of last.placed) {
    const a = Math.abs(area(p.trueOutline));
    const centre = axisIsWidth ? (p.bbox.minX + p.bbox.maxX) / 2 : (p.bbox.minY + p.bbox.maxY) / 2;
    weighted += a * centre;
    total += a;
  }
  return total > 0 ? weighted / total : 0;
}

/**
 * What `optimizeSequence` steers by — `compareCost` still decides the result
 * it returns. On the open sheet most layouts tie on `primaryExtent` (one
 * tall part sets it), so a search that only accepts on that has no gradient
 * and stalls. Adding the area-weighted mean position along the primary
 * axis (`gravity`) rewards layouts that pack material toward the sheet's
 * start, which is what eventually pulls the extent down. Measured on a real 34-part job (1250×2500): used length
 * 2026.3 → 1963.9 mm in the default budget. Weighting `gravity` ×0.5 tied
 * ×1; ×2 lost most of the gain. Steering by the offcut `compareCost` ranks
 * by was tried and dropped: its plateaus take the gradient away (fixtures ×9
 * at equal work: two of four seeds left a smaller offcut).
 */
function searchCompare(a: PassCost, b: PassCost): number {
  if (a.unplaced !== b.unplaced) return a.unplaced - b.unplaced;
  if (Math.abs(a.unplacedArea - b.unplacedArea) > UNPLACED_AREA_TIE_EPSILON_MM2) return a.unplacedArea - b.unplacedArea;
  if (a.sheets !== b.sheets) return a.sheets - b.sheets;
  const diff = (a.primaryExtent + a.gravity) - (b.primaryExtent + b.gravity);
  // Float-noise band only — without it, equivalent layouts summed in a
  // different order read as progress and defeat the stall rule. Not
  // `HEIGHT_TIE_EPSILON_MM`: the sub-millimetre `gravity` gains this search
  // steers by would all read as ties (measured: the real job falls back to
  // 2026.3 mm after 28 layouts).
  return Math.abs(diff) > FLOAT_EPSILON_MM ? diff : 0;
}

/**
 * Negative when `a` is better than `b`, positive when worse, `0` on an exact
 * tie. Found via a real regression, caught before this shipped: without
 * `secondaryExtent`, a real U-cavity-threading arrangement (the OTHER part
 * nested inside a much taller neighbor's own cavity) and a "parked off to
 * the side" alternative tied EXACTLY on `(unplaced, sheets, primaryExtent)`
 * — the taller neighbor sets the sheet's own ceiling regardless of where
 * the smaller part goes — so `optimizeSequence`'s own strict-improvement
 * rule for `best` never accepted the (objectively nicer, genuinely more
 * compact) cavity arrangement, even though its own `current` wandered there
 * via LAHC's looser acceptance rule. `secondaryExtent` breaks that tie
 * correctly: a part parked outside its neighbor's footprint always pushes
 * the sheet's own extent along that OTHER axis out further than one nested
 * inside it.
 *
 * Within the length band, the offcut the last sheet leaves (`compareOffcut`)
 * decides before the extent across: where one part fixes the length, it
 * tells a layout whose other parts sit low beside that part from one that
 * strings them out. Ranking the offcut ahead of the length was tried and
 * dropped: it kept a layout 29 mm longer for a 0.001 m² larger offcut, which
 * `settleLastSheet` then did less with (27-part acrylic job, default seed:
 * 2.855 m² against 2.872 with the length first).
 */
function compareCost(a: PassCost, b: PassCost): number {
  if (a.unplaced !== b.unplaced) return a.unplaced - b.unplaced;
  if (Math.abs(a.unplacedArea - b.unplacedArea) > UNPLACED_AREA_TIE_EPSILON_MM2) return a.unplacedArea - b.unplacedArea;
  if (a.sheets !== b.sheets) return a.sheets - b.sheets;
  if (Math.abs(a.primaryExtent - b.primaryExtent) > HEIGHT_TIE_EPSILON_MM) return a.primaryExtent - b.primaryExtent;
  return compareOffcut(a.offcut, b.offcut) || a.secondaryExtent - b.secondaryExtent;
}

function promoteToFront(ordering: Instance[], toPromote: Instance[]): Instance[] {
  const promotedSet = new Set(toPromote);
  const rest = ordering.filter((inst) => !promotedSet.has(inst));
  return [...toPromote, ...rest];
}

/** Moves `toInsert` to right after whatever currently sits at `afterIndex` (clamped to the ordering's own length) — used by `buildConcaveHostSeeds` to pair a concave host with the largest-area part without disturbing everything else's relative order. */
function insertAfterIndex(ordering: Instance[], toInsert: Instance, afterIndex: number): Instance[] {
  const withoutInsert = ordering.filter((inst) => inst !== toInsert);
  const at = Math.min(afterIndex + 1, withoutInsert.length);
  return [...withoutInsert.slice(0, at), toInsert, ...withoutInsert.slice(at)];
}

/**
 * Deterministic seed orderings tried as `optimizeSequence`'s very first
 * iterations, before any random mutation — found via a real competitor gap:
 * area-descending ordering alone can place a genuinely concave host (e.g.
 * `XY_Stage_Sheetmetal`'s own U-cavity) LATE in the sequence relative to
 * other large parts, so by the time the host is placed, nothing large is
 * left needing its cavity — those parts already landed elsewhere, often at
 * the opposite end of the sheet. Moving the single most-concave instance
 * (`hullArea - area`, largest) toward the FRONT of the sequence gives it a
 * chance to be placed early, so the main search's own candidate pool (which
 * already supports threading into a previously-placed host's concave
 * notch — see the file header's Phase 3 note) gets a real shot at nesting
 * a still-large remaining part inside it.
 *
 * Returns `[]` (no seeding) when nothing in the job is genuinely concave —
 * a seed built from a merely-slightly-concave instance wouldn't expose any
 * real cavity worth testing, and would just cost a pass for no benefit.
 *
 * Exported for `tests/unit/nestNFPScoring.test.ts` only — a direct, isolated
 * unit test of the gating/seed-construction logic, same reasoning as
 * `scoreCandidate`'s own export. Not on the public barrel.
 */
export function buildConcaveHostSeeds(baseOrdering: Instance[]): Instance[][] {
  // `collisionIsConcave` (precomputed per instance, same `CONCAVITY_AREA_RATIO`
  // threshold `findBestFit`'s own collision pre-filter uses) gates
  // ELIGIBILITY — found directly, not assumed: a naive "hullArea > area"
  // check let a nearly-convex part (e.g. a flat plate with only a few bolt
  // holes, hullArea ~1.3% over area) qualify as "the most concave instance,"
  // spending 2-3 real passes seeding a cavity that's too shallow to ever
  // matter. `concavityOf` still ranks WHICH genuinely-concave instance is
  // most worth seeding first, among those that already pass the gate.
  const concaveCandidates = baseOrdering.filter((inst) => inst.collisionIsConcave);
  if (concaveCandidates.length === 0) return [];
  if (baseOrdering.length < 2) return [];
  const concavityOf = (inst: Instance) => Math.abs(area(convexHull(inst.outline))) - inst.areaValue;
  const sortedByConcavity = [...concaveCandidates].sort((a, b) => concavityOf(b) - concavityOf(a));
  const mostConcave = sortedByConcavity[0];
  const secondConcave = sortedByConcavity.find((inst) => inst !== mostConcave && inst.partId !== mostConcave.partId) ?? null;

  const seeds: Instance[][] = [
    promoteToFront(baseOrdering, [mostConcave]), // the concave host first, ahead of everything (including the largest-area part)
    insertAfterIndex(baseOrdering, mostConcave, 0), // the concave host right after whatever's currently first (the largest-area part under area-descending)
  ];
  if (secondConcave) seeds.push(promoteToFront(baseOrdering, [mostConcave, secondConcave])); // both of the two most-concave hosts first, for a job with more than one real cavity
  return seeds;
}

/**
 * Deterministic PRNG (mulberry32) — seeded so every optimizer run, benchmark,
 * and test is byte-for-byte reproducible; this file otherwise has no random
 * behavior anywhere, and the sequence optimizer below is the first thing
 * that needs one.
 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Swap two distinct positions — the cheapest, most general mutation; 50% weight, see `optimizeSequence`'s own comment for the full mix. */
function swapMutation(sequence: Instance[], rand: () => number): Instance[] {
  const next = sequence.slice();
  const i = Math.floor(rand() * next.length);
  let j = Math.floor(rand() * next.length);
  if (j === i) j = (j + 1) % next.length;
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

/**
 * Moves whichever instance sits at the globally highest placed extent ALONG
 * THE PRIMARY AXIS (`bbox.maxX` for a landscape sheet, `bbox.maxY` for
 * portrait — across every sheet) to a random position near the front of
 * the sequence — targets the specific thing that sets `totalUsedExtent`
 * along that axis, on the theory that trying it EARLIER (before the floor
 * below it fills up with other parts) gives it a real shot at interlocking
 * into a concave neighbor instead of being forced to stack on top of
 * whatever's already there. 30% weight.
 */
function promoteTopOffenderMutation(sequence: Instance[], current: NfpPassResult, rand: () => number, axisIsWidth: boolean): Instance[] {
  // Targets the unplaced-area plateau directly (see `PassCost.unplacedArea`'s
  // own comment): while anything is unplaced, trying to move the biggest
  // unplaced offender earlier (before the floor fills up with smaller parts)
  // is a strictly more relevant mutation than chasing the tallest ALREADY-
  // PLACED part — the logic below this branch has nothing to say about
  // unplaced instances at all, since it only ever looks at `state.placed`.
  if (current.unplacedInstances.length > 0) {
    let biggestUnplaced = current.unplacedInstances[0];
    for (const inst of current.unplacedInstances) {
      if (inst.areaValue > biggestUnplaced.areaValue) biggestUnplaced = inst;
    }
    const withoutOffender = sequence.filter((inst) => inst !== biggestUnplaced);
    if (withoutOffender.length !== sequence.length) {
      const quartileLen = Math.max(1, Math.ceil(sequence.length * 0.25));
      const insertAt = Math.floor(rand() * Math.min(quartileLen, withoutOffender.length + 1));
      return [...withoutOffender.slice(0, insertAt), biggestUnplaced, ...withoutOffender.slice(insertAt)];
    }
  }

  let worstPartId: string | null = null;
  let worstPrimary = -Infinity;
  for (const state of current.sheetsState) {
    for (let i = 0; i < state.placed.length; i++) {
      const primary = axisIsWidth ? state.placed[i].bbox.maxX : state.placed[i].bbox.maxY;
      if (primary > worstPrimary) {
        worstPrimary = primary;
        worstPartId = state.placements[i].partId;
      }
    }
  }
  if (worstPartId === null) return sequence.slice();
  const offender = sequence.find((inst) => inst.partId === worstPartId);
  if (!offender) return sequence.slice();
  const promoted = promoteToFront(sequence, [offender]);
  // Not always index 0 — a single promoted-to-front tiny part can fragment
  // the floor (nothing left to anchor a shelf against), same reasoning the
  // old overflow-perturbation design used for its own 3 fixed positions.
  const insertAt = Math.floor(rand() * Math.min(4, promoted.length));
  if (insertAt === 0) return promoted;
  const withoutOffender = promoted.slice(1);
  return [...withoutOffender.slice(0, insertAt), offender, ...withoutOffender.slice(insertAt)];
}

/** Reverses a short (2-4 instance) contiguous run — the only mutation that changes RELATIVE order among several instances at once rather than moving just one. 20% weight. */
function reverseSubsequenceMutation(sequence: Instance[], rand: () => number): Instance[] {
  const next = sequence.slice();
  if (next.length < 2) return next;
  const len = Math.min(next.length, 2 + Math.floor(rand() * 3)); // 2..4
  const start = Math.floor(rand() * (next.length - len + 1));
  const slice = next.slice(start, start + len).reverse();
  next.splice(start, len, ...slice);
  return next;
}

function mutateSequence(sequence: Instance[], current: NfpPassResult, rand: () => number, axisIsWidth: boolean): Instance[] {
  const r = rand();
  if (r < 0.5) return swapMutation(sequence, rand);
  if (r < 0.8) return promoteTopOffenderMutation(sequence, current, rand, axisIsWidth);
  return reverseSubsequenceMutation(sequence, rand);
}

/** Circular-history length for Late Acceptance Hill Climbing — a candidate is accepted if it's no worse than the current state OR no worse than the state from exactly this many iterations ago, letting the search tolerate occasional slightly-worse moves (how LAHC escapes local optima) without needing simulated annealing's own temperature schedule. 5 is LAHC's own commonly-cited starting value, not derived from this job's own numbers — a starting point, not a tuned optimum, same spirit as this file's other constants. */
const LAHC_HISTORY_LENGTH = 5;

/**
 * Default wall-clock budget scales with job size instead of a flat constant
 * — found directly, not assumed: a flat 15s budget (right for a real
 * 31-part job, where the LAHC loop against a warm `NfpCache` genuinely
 * needs that room) made a trivial 2-5 instance auto-routed job wait the
 * full 15s too, even though its whole search space is explored in a tiny
 * fraction of that. Thresholds are starting points, not derived optima,
 * same spirit as this file's other tuned constants. Configurable via
 * `NestNFPOptions.timeBudgetMs` so a caller (or a test) can always override
 * this regardless of job size.
 *
 * Above 15 instances the budget is a ceiling, not a target: the sequence
 * search ends itself once it stalls (`lahcStagnationLimit`), and compaction
 * once its gains get small (`COMPACTION_STALL`). It must be long enough for
 * that to happen — each layout is a full re-placement (seconds cold, under a
 * second warm), and a budget that only fits a handful of them returns
 * whatever luck gave. Measurements: PROGRESS.md, session 42.
 *
 * 72 s: enough for a real 34-part job's search to level off, now that
 * quarter-turn NFP reuse (`NfpCache`) makes each layout cheaper; measured
 * against the earlier budgets in PROGRESS.md (2026-12-03, 2026-12-04).
 * Callers stream progress (`onImprovement`), so the wait shows improving
 * layouts and can be stopped with the best kept.
 */
function defaultTimeBudgetMs(requested: number): number {
  if (requested <= 6) return 1500;
  if (requested <= 15) return 5000;
  return 72000;
}

/**
 * Stop the LAHC loop early once `best` hasn't improved in this many
 * consecutive iterations — most of a job's achievable improvement is found
 * early; burning the rest of a large budget on a search that's already
 * converged just delays the result for no benefit. Doesn't apply to the
 * time budget itself, only to `optimizeSequence`'s own loop — a job that's
 * still actively improving keeps going right up to the deadline regardless.
 *
 * Scales with job size — found directly, not assumed: a flat `10` cut a
 * real 30+ instance job off after only a few seconds of its full
 * budget, well before the search had actually converged (a larger job's
 * mutation space is bigger, so 10 non-improving tries in a row is far less
 * conclusive evidence of convergence than it is for a 10-instance job).
 */
function lahcStagnationLimit(requested: number): number {
  return requested <= 15 ? 10 : 25;
}

/**
 * Time-budgeted Late Acceptance Hill Climbing over the part PERMUTATION
 * (not the placement search itself, which `runOneNfpPass` still owns
 * unchanged) — replaces the old fixed 2-ordering + overflow-perturbation +
 * bonus-concavity-pass design, found (via a real competitor comparison) to
 * plateau well short of what a real sequence search can reach. Each
 * iteration mutates `current`'s own sequence (50% swap, 30% promote the
 * current pass's own worst-Y offender, 20% reverse a short run — see each
 * mutation's own comment), re-runs the full placement search against it
 * (reusing the SAME shared `NfpCache` passed in — a warm pass measures
 * ~750ms on the real 31-part job, not the ~3s pass #1 pays cold), and
 * accepts it as the new `current` under the standard LAHC rule, judged by
 * `searchCompare`: no worse than `current` OR no worse than
 * `history[iter % L]` (the cost exactly L iterations ago). The global `best` is tracked completely separately from
 * `current` — LAHC's whole point is that `current` can wander to something
 * slightly worse to escape a local optimum, so the actual best-ever result
 * must never be allowed to regress just because the search moved on.
 * Deterministic (`mulberry32(rngSeed)`; 42 unless `NestNFPOptions.seed`
 * is set) so a benchmark or test run is exactly
 * reproducible, not a different result every invocation.
 */
function optimizeSequence(
  initialSequence: Instance[],
  initialPass: NfpPassResult,
  requested: number,
  deadline: number,
  runPass: (label: string, instances: Instance[]) => NfpPassResult,
  axisIsWidth: boolean,
  sheet: SheetConfig,
  seeds: Instance[][] = [],
  rngSeed = 42,
  now: () => number = Date.now,
  maxLayouts = Infinity,
  onBest?: (pass: NfpPassResult) => void,
): NfpPassResult {
  const rand = mulberry32(rngSeed);
  let best = initialPass;
  let bestCost = passCost(best, requested, axisIsWidth, sheet);
  let current = initialPass;
  let currentCost = bestCost;
  let currentSequence = initialSequence;
  let bestSearchCost = bestCost;
  const history: PassCost[] = new Array(LAHC_HISTORY_LENGTH).fill(bestCost);
  let iter = 0;
  let sinceImprovement = 0;
  const stagnationLimit = lahcStagnationLimit(requested);

  while (now() < deadline && sinceImprovement < stagnationLimit && iter < maxLayouts) {
    // The first few iterations try `seeds` (deterministic concave-host
    // orderings — see `buildConcaveHostSeeds`) before falling through to
    // random mutation; they go through the exact same acceptance/best-
    // tracking rules as any other candidate, just with a specific starting
    // point instead of a mutation of `currentSequence`.
    const candidateSequence = iter < seeds.length ? seeds[iter] : mutateSequence(currentSequence, current, rand, axisIsWidth);
    const candidatePass = runPass(iter < seeds.length ? `lahc-seed-${iter}` : `lahc-iter-${iter}`, candidateSequence);
    const candidateCost = passCost(candidatePass, requested, axisIsWidth, sheet);

    // Progress on either measure keeps the search alive — the stall rule
    // must not end a search that is still lowering `gravity`.
    const improvesSearch = searchCompare(candidateCost, bestSearchCost) < 0;
    if (improvesSearch) bestSearchCost = candidateCost;
    if (compareCost(candidateCost, bestCost) < 0) {
      best = candidatePass;
      bestCost = candidateCost;
      onBest?.(best);
      sinceImprovement = 0;
    } else if (improvesSearch) {
      sinceImprovement = 0;
    } else {
      sinceImprovement++;
    }

    const historySlot = iter % LAHC_HISTORY_LENGTH;
    if (searchCompare(candidateCost, history[historySlot]) <= 0 || searchCompare(candidateCost, currentCost) <= 0) {
      current = candidatePass;
      currentCost = candidateCost;
      currentSequence = candidateSequence;
    }
    history[historySlot] = currentCost;
    iter++;
  }

  // `compareCost`'s tie bands make it non-transitive: a chain of "better
  // within 1 mm" steps can drift past the starting layout. Enforce the
  // never-worse-than-the-anchor guarantee directly.
  return compareCost(bestCost, passCost(initialPass, requested, axisIsWidth, sheet)) > 0 ? initialPass : best;
}

/** Share of the post-anchor budget the sequence search gets; `compactSheet` gets whatever it leaves (it stops early on a stall). */
const SEQUENCE_SEARCH_BUDGET_SHARE = 0.3;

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
  /** Wall-clock budget, in ms, for the whole multi-start search — see `defaultTimeBudgetMs` for the adaptive-by-job-size default used when this is omitted. Pass #1 always runs regardless of this value (there must always be a real result); every later pass checks the deadline before starting, never mid-pass. */
  timeBudgetMs?: number;
  /** Fires once per ordering/perturbation pass actually run — purely an observability hook (benchmarking, debugging cache amortization), never consulted by `nestNFP` itself. Omit it in production call sites; every existing caller already does. */
  onPassComplete?: (telemetry: NestNFPPassTelemetry) => void;
  /** Time source for the budget, in ms; defaults to `Date.now`. Benchmarks freeze it (`() => 0`) and bound the search with `workLimits` instead. */
  clock?: () => number;
  /**
   * Caps on search work, for reproducible benchmarks: with a frozen `clock`
   * (e.g. `() => 0`) and a fixed `seed`, the same job gives the same layout
   * on any machine. A wall-clock budget can't: the search is chaotic, and
   * one more or one fewer iteration sends it down a different path.
   */
  workLimits?: { layouts?: number; compactionAttempts?: number };
  /**
   * Called with each better layout found while the search runs (the first
   * pass, a better order, a verified compaction), so a UI can show progress
   * and keep the best so far if the run is stopped. Every reported layout has
   * passed the true-outline check; the returned result is still final. It
   * skips the hole backfill and peak relocation that only the final result
   * gets, so the returned result can be slightly better than the last report.
   */
  onImprovement?: (result: NestResult) => void;
  /** Seeds the sequence search and compaction. Omitted gives the fixed default streams, so the same job and budget reproduce the same layout; different seeds give independent searches whose best result can be kept. */
  seed?: number;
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
  const now = options?.clock ?? Date.now;
  const deadline = now() + (options?.timeBudgetMs ?? defaultTimeBudgetMs(requested));
  // Native axis-aware packing, computed once from the job's own sheet
  // dimensions — a landscape sheet (`width > height`, e.g. a 2500x1250
  // strip-feed job) packs along its own long (X) axis instead of its short
  // (Y) one; a portrait or square sheet keeps the original Y-primary
  // behavior. No coordinate transform and no touching of any part's own
  // `rotationDeg` anywhere — see `findBestFit`'s own `primaryOf` comment
  // for why every Y-primary decision in this file is threaded through this
  // single flag instead.
  const axisIsWidth = sheet.width > sheet.height;

  const partsById = new Map(parts.map((p) => [p.id, p]));
  const holeStatsByPart = computeHoleStatsByPart(parts);
  const baseSimplifiedCache = new Map<string, Polygon>();
  // Shared across every ordering/perturbation pass below — the whole point
  // of multi-start here (unlike `nestBLF`'s, where each ordering is cheap
  // enough alone not to need this): every pass explores the same fixed
  // universe of `(partId, rotation)` pairs, so an NFP computed by an
  // earlier pass is reused by every later one instead of recomputed.
  const nfpCache = new NfpCache();

  // `ORDERING_STRATEGIES[0]` is area-descending, shared with `nestBLF` — the
  // LAHC loop below mutates away from this starting sequence, it doesn't
  // need alternate starting orderings the old design tried separately.
  const areaDescOrdering = expandInstancesRaw(parts).sort(ORDERING_STRATEGIES[0]);

  function runPass(label: string, instances: Instance[], usePocketScoring: boolean): NfpPassResult {
    const t0 = performance.now();
    const before = nfpCache.stats;
    const result = runOneNfpPass(instances, parts, partsById, usableSheet, epsilon, baseSimplifiedCache, nfpCache, maxSheets, usePocketScoring, axisIsWidth, holeStatsByPart);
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

  // Pass #1 is always area-descending in PURE-BLF mode — the exact
  // pre-Phase-3 (Phase 2) algorithm, unconditionally, regardless of the time
  // budget. This is the non-regression guarantee's anchor: `optimizeSequence`
  // below tracks its own `best` starting from this result, so the final
  // output can never be worse than what this single pass alone would have
  // produced.
  const anchorPass = runPass('area-desc/pure-blf', areaDescOrdering, false);
  // Compaction hands over every layout it keeps, and those can rank below
  // what the sequence search already reported, so only a better one is passed on.
  let reportedCost: PassCost | null = null;
  const report = (pass: NfpPassResult) => {
    if (!options?.onImprovement || pass.placedCount === 0) return;
    const cost = passCost(pass, requested, axisIsWidth, sheet);
    if (reportedCost && compareCost(cost, reportedCost) >= 0) return;
    reportedCost = cost;
    options.onImprovement({
      sheets: pass.sheetsState
        .filter((state) => state.placements.length > 0)
        .map((state) => ({ placements: state.placements.map((p) => ({ ...p, x: p.x + borderGap, y: p.y + borderGap })) })),
      requested,
      placed: pass.placedCount,
      failureReason: null,
    });
  };
  report(anchorPass);

  // Everything after the anchor pass is pocket-scored — LAHC mutates the
  // SEQUENCE, Phase 3's scoring still decides placement quality within each
  // sequence it tries.
  let best = anchorPass;
  const compactionSeed = options?.seed === undefined ? 1439 : options.seed ^ 0x5bd1e995;
  const onCompacted = options?.onImprovement ? report : undefined;
  if (now() < deadline) {
    const concaveHostSeeds = buildConcaveHostSeeds(areaDescOrdering);
    const searchStart = now();
    const sequenceDeadline = searchStart + (deadline - searchStart) * SEQUENCE_SEARCH_BUDGET_SHARE;
    best = optimizeSequence(areaDescOrdering, anchorPass, requested, sequenceDeadline, (label, instances) => runPass(label, instances, true), axisIsWidth, sheet, concaveHostSeeds, options?.seed === undefined ? 42 : options.seed, now, options?.workLimits?.layouts, report);
    if (best.sheetsState.length > 1) {
      const compactionStart = now();
      const earlierDeadline = compactionStart + (deadline - compactionStart) * EARLIER_SHEETS_COMPACTION_SHARE;
      best = compactEarlierSheets(best, partsById, parts, usableSheet, epsilon, baseSimplifiedCache, nfpCache, axisIsWidth, earlierDeadline, compactionSeed, now, options?.workLimits?.compactionAttempts, onCompacted);
      best = { ...best, sheetsState: best.sheetsState.filter((state) => state.placements.length > 0) };
    }
  }
  // Runs even when the budget is spent (up to END_PASS_GRACE_MS past it): it runs once and can only help.
  fillHolesAndPockets(best, parts, partsById, usableSheet, epsilon, baseSimplifiedCache, nfpCache, axisIsWidth, now, deadline);
  best = { ...best, sheetsState: best.sheetsState.filter((state) => state.placements.length > 0) };
  report(best);
  if (now() < deadline) {
    best = compactSheet(best, best.sheetsState.length - 1, partsById, usableSheet, epsilon, baseSimplifiedCache, nfpCache, axisIsWidth, deadline, compactionSeed, now, options?.workLimits?.compactionAttempts, onCompacted, sheet);
  }

  // Applied once, to the final winning pass only — see
  // `backfillTopIntoHoles`'s own comment for why this is deliberately NOT
  // run inside every ordering attempt the way `nestBLF.ts`'s equivalent is.
  backfillTopIntoHoles(best.sheetsState, best.hostsAlreadyTouched, parts, usableSheet, epsilon, baseSimplifiedCache, axisIsWidth);
  const nonEmptySheets = best.sheetsState.filter((state) => state.placements.length > 0);
  // Runs on the FINAL, post-backfill skyline — a backfilled hole can shift
  // which placement is actually the tallest, so this must see the up-to-date
  // picture, not a stale pre-backfill one.
  compactSkylinePeaks(nonEmptySheets, parts, usableSheet, epsilon, baseSimplifiedCache, nfpCache, axisIsWidth);
  if (nonEmptySheets.length > 0) {
    settleLastSheet(nonEmptySheets[nonEmptySheets.length - 1], partsById, usableSheet, sheet, epsilon, baseSimplifiedCache, nfpCache, axisIsWidth, now, Math.max(deadline, now() + END_PASS_GRACE_MS));
  }

  const sheets: NestSheet[] = nonEmptySheets.map((state) => ({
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
