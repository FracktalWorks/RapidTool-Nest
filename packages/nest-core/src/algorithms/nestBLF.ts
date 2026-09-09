/**
 * Bottom-left-fill nesting — the v1 baseline algorithm (docs/PRD.md §9.2).
 * Polygon-accurate collision (see below), 0/90/180/270deg rotation.
 *
 * This is the function both the client-worker adapter and the
 * RapidTool-Backend NEST_LAYOUT job runner call — same isomorphism
 * requirement as the DXF parser (root CLAUDE.md Invariant 1).
 *
 * Placement contract: a `Placement.{x,y}` is the (dx, dy) passed to
 * `translate()` applied AFTER `rotate(outline, rotationDeg)` — i.e.
 * `translate(rotate(part.outline, rotationDeg), x, y)` reconstructs the
 * final placed outline. This is the literal reading of root CLAUDE.md's
 * "rotate about centroid, then translate" rule, and it's the contract the
 * DXF writer and Viewport2D must both follow once they exist.
 *
 * Algorithm: corner-point bottom-left-fill. Candidate points are the
 * sheet's own origin, the right/top edges of every already-placed part's
 * bbox, AND every actual vertex of every already-placed part's real outline
 * (see `generateCandidatePoints`) — instances are placed largest-area-first
 * (rotation-invariant, unlike bbox area) at the lowest-then-leftmost
 * candidate that fits without colliding. Sheets are filled first-fit (try
 * every already-open sheet before opening a new one), up to
 * `sheet.sheetCount`.
 *
 * Collision (upgraded from pure bbox, per a real shop file's feedback —
 * bbox-only collision left visible, avoidable gaps between irregular parts
 * whose real outlines didn't actually overlap): each candidate is checked
 * against every already-placed part in two stages. A bbox check (inflated
 * by `sheet.spacing`) is tried first — if the bboxes are already that far
 * apart, the real shapes are provably at least `spacing` apart too (a
 * shape's bbox always contains it, so bbox distance is a lower bound on
 * real distance), so the candidate is accepted with no further work. Only
 * when bboxes are close/overlapping does `polygonsCollide` run, and it runs
 * against each part's **convex hull**, not its raw outline — a real shop
 * file exposed that a tessellated arc/circle can carry 100+ vertices, and
 * full-outline collision at that density was far too slow for the main
 * thread (no Web Worker yet). A hull always contains its source shape and
 * is always contained by that shape's bbox, so hull-vs-hull collision is
 * strictly tighter than the original bbox-vs-bbox test while staying cheap
 * regardless of tessellation density — this is what lets two irregular
 * shapes (say, a circle and a triangle) actually nest close together
 * instead of being rejected the moment their boxes touch.
 *
 * Still short of true no-fit-polygon nesting (`nestNFP`, docs/PRD.md
 * §9.2's v1.1 upgrade) two ways: vertex-based candidates approximate the
 * touching positions NFP would compute exactly, and hull-based collision
 * can't discover a fit tucked into a *concave* part's own notch (a hull
 * ignores concavities by definition) — only NFP handles that correctly. A
 * part with `rotationAllowed: 'free'` is still approximated with the same
 * four right-angle rotations.
 */
import type { NestResult, NestSheet, Part, Placement, Point, Polygon, SheetConfig } from '../types';
import { area, boundingBox, boundingBoxMin, convexHull, polygonsCollide, rotate, translate } from '../geometry/polygon';

const DEFAULT_ROTATIONS = [0, 90, 180, 270];

interface PlacedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface PlacedInstance {
  rect: PlacedRect;
  hull: Polygon;
}

interface SheetState {
  placed: PlacedInstance[];
  placements: Placement[];
}

interface Instance {
  partId: string;
  outline: Polygon;
  areaValue: number;
  rotations: number[];
}

function candidateRotations(part: Part): number[] {
  if (part.rotationAllowed === 'free') return DEFAULT_ROTATIONS;
  return part.rotationAllowed.length > 0 ? part.rotationAllowed : [0];
}

function expandInstances(parts: Part[]): Instance[] {
  const instances: Instance[] = [];
  for (const part of parts) {
    if (part.quantity <= 0) continue;
    const areaValue = Math.abs(area(part.outline));
    const rotations = candidateRotations(part);
    for (let i = 0; i < part.quantity; i++) {
      instances.push({ partId: part.id, outline: part.outline, areaValue, rotations });
    }
  }
  return instances.sort((a, b) => b.areaValue - a.areaValue);
}

