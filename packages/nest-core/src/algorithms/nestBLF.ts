/**
 * Bottom-left-fill nesting — the v1 baseline algorithm (docs/PRD.md §9.2).
 * Shelf-based row packing, polygon-accurate collision, 0/90/180/270deg
 * rotation.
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
 * Algorithm: shelf packing (best-fit-decreasing-height family), not a
 * global bottom-left corner search. A prior corner-candidate version always
 * preferred the globally lowest-y candidate, which — for a job with widely
 * varying part heights, placed largest-first — meant every part after the
 * first tall one kept extending a single row sideways instead of stacking
 * above shorter neighbors: a real user screenshot showed a full-height
 * sheet packed into one thin strip along the bottom, wasting almost all the
 * vertical space. Shelves fix this by construction: the sheet is divided
 * into horizontal rows, each row's height fixed by the tallest item ever
 * placed in it, and a new row only opens once no existing row can fit the
 * next instance — so multiple rows always stack once one row's height no
 * longer suits what's left to place, instead of every item competing for
 * the single lowest available y on the whole sheet.
 *
 * Instances are placed largest-area-first (rotation-invariant, unlike bbox
 * area). For each instance: try every already-open shelf (most-recent
 * `SHELF_WINDOW` only, see below) at every allowed rotation, and take the
 * shelf+rotation with the least wasted height (best-fit) among those that
 * actually fit width-wise; only if none do, open a new shelf directly above
 * the highest existing one, picking whichever allowed rotation gives the
 * new shelf the smallest height (leaves the most room for further shelves
 * above it). Within one shelf, items sit side by side along a fixed floor
 * y — the same hull-vertex-candidate search as before still finds the
 * tightest x position against real neighbor silhouettes, not just bbox
 * edges, so two irregular shapes sharing a shelf still nest close together.
 * Sheets are filled first-fit (try every already-open sheet before opening
 * a new one), up to `sheet.sheetCount`.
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
 * thread. A hull always contains its source shape and is always contained
 * by that shape's bbox, so hull-vs-hull collision is strictly tighter than
 * the original bbox-vs-bbox test while staying cheap regardless of
 * tessellation density.
 *
 * Border gap: `sheet.borderGap` reserves a margin on all four sides of the
 * physical sheet (real stock is rarely cut flush to its outer edge). Applied
 * as a pure coordinate-frame shift — see `usableSheetConfig`/the border-gap
 * comment right before `nestBLF` below — rather than threaded through the
 * shelf/collision code, which stays written purely in "usable rectangle"
 * terms throughout this file.
 *
 * Bend clearance: a part with a bend line (`Part.bendLines`, docs/PRD.md
 * §5/§6) needs more room from its neighbors than the plain kerf spacing —
 * the press brake has to swing the flange without fouling whatever's next
 * to it. `effectiveSpacing()` widens the *required* spacing for a given
 * pair to `DEFAULT_BEND_CLEARANCE_MM` whenever either side has a bend line,
 * applied everywhere `spacing` already gates a decision (the bbox
 * pre-filter, the exact hull check, and shelf x-candidate generation) — so
 * a bend-bearing part transparently gets a bigger gap without a separate
 * code path. Deliberately isotropic (extra room on every side, not just
 * perpendicular to the actual bend axis) and a single fixed default, not
 * computed from real press-brake geometry — the confirmed v1 scope here.
 *
 * Windowing, and why both the shelf search AND the per-shelf x-candidate
 * search are bounded to the most recent `SHELF_WINDOW` (shelves, or items
 * within one shelf) rather than searching everything placed so far: every
 * candidate position, however cheap to generate, still costs an
 * O(placed-so-far) broad-phase check inside `candidateCollides` — so
 * letting the number of shelves *or* the number of items considered within
 * one shelf grow unboundedly with how much is already on the sheet makes
 * per-instance placement cost grow with total sheet occupancy, and summed
 * over every instance that's cubic overall, not quadratic. This is exactly
 * the class of bug a synthetic 1600-instance job surfaced once already (see
 * this file's git history) when only one of several candidate sources was
 * windowed — bounding every growable search dimension, not just one, is
 * what actually fixes it. The *collision check itself* still runs against
 * every placed part on the sheet, unwindowed — that's a correctness
 * requirement (skipping an older part there could let a real overlap slip
 * through), not a performance knob.
 *
 * Still short of true no-fit-polygon nesting (`nestNFP`, docs/PRD.md
 * §9.2's v1.1 upgrade) in the ways already documented before this shelf
 * rewrite: vertex-based candidates approximate the touching positions NFP
 * would compute exactly, hull-based collision can't discover a fit tucked
 * into a *concave* part's own notch, and `rotationAllowed: 'free'` is still
 * approximated with the same four right-angle rotations. Shelf packing adds
 * one more: an item's bottom always sits flush on its shelf's floor, so it
 * can't nestle vertically within its own row the way true NFP could —
 * within-row tightness now comes only from the x-axis hull-vertex search.
 */
