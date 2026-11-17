/**
 * Hole sub-nesting — a gap `nestBLF.ts`'s own guillotine column-splitting
 * doesn't close: a part's interior hole (a bolt hole, a large cutout) is
 * otherwise permanently wasted material, even when a smaller, still-
 * unplaced instance would fit inside it with room to spare. `Part.holes`
 * has always been tracked for rendering/export; this is the first place
 * it's actually consulted for placement.
 *
 * Runs as a distinct post-pass from `nestBLF`, once per sheet, strictly
 * after `compactSheetPlacementsDownward` — compaction moves parts (and
 * their holes) vertically, so sub-nesting against pre-compaction positions
 * would target stale hole locations.
 *
 * Scope (v1): this function itself never decides *which* instances to try —
 * it just places whatever candidate pool it's handed into whatever hole
 * capacity its host placements expose, and never uproots anything on its
 * own initiative. `nestBLF.ts`'s `runWithInstances` calls it twice with two
 * different pools: once for genuinely `unplacedInstances` (the "rescue"
 * pass), and once more for already-placed *regular* (hole-less) instances
 * that fit outside a hole just fine but are relocated into one anyway for
 * yield (the "backfill" pass) — so "does this ever move an already-placed
 * part into a hole" is a `nestBLF.ts`-level question, not a limitation of
 * this file; check there, not here, before assuming it's rescue-only. One
 * level of nesting only: a sub-nested instance's own holes, if it has any,
 * are never themselves further sub-nesting targets — only the holes of
 * instances the main pass placed are ever hosts, and a part that itself has
 * holes is therefore never an eligible backfill *candidate* either, however
 * small it is.
 *
 * Correctness argument for why this pass only needs to check a sub-nested
 * candidate against *other instances already sub-nested into the same
 * hole* — not against every other instance on the sheet: a hole is, by
 * construction, strictly interior to its host's outline. By the time this
 * pass runs (after `compactSheetPlacementsDownward`), every already-placed
 * instance's position has been validated against every other's real
 * OUTLINE (not just its hull — compaction checks `polygonsCollide` on
 * `outline` directly, a strictly tighter test), unconditionally, for every
 * discrete candidate position compaction tried — and that check (edge
 * crossing OR one polygon's vertex found inside the other) is a complete
 * overlap test for any two simple polygons regardless of how coarse the
 * step that reached it was: landing with any part of itself inside a
 * host's outline, hole-region or not, is indistinguishable to that check
 * from landing on solid material, and gets rejected either way. (Verified
 * directly, not just argued: a deliberately adversarial case — a
 * thinner-than-one-coarse-step hole wall, with a separate instance
 * compacted straight down toward it — settles flush against the host's
 * *outer* boundary, never entering the hole.) So nothing the main pass or
 * compaction placed can ever end up positioned inside any hole in the
 * first place, and a sub-nest candidate proven fully contained in the hole
 * polygon with the required clearance is therefore automatically clear of
 * the host, every other host, and every other already-placed instance —
 * the *only* new collision risk this pass introduces is between multiple
 * instances sub-nested into that same hole, which is exactly what it does
 * check.
 *
 * Placement search within one hole is a small, bespoke greedy row-packer —
 * not a re-invocation of `tryPlaceOnSheet`'s column/shelf machinery, which
 * is built around the *outer* sheet's coordinate frame and border-gap
 * handling and is more structure than a single hole (usually hosting at
 * most a handful of small instances) needs. A hole is frequently not a
 * rectangle (rounded corners, an irregular cutout), so the row-packer's own
 * bbox-based candidate positions are only a cheap proposal mechanism —
 * `polygonContainsPolygon` + `polygonMinDistance` against the hole's real
 * polygon are what actually decide whether a candidate is safe, same
 * "cheap filter, then exact check" shape `nestBLF`'s own bbox/hull
 * pre-filter already uses.
 *
 * Cut-order safety (why this matters on a real machine, not just as a
 * packing nicety): if instance B is sub-nested inside host A's hole, a
 * laser/plasma job must cut B's outline before A's hole is cut away, or B's
 * blank falls away as scrap along with A's cutout. `writer.ts`/
 * `svgWriter.ts` already just emit entities in `NestSheet.placements` array
 * order (no prior cut-sequencing concept existed, because nothing before
 * this depended on it) — so the caller (`nestBLF`) is responsible for
 * splicing every sub-nested `Placement` immediately before its host's own
 * entry in the final array. This module only returns what to insert and
 * which host each belongs to; it does not mutate `state.placements` order
 * itself, to keep that splice (and its correctness) visible in one place.
 */