function rectsOverlap(a: PlacedRect, b: PlacedRect, spacing: number): boolean {
  return !(
    a.x + a.width + spacing <= b.x ||
    b.x + b.width + spacing <= a.x ||
    a.y + a.height + spacing <= b.y ||
    b.y + b.height + spacing <= a.y
  );
}

/**
 * ALL candidate sources — bbox corners as well as hull vertices — only come
 * from the `CANDIDATE_WINDOW` most recently placed instances, not every part
 * on the sheet. This isn't just about keeping candidate-generation itself
 * cheap (a bbox corner is O(1) to produce regardless): every candidate,
 * however cheap to generate, still costs an O(placed-so-far) broad-phase
 * bbox check inside `candidateCollides` — so an *unbounded* candidate count
 * makes the whole per-instance placement cost grow with how much is already
 * on the sheet, and summed over every instance that's cubic overall, not
 * quadratic. A synthetic 1600-instance job (400 qty x 4 parts) surfaced
 * this directly: bbox corners were left unbounded here originally (only
 * hull vertices were windowed), and the job never finished in any
 * reasonable time. Bounding both sources caps the real cost driver —
 * candidates-per-instance — to a constant, collapsing the total to
 * quadratic in instance count. Recently-placed parts are also the ones most
 * likely to be spatially near the current bottom-left frontier this
 * heuristic is building outward from, so the bound costs little in
 * practice. The *collision check itself* still runs against every placed
 * part, not just the window — that's a correctness requirement (skipping an
 * older part there could let a real overlap slip through), not a
 * performance knob.
 */
const CANDIDATE_WINDOW = 25;

/**
 * Candidates are bbox corners plus hull vertices of the most-recently-placed
 * parts (both bounded, see above) — the latter is what lets the search
 * discover positions tucked closer to a neighbor's real silhouette than its
 * bbox would allow. Each candidate `c` means "place the new instance's
 * rotated-hull bbox-min corner at `c`", same convention
 * `findBestPosition`/the final placement math already use. Sorted
 * ascending by (y, then x) so `findBestPosition` can return on the first
 * feasible one instead of scanning the whole list every time.
 */
function generateCandidatePoints(placed: PlacedInstance[], spacing: number): Point[] {
  const points: Point[] = [{ x: 0, y: 0 }];
  const recent = placed.length > CANDIDATE_WINDOW ? placed.slice(-CANDIDATE_WINDOW) : placed;
  for (const p of recent) {
    points.push({ x: p.rect.x + p.rect.width + spacing, y: p.rect.y });
    points.push({ x: p.rect.x, y: p.rect.y + p.rect.height + spacing });
    for (const v of p.hull) points.push({ x: v.x, y: v.y });
  }
  points.sort((a, b) => a.y - b.y || a.x - b.x);
  return points;
}

/**
 * True if placing a `width`x`height`-bboxed instance at `dx,dy` (already
 * rotated, not yet translated) would collide with anything already on the
 * sheet. The bbox check runs first as a fast, *safe* reject: a shape's bbox
 * always contains it, so if the bboxes (inflated by `spacing`) are already
 * clear, the real hulls are guaranteed at least `spacing` apart too — no
 * need for the expensive exact check. Only candidates whose bbox is
 * close/overlapping fall through to `polygonsCollide` (and only then is the
 * translated hull actually materialized), which is where two irregular
 * shapes get to prove they don't overlap even though their boxes do.
 */
function candidateCollides(
  rotatedHull: Polygon,
  dx: number,
  dy: number,
  candidateRect: PlacedRect,
  placed: PlacedInstance[],
  spacing: number,
): boolean {
  let translated: Polygon | null = null;
  for (const p of placed) {
    if (!rectsOverlap(candidateRect, p.rect, spacing)) continue;
    if (!translated) translated = translate(rotatedHull, dx, dy);
    if (polygonsCollide(translated, p.hull, spacing)) return true;
  }
  return false;
}