import type { NestResult, NestSheet, Part, Placement, Point, Polygon, SheetConfig } from '../types';
import { area, boundingBox, boundingBoxMin, convexHull, polygonsCollide, rotate, translate } from '../geometry/polygon';

const DEFAULT_ROTATIONS = [0, 90, 180, 270];

/** Two y-values within this (mm) count as "the same shelf floor" — guards against float round-off, not a real tolerance knob. */
const Y_EPSILON = 1e-6;

/**
 * A part with a bend line needs more room from its neighbors than plain
 * `sheet.spacing` (a kerf gap) provides — the press brake's tooling has to
 * swing the flange up or down without fouling whatever's placed next to it.
 * Deliberately isotropic (extra clearance on *every* side of a bent part,
 * not just perpendicular to its actual bend axis) rather than computing a
 * precise directional margin: this is the confirmed v1 scope — "a fixed
 * default, adjustable later" — not an attempt at exact press-brake
 * clearance geometry, which would also need to know which way each bend
 * folds (up/down), information a bend line's coordinates alone don't carry.
 * Revisit with real per-bend-direction geometry if the fixed default proves
 * wrong in practice.
 */
export const DEFAULT_BEND_CLEARANCE_MM = 20;

interface PlacedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface PlacedInstance {
  rect: PlacedRect;
  hull: Polygon;
  hasBendLines: boolean;
}

/**
 * The spacing two instances actually need apart — the base kerf gap, widened
 * to bend clearance if either one has a bend line. Three-way behavior for
 * `bendClearance`: `undefined` (no explicit setting) uses
 * `DEFAULT_BEND_CLEARANCE_MM`; a positive value uses that value; `0`
 * (the "match spacing" case — this is what `sheetStore`'s real default and
 * the Sheet Setup toggle actually send, never `undefined`) falls back to
 * `baseSpacing`. `undefined` and `0` are deliberately NOT equivalent here.
 */
function effectiveSpacing(
  aHasBendLines: boolean,
  bHasBendLines: boolean,
  baseSpacing: number,
  bendClearance?: number,
): number {
  if (!aHasBendLines && !bHasBendLines) return baseSpacing;
  const clearance = bendClearance !== undefined ? (bendClearance > 0 ? bendClearance : baseSpacing) : DEFAULT_BEND_CLEARANCE_MM;
  return Math.max(baseSpacing, clearance);
}

interface Shelf {
  yStart: number;
  height: number;
  /** This shelf's own occupants, in placement order — separate from `SheetState.placed` (which holds every instance on the sheet) purely so windowing "the most recently placed items in *this* shelf" doesn't require filtering the whole sheet's history first. */
  items: PlacedInstance[];
}

interface SheetState {
  /** Every instance placed on this sheet, across all shelves — what `candidateCollides` checks a new candidate against (unwindowed; see file header on why). */
  placed: PlacedInstance[];
  placements: Placement[];
  shelves: Shelf[];
}

interface Instance {
  partId: string;
  outline: Polygon;
  areaValue: number;
  rotations: number[];
  hasBendLines: boolean;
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
    const hasBendLines = (part.bendLines?.length ?? 0) > 0;
    for (let i = 0; i < part.quantity; i++) {
      instances.push({ partId: part.id, outline: part.outline, areaValue, rotations, hasBendLines });
    }
  }
  return instances.sort((a, b) => b.areaValue - a.areaValue);
}