import type { Part, Placement, Point, Polygon, SheetConfig } from '../types';
import {
  boundingBox,
  boundingBoxMin,
  centroid,
  convexHull,
  FLOAT_EPSILON_MM,
  polygonContainsPolygon,
  polygonMinDistance,
  polygonsCollide,
  rotate,
  rotateAbout,
  translate,
} from '../geometry/polygon';
import { effectiveSpacing, type Instance, type PlacedInstance } from './nestBLF';

/**
 * A region instances can be packed into — a part's real placed hole (via
 * `subNestIntoHoles` below) or any other already-known polygon host, such as
 * a shelf-floor sliver `nestBLF.ts` derives directly and feeds to
 * `packInstancesIntoHost` itself (no `hostPlacement`, since a sliver isn't
 * inside another part's material the way a hole is).
 */
export interface HostCandidate {
  /** The host's real, placed boundary. */
  polygon: Polygon;
  bboxWidth: number;
  bboxHeight: number;
  bboxMin: Point;
  hostHasBendLines: boolean;
}

interface HoleCandidate extends HostCandidate {
  hostPlacement: Placement;
}

interface PackRow {
  yStart: number;
  height: number;
  /** x just past the rightmost occupant placed on this row so far, including its spacing margin. */
  nextX: number;
}

/** One instance already packed into the host currently being filled — tracked for pairwise collision against later candidates in the same host. */
interface PackedInThisHost {
  outline: Polygon;
  hasBendLines: boolean;
}

export interface PackedInstance {
  placed: PlacedInstance;
  partId: string;
  x: number;
  y: number;
  rotationDeg: number;
  /**
   * The original candidate this came from — carried through so a caller that
   * needs to reject a result after the fact (a sliver host isn't provably
   * empty the way a hole is; see `nestBLF.ts`'s sliver-rescue pass) can push
   * it back onto its `unplacedInstances` pool verbatim instead of losing it
   * from requested/placed accounting.
   */
  instance: Instance;
}

export interface SubNestResult {
  placed: PlacedInstance;
  placement: Placement;
  /** Which host `Placement` (by reference, from the array passed in) this must be spliced immediately before. */
  insertBeforeHost: Placement;
}

/**
 * Greedily packs as many `unplacedInstances` (largest-first) as fit into one
 * already-known polygon `host`, respecting spacing/clearance — the shared
 * primitive behind `subNestIntoHoles`'s per-hole loop below, extracted so a
 * non-hole host (a shelf-floor sliver, from `nestBLF.ts`) can reuse the exact
 * same placement search instead of a second hand-rolled one. Successfully
 * packed instances are removed from `unplacedInstances` in place, same
 * contract as `subNestIntoHoles` itself.
 */