/** Lowest-then-leftmost fitting candidate for a rotated hull, or null if none fit. */
function findBestPosition(
  candidates: Point[],
  hull: Polygon,
  rotatedMin: Point,
  width: number,
  height: number,
  placed: PlacedInstance[],
  sheet: SheetConfig,
): Point | null {
  for (const c of candidates) {
    if (c.x < 0 || c.y < 0) continue;
    if (c.x + width > sheet.width || c.y + height > sheet.height) continue;
    const candidateRect: PlacedRect = { x: c.x, y: c.y, width, height };
    const dx = c.x - rotatedMin.x;
    const dy = c.y - rotatedMin.y;
    if (candidateCollides(hull, dx, dy, candidateRect, placed, sheet.spacing)) continue;
    return c; // candidates are pre-sorted (y, then x) — first fit is the best fit.
  }
  return null;
}

/** Tries every allowed rotation for `instance` on one sheet; commits the best fit, if any. */
function tryPlaceOnSheet(state: SheetState, instance: Instance, sheet: SheetConfig): boolean {
  const candidates = generateCandidatePoints(state.placed, sheet.spacing);

  let best: { point: Point; rotationDeg: number; width: number; height: number; rotatedHull: Polygon; rotatedMin: Point } | null = null;
  for (const rotationDeg of instance.rotations) {
    // Hull, not the raw outline, for both the fit-search and the eventual
    // placed-instance bookkeeping — see this file's header comment on why.
    const rotatedHull = convexHull(rotate(instance.outline, rotationDeg));
    const { width, height } = boundingBox(rotatedHull);
    const rotatedMin = boundingBoxMin(rotatedHull);
    const point = findBestPosition(candidates, rotatedHull, rotatedMin, width, height, state.placed, sheet);
    if (point && (!best || point.y < best.point.y || (point.y === best.point.y && point.x < best.point.x))) {
      best = { point, rotationDeg, width, height, rotatedHull, rotatedMin };
    }
  }
  if (!best) return false;

  const dx = best.point.x - best.rotatedMin.x;
  const dy = best.point.y - best.rotatedMin.y;
  state.placed.push({
    rect: { x: best.point.x, y: best.point.y, width: best.width, height: best.height },
    hull: translate(best.rotatedHull, dx, dy),
  });
  state.placements.push({ partId: instance.partId, x: dx, y: dy, rotationDeg: best.rotationDeg });
  return true;
}

function partFitsSheetInSomeRotation(part: Part, sheet: SheetConfig): boolean {
  return candidateRotations(part).some((deg) => {
    const { width, height } = boundingBox(rotate(part.outline, deg));
    return width <= sheet.width && height <= sheet.height;
  });
}

export function nestBLF(parts: Part[], sheet: SheetConfig): NestResult {
  const requested = parts.reduce((sum, p) => sum + Math.max(0, p.quantity), 0);
  if (requested === 0) {
    return { sheets: [], requested: 0, placed: 0, failureReason: 'no_solution' };
  }

  const maxSheets = Math.max(1, sheet.sheetCount);
  const instances = expandInstances(parts);
  const sheetsState: SheetState[] = [];

  for (const instance of instances) {
    const placedOnExisting = sheetsState.some((state) => tryPlaceOnSheet(state, instance, sheet));
    if (placedOnExisting) continue;

    if (sheetsState.length < maxSheets) {
      const newSheet: SheetState = { placed: [], placements: [] };
      // Only count this sheet as "opened" if the instance actually fits on it —
      // an empty sheet from a too-big part shouldn't consume the sheet-count
      // budget or show up as a blank sheet in the result.
      if (tryPlaceOnSheet(newSheet, instance, sheet)) {
        sheetsState.push(newSheet);
      }
    }
    // else: sheet budget exhausted — instance stays unplaced, reflected in requested vs. placed
  }

  const sheets: NestSheet[] = sheetsState.map((state) => ({ placements: state.placements }));
  const placed = sheets.reduce((sum, s) => sum + s.placements.length, 0);

  let failureReason: NestResult['failureReason'] = null;
  if (placed === 0) {
    const anyPartFits = parts.some((p) => p.quantity > 0 && partFitsSheetInSomeRotation(p, sheet));
    failureReason = anyPartFits ? 'no_solution' : 'plate_too_small';
  }

  return { sheets, requested, placed, failureReason };
}