/**
 * This pre-filter's whole job is to let `candidateCollides` skip the exact
 * polygon check when it's *confident* two bboxes are already `spacing`
 * apart — but a shelf x-candidate is deliberately constructed as "neighbor's
 * right edge + spacing", i.e. exactly on that boundary, and accumulated
 * rotate/translate float error can land a hair under the true value. If
 * this pre-filter is too optimistic there, it skips the exact check
 * entirely and a real (if microscopic) violation slips through with no
 * second chance to catch it. Requiring a bit more margin than the bare
 * `spacing` before confidently calling something "clear" (matching
 * `polygonsCollide`'s own `SPACING_EPSILON_MM`-relative tolerance) means a
 * borderline case falls through to the exact check instead, which is where
 * this bug actually surfaced on a real shop file.
 */
const RECT_EPSILON_MM = 1e-6;

function rectsOverlap(a: PlacedRect, b: PlacedRect, spacing: number): boolean {
  const margin = spacing - RECT_EPSILON_MM;
  return !(
    a.x + a.width + margin <= b.x ||
    b.x + b.width + margin <= a.x ||
    a.y + a.height + margin <= b.y ||
    b.y + b.height + margin <= a.y
  );
}

/** The x-only half of `rectsOverlap` — used by `compactSheetPlacementsDownward` to pre-filter which settled neighbors could possibly block a downward slide, independent of the y value being probed (see that function). */
function xRangesOverlap(a: PlacedRect, b: PlacedRect, spacing: number): boolean {
  const margin = spacing - RECT_EPSILON_MM;
  return !(a.x + a.width + margin <= b.x || b.x + b.width + margin <= a.x);
}

/** See this file's header comment — bounds both the shelf search and the per-shelf item search to keep total cost quadratic, not cubic, in placed-instance count. */
const SHELF_WINDOW = 25;

/**
 * True if placing a `width`x`height`-bboxed instance at `dx,dy` (already
 * rotated, not yet translated) would collide with anything already on the
 * sheet, or come closer to it than either side's required spacing — the
 * base kerf gap, widened to `DEFAULT_BEND_CLEARANCE_MM` per-pair whenever
 * this instance or the placed neighbor being checked has a bend line (see
 * `effectiveSpacing`). The bbox check runs first as a fast, *safe* reject:
 * a shape's bbox always contains it, so if the bboxes (inflated by the
 * pair's required spacing) are already clear, the real hulls are guaranteed
 * at least that far apart too — no need for the expensive exact check. Only
 * candidates whose bbox is close/overlapping fall through to
 * `polygonsCollide` (and only then is the translated hull actually
 * materialized), which is where two irregular shapes get to prove they
 * don't overlap even though their boxes do.
 */
function candidateCollides(
  rotatedHull: Polygon,
  instanceHasBendLines: boolean,
  dx: number,
  dy: number,
  candidateRect: PlacedRect,
  placed: PlacedInstance[],
  baseSpacing: number,
  bendClearance?: number,
): boolean {
  let translated: Polygon | null = null;
  for (const p of placed) {
    const spacing = effectiveSpacing(instanceHasBendLines, p.hasBendLines, baseSpacing, bendClearance);
    if (!rectsOverlap(candidateRect, p.rect, spacing)) continue;
    if (!translated) translated = translate(rotatedHull, dx, dy);
    if (polygonsCollide(translated, p.hull, spacing)) return true;
  }
  return false;
}

/**
 * Candidate x-positions along one shelf's fixed floor: the shelf's own left
 * edge, every occupant's right edge (abut it at whatever spacing this pair
 * actually requires — base kerf, or bend clearance if either side has a
 * bend line), and every occupant hull vertex that actually touches the
 * floor (within `Y_EPSILON` of `shelfY`) — the latter is what lets a
 * neighbor with a flat-ish bottom (most real parts) nestle against its real
 * silhouette instead of just its bbox corner. Only the `SHELF_WINDOW`
 * most-recently-placed occupants of this shelf are considered, for the same
 * cost reason as the shelf search itself. Sorted ascending so the caller
 * can take the first feasible one.
 */