export function packInstancesIntoHost(
  host: HostCandidate,
  unplacedInstances: Instance[],
  sheet: SheetConfig,
): PackedInstance[] {
  const results: PackedInstance[] = [];
  const placedInThisHost: PackedInThisHost[] = [];
  const rows: PackRow[] = [];

  // Largest-first, same ordering philosophy as everywhere else in this
  // algorithm family — `unplacedInstances` arrives area-descending from
  // `expandInstances`, so index 0 is the biggest remaining instance.
  // Walking forward and only advancing `i` when nothing was placed (a
  // successful splice shifts the next instance into this same index, so
  // re-checking index `i` next is what actually continues in order, rather
  // than skipping an element).
  let i = 0;
  while (i < unplacedInstances.length) {
    const instance = unplacedInstances[i];
    const boundarySpacing = effectiveSpacing(instance.hasBendLines, host.hostHasBendLines, sheet.spacing, sheet.bendClearance);

    const minX = host.bboxMin.x + boundarySpacing;
    const minY = host.bboxMin.y + boundarySpacing;
    const maxX = host.bboxMin.x + host.bboxWidth - boundarySpacing;
    const maxY = host.bboxMin.y + host.bboxHeight - boundarySpacing;
    if (maxX <= minX || maxY <= minY) {
      i++; // host too small once inset by this pair's required clearance — not placed, move on
      continue;
    }

    let found: { shelfX: number; shelfY: number; rotationDeg: number; outline: Polygon; width: number; height: number } | null = null;

    for (const rotationDeg of instance.rotations) {
      const rotatedOutline = rotate(instance.outline, rotationDeg);
      const { width, height } = boundingBox(rotatedOutline);
      if (width > maxX - minX || height > maxY - minY) continue;
      const rotatedMin = boundingBoxMin(rotatedOutline);

      const tryAt = (shelfX: number, shelfY: number): Polygon | null => {
        if (shelfX < minX || shelfX + width > maxX) return null;
        const dx = shelfX - rotatedMin.x;
        const dy = shelfY - rotatedMin.y;
        const candidate = translate(rotatedOutline, dx, dy);
        if (!polygonContainsPolygon(host.polygon, candidate)) return null;
        if (polygonMinDistance(candidate, host.polygon) < boundarySpacing - FLOAT_EPSILON_MM) return null;
        for (const other of placedInThisHost) {
          const pairSpacing = effectiveSpacing(instance.hasBendLines, other.hasBendLines, sheet.spacing, sheet.bendClearance);
          if (polygonsCollide(candidate, other.outline, pairSpacing)) return null;
        }
        return candidate;
      };

      // Existing rows first (first row with enough height wins — v1 doesn't
      // need the main algorithm's full best-fit-by-wasted-height search at
      // this small a scale), then a new row above the last one.
      for (const row of rows) {
        if (height > row.height) continue;
        const candidate = tryAt(row.nextX, row.yStart);
        if (candidate) {
          found = { shelfX: row.nextX, shelfY: row.yStart, rotationDeg, outline: candidate, width, height };
          break;
        }
      }
      if (found) break;

      const lastRow = rows[rows.length - 1];
      const nextY = lastRow ? lastRow.yStart + lastRow.height + boundarySpacing : minY;
      if (nextY + height <= maxY) {
        const candidate = tryAt(minX, nextY);
        if (candidate) {
          found = { shelfX: minX, shelfY: nextY, rotationDeg, outline: candidate, width, height };
          break;
        }
      }
    }

    if (!found) {
      i++; // didn't fit anywhere in this host at any rotation — not placed, move on
      continue;
    }
    // Same closure-narrowing issue nestBLF.ts's own `resolvedBest` works
    // around: `found`'s non-null narrowing from the check above doesn't
    // carry into the `.find()` closure below, so capture it in a `const`.
    const resolvedFound = found;

    let row = rows.find((r) => Math.abs(r.yStart - resolvedFound.shelfY) < FLOAT_EPSILON_MM);
    if (!row) {
      row = { yStart: resolvedFound.shelfY, height: resolvedFound.height, nextX: minX };
      rows.push(row);
    }
    row.nextX = resolvedFound.shelfX + resolvedFound.width + boundarySpacing;
    row.height = Math.max(row.height, resolvedFound.height);

    placedInThisHost.push({ outline: resolvedFound.outline, hasBendLines: instance.hasBendLines });

    const rotatedMin = boundingBoxMin(rotate(instance.outline, resolvedFound.rotationDeg));
    const dx = resolvedFound.shelfX - rotatedMin.x;
    const dy = resolvedFound.shelfY - rotatedMin.y;
    const hull = convexHull(resolvedFound.outline);
    results.push({
      placed: {
        rect: { x: resolvedFound.shelfX, y: resolvedFound.shelfY, width: resolvedFound.width, height: resolvedFound.height },
        hull,
        outline: resolvedFound.outline,
        hasBendLines: instance.hasBendLines,
      },
      partId: instance.partId,
      x: dx,
      y: dy,
      rotationDeg: resolvedFound.rotationDeg,
      instance,
    });

    unplacedInstances.splice(i, 1);
  }

  return results;
}

