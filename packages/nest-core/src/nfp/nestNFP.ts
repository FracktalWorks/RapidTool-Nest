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
 * disagreements between two different placement mechanisms. Multi-start
 * ordering is also not used here (a single, area-descending ordering
 * only) — NFP's per-candidate cost is much higher than `nestBLF`'s, so
 * tripling it for a proportionally smaller quality gain isn't the right
 * default until real numbers say otherwise.
 */
import type { NestResult, NestSheet, Part, Placement, Point, Polygon, SheetConfig } from '../types';
import { boundingBox, boundingBoxMin, area, rotateAbout, centroid, translate, pointInPolygon, polygonsCollide } from '../geometry/polygon';
import {
  effectiveSpacing,
  buildInstanceOrderings,
  usableSheetConfig,
  spliceSubNestResultsBeforeHosts,
  type Instance,
} from '../algorithms/placementUtils';
import { subNestIntoHoles } from '../algorithms/holeSubNest';
import { simplifyOutlineSafe, nfpEpsilonForSpacing } from './safeSimplify';
import { NfpCache, type SimplifiedShape } from './nfpConstruct';
import { unionPolygons, differencePolygons } from './clipperInterop';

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
  /** Placed (translated) bbox of `localSimplifiedOutline` — what the bbox pre-filter below checks against. */
  bbox: Bbox;
  hasBendLines: boolean;
}

interface NfpSheetState {
  placed: NfpPlacedInstance[];
  placements: Placement[];
}

/** Per-part safety-simplified base outline (rotation 0), computed once and reused for every rotation/instance of that part — rotating an already-simplified outline is cheap and exact; re-simplifying per rotation would be redundant, wasted work. */
function getBaseSimplifiedOutline(part: Part, epsilon: number, cache: Map<string, Polygon>): Polygon {
  const cached = cache.get(part.id);
  if (cached) return cached;
  const simplified = simplifyOutlineSafe(part.outline, epsilon);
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
  candidateHasBendLines: boolean,
  vx: number,
  vy: number,
  state: NfpSheetState,
  sheet: SheetConfig,
): boolean {
  const translated = translate(candidateTrueOutline, vx, vy);
  for (const placed of state.placed) {
    const spacing = effectiveSpacing(candidateHasBendLines, placed.hasBendLines, sheet.spacing, sheet.bendClearance);
    if (polygonsCollide(translated, placed.trueOutline, spacing)) return false;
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
    const range = sheetBoundaryRange(rotatedSimplified, sheet.width, sheet.height);
    if (!range) continue;

    const candidateShape: SimplifiedShape = { partId: instance.partId, rotationDeg, outline: rotatedSimplified };
    const { width: cw, height: ch } = boundingBox(rotatedSimplified);
    const candidateReach = Math.max(cw, ch);

    const forbiddenPaths: Polygon[] = [];
    for (const placed of state.placed) {
      const spacing = effectiveSpacing(instance.hasBendLines, placed.hasBendLines, sheet.spacing, sheet.bendClearance);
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
      if (!verifyNoRealCollision(rotatedTrueOutline, instance.hasBendLines, v.x, v.y, state, sheet)) continue;
      if (!best || v.y < best.y || (v.y === best.y && v.x < best.x)) {
        best = { x: v.x, y: v.y, rotationDeg };
      }
      break;
    }
  }
  return best;
}

/** Shared construction logic for an `NfpPlacedInstance` — used both by the main search's own commit path and by the hole-rescue conversion below, so the two can never drift on what "placed" bookkeeping means. Rotates the simplified AND true outlines about the SAME pivot (the true outline's own centroid) — see `findBestFit`'s matching comment on why a shared pivot matters here. */
function buildNfpPlacedInstance(partId: string, rotationDeg: number, x: number, y: number, unrotatedTrueOutline: Polygon, baseSimplified: Polygon, hasBendLines: boolean): NfpPlacedInstance {
  const pivot = centroid(unrotatedTrueOutline);
  const rotatedSimplified = rotateAbout(baseSimplified, rotationDeg, pivot);
  const rotatedTrueOutline = rotateAbout(unrotatedTrueOutline, rotationDeg, pivot);
  return {
    partId,
    rotationDeg,
    localSimplifiedOutline: rotatedSimplified,
    dx: x,
    dy: y,
    trueOutline: translate(rotatedTrueOutline, x, y),
    bbox: outlineBbox(translate(rotatedSimplified, x, y)),
    hasBendLines,
  };
}

function commitPlacement(state: NfpSheetState, instance: Instance, fit: Fit, baseSimplified: Polygon): void {
  const placed = buildNfpPlacedInstance(instance.partId, fit.rotationDeg, fit.x, fit.y, instance.outline, baseSimplified, instance.hasBendLines);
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
    const placed = buildNfpPlacedInstance(r.placement.partId, r.placement.rotationDeg, r.placement.x, r.placement.y, part.outline, baseSimplified, part.bendLines !== undefined && part.bendLines.length > 0);
    return { placed, placement: r.placement, insertBeforeHost: r.insertBeforeHost };
  });
  spliceSubNestResultsBeforeHosts(state, converted);
  return converted.length;
}

export function nestNFP(parts: Part[], sheet: SheetConfig): NestResult {
  const requested = parts.reduce((sum, p) => sum + Math.max(0, p.quantity), 0);
  if (requested === 0) {
    return { sheets: [], requested: 0, placed: 0, failureReason: 'no_solution' };
  }

  const borderGap = Math.max(0, sheet.borderGap);
  const usableSheet = usableSheetConfig(sheet);
  const maxSheets = Math.max(1, sheet.sheetCount);
  const epsilon = nfpEpsilonForSpacing(sheet.spacing);

  const partsById = new Map(parts.map((p) => [p.id, p]));
  const baseSimplifiedCache = new Map<string, Polygon>();
  const nfpCache = new NfpCache();

  // Single, area-descending ordering only — see file header.
  const instances = buildInstanceOrderings(parts)[0];

  const sheetsState: NfpSheetState[] = [];
  let placedCount = 0;
  // Instances the main search couldn't place anywhere at all — handed to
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

  const sheets: NestSheet[] = sheetsState.map((state) => ({
    placements: state.placements.map((p) => ({ ...p, x: p.x + borderGap, y: p.y + borderGap })),
  }));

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