function generateShelfXCandidates(
  items: PlacedInstance[],
  shelfY: number,
  instanceHasBendLines: boolean,
  baseSpacing: number,
  bendClearance?: number,
): number[] {
  const recent = items.length > SHELF_WINDOW ? items.slice(-SHELF_WINDOW) : items;
  const xs = new Set<number>([0]);
  for (const p of recent) {
    const spacing = effectiveSpacing(instanceHasBendLines, p.hasBendLines, baseSpacing, bendClearance);
    xs.add(p.rect.x + p.rect.width + spacing);
    for (const v of p.hull) {
      if (Math.abs(v.y - shelfY) < Y_EPSILON) xs.add(v.x);
    }
  }
  return Array.from(xs).sort((a, b) => a - b);
}

/** Lowest-x fitting, collision-free position for a rotated hull sitting on shelf floor `shelfY`, or null if none fit. */
function findXOnShelf(
  xs: number[],
  rotatedHull: Polygon,
  instanceHasBendLines: boolean,
  rotatedMin: Point,
  width: number,
  height: number,
  shelfY: number,
  placed: PlacedInstance[],
  sheet: SheetConfig,
): number | null {
  for (const x of xs) {
    if (x < 0 || x + width > sheet.width) continue;
    const candidateRect: PlacedRect = { x, y: shelfY, width, height };
    const dx = x - rotatedMin.x;
    const dy = shelfY - rotatedMin.y;
    if (candidateCollides(rotatedHull, instanceHasBendLines, dx, dy, candidateRect, placed, sheet.spacing, sheet.bendClearance)) continue;
    return x;
  }
  return null;
}

interface Fit {
  x: number;
  y: number;
  rotationDeg: number;
  width: number;
  height: number;
  rotatedHull: Polygon;
  rotatedMin: Point;
}

/**
 * Tries every allowed rotation of `instance` against every already-open
 * shelf (most-recent `SHELF_WINDOW` only) and commits the best fit —
 * least wasted shelf height among those that fit — or, failing that, opens
 * a new shelf above the highest existing one. Returns false only if the
 * instance fits nowhere on this sheet at all (no existing shelf, and no
 * feasible new one within the sheet's remaining height/width).
 */
