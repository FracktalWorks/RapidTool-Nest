/**
 * Where one part goes: `findBestFit` builds every allowed rotation's no-fit region, scores the candidate positions and returns the best one that passes the true-outline check.
 */
import type { Part, Point, Polygon, SheetConfig } from '../types';
import { boundingBox, boundingBoxMin, rotateAbout, centroid, translate, convexHull, FLOAT_EPSILON_MM } from '../geometry/polygon';
import { effectiveSpacing, type Instance } from '../algorithms/placementUtils';
import { NfpCache, type SimplifiedShape } from './nfpConstruct';
import { differencePolygons2 } from './clipper2Interop';
import { type Bbox, couldAffectRange, type Fit, getBaseSimplifiedOutline, HEIGHT_TIE_EPSILON_MM, insideRegion, type NfpSheetState, offsetBbox, outlineBbox, rectPolygon, sheetBoundaryRange, verifyNoRealCollision } from './nfpCommon';
import { type AlignmentSegment, computeAlignedEdgeLength, generateEdgeAlignSnapPoints, MIN_CANDIDATE_ALIGN_SEGMENT_MM, MIN_FEASIBLE_ALIGN_SEGMENT_MM, outlineAlignmentSegments } from './edgeAlign';
import { compareOffcut, type OffcutCost } from './offcut';

/** Starting weight for `scoreCandidate`'s new edge-alignment term — same "needs empirical adjustment" status as this file's other score weights (see the block comment above `SCORE_ALPHA_PART_MAX_Y`). Smaller than `SCORE_DELTA_CONTACT_COUNT` (a coarse touching-or-not signal) since alignment is a finer-grained bonus on top of contact, not a replacement for it. */
const SCORE_EPSILON_EDGE_ALIGN = 1.5;

/**
 * A sheet range thinner than this on an axis is an exact fit (the part spans
 * the usable sheet). Its no-fit difference is taken on a strip this much
 * wider on each side — ten of clipper's 1 µm grid steps, so it survives
 * rounding — and every candidate is moved back onto the range.
 */
const EXACT_FIT_RANGE_MM = 0.01;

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
export function findBestFit(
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
  /**
   * Called when the part has no room on this sheet in any rotation (every
   * feasible region empty), as opposed to a candidate failing the true-outline
   * check. A sheet only gains parts, so that answer holds for every later
   * instance of the same part on it.
   */
  onNoRoom?: () => void,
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
  const regionCorners: RegionCornerSet[] = [];
  let runningBandFloor: number | null = null;
  let anyRoom = false;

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

    // A part exactly as tall (or wide) as the usable sheet has a range of
    // zero height (or width): a line, which a polygon difference drops
    // whole, so only the first copy (placed on the empty sheet, below) ever
    // fit. Clip a thin strip around the line instead, and put every
    // candidate back on it: on `range`, so the part stays on the usable
    // sheet, and `insideRegion` below still requires it outside every no-fit
    // polygon before `verifyNoRealCollision` checks it against the parts. On a
    // slanted no-fit edge the moved candidate can sit short of the tightest
    // spot by about EXACT_FIT_RANGE_MM times the edge's slope (under 0.5 mm on
    // the trapezoids and triangles in tests/unit/nestExactFit.test.ts).
    const exactFitX = range.maxX - range.minX < EXACT_FIT_RANGE_MM;
    const exactFitY = range.maxY - range.minY < EXACT_FIT_RANGE_MM;
    const clipRange = exactFitX || exactFitY
      ? {
          minX: exactFitX ? range.minX - EXACT_FIT_RANGE_MM : range.minX,
          maxX: exactFitX ? range.maxX + EXACT_FIT_RANGE_MM : range.maxX,
          minY: exactFitY ? range.minY - EXACT_FIT_RANGE_MM : range.minY,
          maxY: exactFitY ? range.maxY + EXACT_FIT_RANGE_MM : range.maxY,
        }
      : range;
    const sheetRect = rectPolygon(forbiddenPaths.length === 0 ? range : clipRange);
    // Deliberately NOT `differencePolygons2(sheetRect, unionPolygons2(forbiddenPaths))`
    // — see `differencePolygons2`'s own comment in `clipper2Interop.ts` for
    // why a pre-union pass can seal an enclosed feasible pocket shut.
    // `Difference64`'s `NonZero` fill already computes the union-with-holes
    // of the raw paths in one pass, so any enclosed pocket (winding 0 across
    // every individual NFP) is correctly preserved as feasible.
    const feasible = forbiddenPaths.length === 0 ? [sheetRect] : differencePolygons2([sheetRect], forbiddenPaths);
    if (feasible.length === 0) continue;
    anyRoom = true;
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
    const onRange = (p: Point): Point => ({
      x: exactFitX ? Math.min(range.maxX, Math.max(range.minX, p.x)) : p.x,
      y: exactFitY ? Math.min(range.maxY, Math.max(range.minY, p.y)) : p.y,
    });
    const allVertices = [...feasible.flat(), ...edgeAlignSnapPoints];
    const vertices = (clipRange === range ? allVertices : allVertices.map(onRange)).sort((a, b) => primaryOf(a) - primaryOf(b) || secondaryOf(a) - secondaryOf(b));
    // A widened exact-fit range's corners lie up to EXACT_FIT_RANGE_MM off
    // the sheet, so only regions clipped to the range itself qualify.
    const cornerSet: RegionCornerSet | null =
      !skipContainmentCheck && clipRange === range
        ? { rotationDeg, rotatedTrueOutline, rotatedTrueHull, primaryOffset: localMinOffset, secondaryOffset: axisIsWidth ? rotatedMin.y : rotatedMin.x, feasible, searched: false }
        : null;
    if (cornerSet) regionCorners.push(cornerSet);
    let localMinPrimary: number | null = null;
    for (const v of vertices) {
      if (!skipContainmentCheck && !insideRegion(v, feasible)) continue;
      localMinPrimary = localMinOffset + primaryOf(v);
      break;
    }
    if (localMinPrimary === null) continue; // every vertex failed containment — nothing usable from this rotation

    rotationSets.push({ rotationDeg, rotatedSimplified, rotatedTrueOutline, rotatedTrueHull, localMinOffset, feasible, skipContainmentCheck, vertices, localMinPrimary, candidateTrueSegments });
    if (cornerSet) cornerSet.searched = true;
    runningBandFloor = runningBandFloor === null ? localMinPrimary : Math.min(runningBandFloor, localMinPrimary);
  }

  if (rotationSets.length === 0) {
    if (!anyRoom) onNoRoom?.();
    return regionCornerFallback(regionCorners, instance, state, sheet, axisIsWidth, preferBy);
  }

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
  return regionCornerFallback(regionCorners, instance, state, sheet, axisIsWidth, preferBy);
}

