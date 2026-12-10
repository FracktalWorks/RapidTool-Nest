/**
 * Edge alignment: straight outline segments, snap points that put a candidate flush against a neighbour or the sheet edge, and the length of edge a candidate shares.
 */
import type { Point, Polygon } from '../types';
import { FLOAT_EPSILON_MM } from '../geometry/polygon';
import { effectiveSpacing } from '../algorithms/placementUtils';
import { getCollinearOverlap } from '../common-cut/commonCut';
import type { Bbox, NfpPlacedInstance } from './nfpCommon';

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
export const MIN_CANDIDATE_ALIGN_SEGMENT_MM = 30;

/** Shorter feasible-region/border edges produce too many false "alignment" hits relative to their real cutting value — a straight run has to span at least this far before it's considered as a snap target. */
export const MIN_FEASIBLE_ALIGN_SEGMENT_MM = 20;

/** `|cross product of two unit directions|` below this counts as "parallel" — ~2 degrees, generous enough to absorb the same simplification/offset noise every other tolerance in this file already tolerates (`HEIGHT_TIE_EPSILON_MM`, `CONTACT_EPS_EXTRA_MM`), tight enough that a genuinely angled edge never false-positives as aligned. */
const ALIGN_PARALLEL_CROSS_TOLERANCE = 0.035;

/** How close two parallel edges' perpendicular distance must be to the pair's own `effectiveSpacing` (or `0` for a sheet border) to count as "flush" — see `getCollinearOverlap`'s own `expectedOffset` comment in `commonCut.ts`. */
const ALIGN_OFFSET_TOLERANCE_MM = 0.35;

/** Caps how many extra snap-candidate reference points Phase A injects per rotation, on top of the feasible region's own vertices — bounds Phase B's cost to a small, fixed addition regardless of how many (feasible edge, candidate edge) parallel pairs exist for a complex part. */
const SNAP_CANDIDATES_PER_ROTATION_CAP = 10;

/** Per-feasible-edge sub-cap, applied before the rotation-wide cap above — without it, a single long wall matching many candidate segments could fill every rotation-wide slot by itself, starving every OTHER feasible edge's own alignment opportunity (e.g. a different wall on a different side of the candidate) out of the pool entirely. */
const SNAP_CANDIDATES_PER_EDGE_CAP = 3;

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
export function generateEdgeAlignSnapPoints(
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