function tryPlaceOnSheet(state: SheetState, instance: Instance, sheet: SheetConfig): boolean {
  let best: Fit | null = null;
  let bestWaste = Infinity;

  // Rotation is the outer loop, shelf the inner one — the rotated hull only
  // depends on rotationDeg, not on which shelf is being tried, so computing
  // it once per rotation (not once per shelf-times-rotation pair) avoids
  // redundant convexHull/rotate work that otherwise scales with shelf count
  // for no benefit; this alone cut a 1600-instance stress case from ~13s
  // back down near the pre-shelf-rewrite baseline.
  const shelvesToTry = state.shelves.length > SHELF_WINDOW ? state.shelves.slice(-SHELF_WINDOW) : state.shelves;
  const shelfXCandidates = shelvesToTry.map((shelf) =>
    generateShelfXCandidates(shelf.items, shelf.yStart, instance.hasBendLines, sheet.spacing, sheet.bendClearance),
  );

  for (const rotationDeg of instance.rotations) {
    const rotatedHull = convexHull(rotate(instance.outline, rotationDeg));
    const { width, height } = boundingBox(rotatedHull);
    const rotatedMin = boundingBoxMin(rotatedHull);

    for (let i = 0; i < shelvesToTry.length; i++) {
      const shelf = shelvesToTry[i];
      if (height > shelf.height) continue; // wouldn't fit this shelf's already-fixed height
      const waste = shelf.height - height;
      if (waste > bestWaste) continue; // can't beat the current best from this shelf
      const x = findXOnShelf(shelfXCandidates[i], rotatedHull, instance.hasBendLines, rotatedMin, width, height, shelf.yStart, state.placed, sheet);
      if (x === null) continue;
      if (waste < bestWaste || (best && x < best.x)) {
        bestWaste = waste;
        best = { x, y: shelf.yStart, rotationDeg, width, height, rotatedHull, rotatedMin };
      }
    }
  }

  let openedShelf: Shelf | null = null;
  if (!best) {
    const last = state.shelves[state.shelves.length - 1];
    // The gap above the last shelf needs to be bend-aware too, not just the
    // base kerf — checked against whether *any* of that shelf's occupants
    // have a bend line, since the new instance could end up placed right
    // above one of them at x=0. This is only the starting point, not the
    // sole guarantee of correctness: the real collision check below (not
    // skipped, unlike an earlier version of this function that assumed a
    // brand-new empty shelf can never collide with anything — true for the
    // base kerf gap alone, but not once bend clearance can widen the
    // required gap beyond it) is what actually proves this placement safe.
    const lastShelfHasBendLines = last?.items.some((item) => item.hasBendLines) ?? false;
    const gap = effectiveSpacing(instance.hasBendLines, lastShelfHasBendLines, sheet.spacing, sheet.bendClearance);
    const nextY = last ? last.yStart + last.height + gap : 0;
    let smallestHeight = Infinity;
    for (const rotationDeg of instance.rotations) {
      const rotatedHull = convexHull(rotate(instance.outline, rotationDeg));
      const { width, height } = boundingBox(rotatedHull);
      if (width > sheet.width || nextY + height > sheet.height) continue;
      if (height > smallestHeight) continue;
      const rotatedMin = boundingBoxMin(rotatedHull);
      const dx = 0 - rotatedMin.x;
      const dy = nextY - rotatedMin.y;
      const candidateRect: PlacedRect = { x: 0, y: nextY, width, height };
      if (candidateCollides(rotatedHull, instance.hasBendLines, dx, dy, candidateRect, state.placed, sheet.spacing, sheet.bendClearance)) continue;
      smallestHeight = height;
      best = { x: 0, y: nextY, rotationDeg, width, height, rotatedHull, rotatedMin };
    }
    if (best) openedShelf = { yStart: best.y, height: best.height, items: [] };
  }

  if (!best) return false;

  const dx = best.x - best.rotatedMin.x;
  const dy = best.y - best.rotatedMin.y;
  const placedInstance: PlacedInstance = {
    rect: { x: best.x, y: best.y, width: best.width, height: best.height },
    hull: translate(best.rotatedHull, dx, dy),
    hasBendLines: instance.hasBendLines,
  };

  if (openedShelf) {
    openedShelf.items.push(placedInstance);
    state.shelves.push(openedShelf);
  } else {
    const shelf = state.shelves.find((s) => Math.abs(s.yStart - best!.y) < Y_EPSILON)!;
    shelf.items.push(placedInstance);
  }
  state.placed.push(placedInstance);
  state.placements.push({ partId: instance.partId, x: dx, y: dy, rotationDeg: best.rotationDeg });
  return true;
}

function partFitsSheetInSomeRotation(part: Part, sheet: SheetConfig): boolean {
  return candidateRotations(part).some((deg) => {
    const { width, height } = boundingBox(rotate(part.outline, deg));
    return width <= sheet.width && height <= sheet.height;
  });
}

/**
 * Downward gravity compaction pass:
 * Takes the shelf-placed instances and slides them downward along Y as far
 * as geometrically possible without colliding with any settled items below or
 * crossing the usable sheet floor (y = 0).
 *
 * This eliminates the dead vertical space caused by rigid shelf bounding-box
 * ceilings (e.g. where an irregular part's localized tab forces an entire
 * shelf upwards).
 *
 * Performance: only a settled item whose x-range overlaps this item's x-range
 * can ever block its downward slide, and that set doesn't change as the
 * coarse/fine search below probes different y values for the same item — so
 * it's filtered once per item, up front, rather than rescanning every settled
 * item at every single step. Every neighbor that could actually collide is
 * still checked at every step; nothing correctness-relevant is skipped.
 */