/** One rotation's feasible-region corners, kept for `regionCornerFallback`. */
interface RegionCornerSet {
  rotationDeg: number;
  rotatedTrueOutline: Polygon;
  rotatedTrueHull: Polygon;
  primaryOffset: number;
  secondaryOffset: number;
  feasible: Polygon[];
  /** Its inside-test-passed corners were already tried and failed the true-outline check. */
  searched: boolean;
}

/**
 * Last resort when no candidate passed: the ray-cast inside test calls a
 * region's own corners inside or outside more or less at random (a corner on
 * a top edge never counts, a lower-left corner fails once the bottom edge
 * rises a few µm), so a clean gap could offer no candidate at all and the part
 * went to another sheet (#1508). A region corner is a touching position, so
 * it needs no inside test; `verifyNoRealCollision` still checks the true
 * outline. Only reached when the search found no position on this sheet, so
 * every position it does find is chosen as before — accepting the corners
 * everywhere packed a real 31-part job about 6% longer. Lowest corner first,
 * or, given `preferBy`, ranked like the search: used length, then offcut.
 */
function regionCornerFallback(
  sets: RegionCornerSet[],
  instance: Instance,
  state: NfpSheetState,
  sheet: SheetConfig,
  axisIsWidth: boolean,
  preferBy?: (trueBox: Bbox) => OffcutCost,
): Fit | null {
  const usedPrimary = state.placed.reduce((max, p) => Math.max(max, axisIsWidth ? p.bbox.maxX : p.bbox.maxY), 0);
  const candidates: Array<{ set: RegionCornerSet; v: Point; primary: number; secondary: number; usedAfter: number; offcut: OffcutCost | null }> = [];
  for (const set of sets) {
    const trueBox = preferBy ? outlineBbox(set.rotatedTrueOutline) : null;
    for (const v of set.feasible.flat()) {
      if (set.searched && insideRegion(v, set.feasible)) continue;
      const box = trueBox ? offsetBbox(trueBox, v.x, v.y) : null;
      candidates.push({
        set,
        v,
        primary: set.primaryOffset + (axisIsWidth ? v.x : v.y),
        secondary: set.secondaryOffset + (axisIsWidth ? v.y : v.x),
        usedAfter: box ? Math.max(usedPrimary, axisIsWidth ? box.maxX : box.maxY) : 0,
        offcut: box && preferBy ? preferBy(box) : null,
      });
    }
  }
  candidates.sort((a, b) => {
    if (a.offcut && b.offcut) {
      if (Math.abs(a.usedAfter - b.usedAfter) > HEIGHT_TIE_EPSILON_MM) return a.usedAfter - b.usedAfter;
      const byOffcut = compareOffcut(a.offcut, b.offcut);
      if (byOffcut !== 0) return byOffcut;
    }
    return a.primary - b.primary || a.secondary - b.secondary;
  });
  for (const { set, v } of candidates) {
    if (!verifyNoRealCollision(set.rotatedTrueOutline, set.rotatedTrueHull, instance.collisionIsConcave, instance.hasBendLines, v.x, v.y, state, sheet)) continue;
    return { x: v.x, y: v.y, rotationDeg: set.rotationDeg };
  }
  return null;
}

export function partFitsSheetInSomeRotation(part: Part, instance: Instance, sheet: SheetConfig, epsilon: number, baseSimplifiedCache: Map<string, Polygon>): boolean {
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