/**
 * Tries to place `unplacedInstances` (largest-area-first, same ordering
 * philosophy as the rest of this algorithm family) into the interior holes
 * of `hostPlacements` — every instance the main pass already placed on this
 * sheet. Successfully-placed instances are removed from `unplacedInstances`
 * in place (so the same array/pool can be threaded across multiple sheets
 * without placing the same instance twice). Returns the new placements to
 * insert, each tagged with which host placement it must precede.
 */
export function subNestIntoHoles(
  hostPlacements: Placement[],
  parts: Part[],
  unplacedInstances: Instance[],
  sheet: SheetConfig,
): SubNestResult[] {
  if (unplacedInstances.length === 0) return [];
  const partsById = new Map(parts.map((p) => [p.id, p]));

  // Known v1 limitation: this uses each instance's *unrotated* bbox
  // min-dimension as the reject threshold, which is only a true lower bound
  // across all of that instance's allowed rotations for axis-aligned
  // rectangles (or 0/90/180/270-only rotation). A thin part stored at a
  // non-axis-aligned angle in its source file, with free rotation allowed,
  // could have a *smaller* true minimum than its unrotated bbox suggests —
  // this pre-filter would then wrongly skip a hole that rotation could
  // actually have fit it into. Failure mode is lost capacity (a missed
  // placement opportunity), never a safety issue — the exact
  // containment/clearance check later is still what actually decides
  // acceptance. Computing the true per-rotation minimum would need either a
  // rotating-calipers pass or trying every candidate rotation up front,
  // defeating the point of a cheap pre-filter; not worth it for this
  // feature's primary case (small, roughly boxy brackets/bolts).
  // A plain loop, not Math.min(...array.map(...)) — this file's own header
  // cites a real synthetic 1600+-instance job as a scale this algorithm
  // family has to handle; spreading that many call arguments risks a
  // `RangeError: Maximum call stack size exceeded` for no benefit over a
  // loop.
  let smallestUnplacedDim = Infinity;
  for (const inst of unplacedInstances) {
    const { width, height } = boundingBox(inst.outline);
    smallestUnplacedDim = Math.min(smallestUnplacedDim, width, height);
  }

  const holeCandidates: HoleCandidate[] = [];
  for (const placement of hostPlacements) {
    const part = partsById.get(placement.partId);
    if (!part?.holes?.length) continue;
    const pivot = centroid(part.outline);
    const hostHasBendLines = (part.bendLines?.length ?? 0) > 0;
    for (const hole of part.holes) {
      const placedHole = translate(rotateAbout(hole, placement.rotationDeg, pivot), placement.x, placement.y);
      const { width, height } = boundingBox(placedHole);
      // Cheap, early reject — true for the overwhelming majority of holes
      // (bolt holes) against any realistically-sized leftover instance,
      // before any exact polygon work runs.
      if (Math.min(width, height) < smallestUnplacedDim) continue;
      holeCandidates.push({
        polygon: placedHole,
        bboxWidth: width,
        bboxHeight: height,
        bboxMin: boundingBoxMin(placedHole),
        hostHasBendLines,
        hostPlacement: placement,
      });
    }
  }
  if (holeCandidates.length === 0) return [];

  // Largest hole first — same reasoning as placing the largest remaining
  // instance first: fill the scarcest, most-valuable capacity before the
  // easy cases.
  holeCandidates.sort((a, b) => b.bboxWidth * b.bboxHeight - a.bboxWidth * a.bboxHeight);

  const results: SubNestResult[] = [];

  for (const hole of holeCandidates) {
    if (unplacedInstances.length === 0) break;

    const packed = packInstancesIntoHost(hole, unplacedInstances, sheet);
    for (const p of packed) {
      results.push({
        placed: p.placed,
        placement: { partId: p.partId, x: p.x, y: p.y, rotationDeg: p.rotationDeg, nestedInHoleOfPartId: hole.hostPlacement.partId },
        insertBeforeHost: hole.hostPlacement,
      });
    }
  }

  return results;
}