function compactSheetPlacementsDownward(state: SheetState, sheet: SheetConfig): void {
  if (state.placed.length <= 1) return;

  // Order indices by current rect.y ascending so lower items settle first
  const order = state.placed.map((_, i) => i).sort((a, b) => state.placed[a].rect.y - state.placed[b].rect.y);
  const settledIndices: number[] = [];

  for (const idx of order) {
    const item = state.placed[idx];
    const initialY = item.rect.y;
    let bestY = initialY;

    const xOverlapping = settledIndices
      .map((sIdx) => {
        const other = state.placed[sIdx];
        const spacing = effectiveSpacing(item.hasBendLines, other.hasBendLines, sheet.spacing, sheet.bendClearance);
        return { other, spacing };
      })
      .filter(({ other, spacing }) => xRangesOverlap(item.rect, other.rect, spacing));

    // Fast coarse step down (5mm), then fine step down (1mm)
    for (const step of [5, 1]) {
      let targetY = bestY - step;
      while (targetY >= 0) {
        const dy = targetY - initialY;
        const testRect: PlacedRect = { ...item.rect, y: targetY };
        const testHull = translate(item.hull, 0, dy);

        let collides = false;
        for (const { other, spacing } of xOverlapping) {
          if (rectsOverlap(testRect, other.rect, spacing) && polygonsCollide(testHull, other.hull, spacing)) {
            collides = true;
            break;
          }
        }
        if (collides) break;
        bestY = targetY;
        targetY -= step;
      }
    }

    if (bestY < initialY) {
      const totalDy = bestY - initialY;
      item.rect.y = bestY;
      item.hull = translate(item.hull, 0, totalDy);
      state.placements[idx].y += totalDy;
    }
    settledIndices.push(idx);
  }
}

/**
 * `borderGap` (real stock margin — clamping allowance, warped/scrap edge
 * material) is applied by running the whole algorithm against an inset
 * "usable" rectangle instead of threading an offset through every shelf/x-
 * candidate/collision computation below — `usableSheet.width/height` shrink
 * by `2*borderGap`, everything else (shelves, candidates, collision) stays
 * in that frame unmodified, and the border offset is added back exactly
 * once, to each final `Placement.{x,y}`, when translating out to sheet-
 * absolute coordinates. This keeps `borderGap` a pure coordinate-frame
 * shift rather than a pervasive parameter change.
 */
function usableSheetConfig(sheet: SheetConfig): SheetConfig {
  const borderGap = Math.max(0, sheet.borderGap);
  return {
    ...sheet,
    width: Math.max(0, sheet.width - 2 * borderGap),
    height: Math.max(0, sheet.height - 2 * borderGap),
  };
}

export function nestBLF(parts: Part[], sheet: SheetConfig): NestResult {
  const requested = parts.reduce((sum, p) => sum + Math.max(0, p.quantity), 0);
  if (requested === 0) {
    return { sheets: [], requested: 0, placed: 0, failureReason: 'no_solution' };
  }

  const borderGap = Math.max(0, sheet.borderGap);
  const usableSheet = usableSheetConfig(sheet);
  const maxSheets = Math.max(1, sheet.sheetCount);
  const instances = expandInstances(parts);
  const sheetsState: SheetState[] = [];

  for (const instance of instances) {
    const placedOnExisting = sheetsState.some((state) => tryPlaceOnSheet(state, instance, usableSheet));
    if (placedOnExisting) continue;

    if (sheetsState.length < maxSheets) {
      const newSheet: SheetState = { placed: [], placements: [], shelves: [] };
      // Only count this sheet as "opened" if the instance actually fits on it —
      // an empty sheet from a too-big part shouldn't consume the sheet-count
      // budget or show up as a blank sheet in the result.
      if (tryPlaceOnSheet(newSheet, instance, usableSheet)) {
        sheetsState.push(newSheet);
      }
    }
    // else: sheet budget exhausted — instance stays unplaced, reflected in requested vs. placed
  }

  // Automatically settle each sheet downward to eliminate artificial shelf gaps
  for (const state of sheetsState) {
    compactSheetPlacementsDownward(state, usableSheet);
  }

  const sheets: NestSheet[] = sheetsState.map((state) => ({
    placements: state.placements.map((p) => ({ ...p, x: p.x + borderGap, y: p.y + borderGap })),
  }));
  const placed = sheets.reduce((sum, s) => sum + s.placements.length, 0);

  let failureReason: NestResult['failureReason'] = null;
  if (placed === 0) {
    const anyPartFits = parts.some((p) => p.quantity > 0 && partFitsSheetInSomeRotation(p, usableSheet));
    failureReason = anyPartFits ? 'no_solution' : 'plate_too_small';
  }

  return { sheets, requested, placed, failureReason };
}
