/**
 * Bottom-left-fill nesting — the v1 baseline algorithm (docs/PRD.md §9.2).
 * Shelf-based row packing, polygon-accurate collision (real outline for
 * concave parts, convex hull otherwise), 0/90/180/270deg rotation (8 angles
 * for `rotationAllowed: 'free'`), multi-start placement-order search.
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
 * Instances are expanded once, then placed in one of a few candidate orders
 * (`ORDERING_STRATEGIES` below — area-descending is the default/v1 original,
 * rotation-invariant unlike bbox area). For each instance: try every
 * already-open shelf (most-recent `SHELF_WINDOW` only, see below) at every
 * allowed rotation, and take the shelf+rotation with the least wasted
 * height (best-fit) among those that actually fit width-wise; only if none
 * do, open a new shelf directly above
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
 * Column splitting (guillotine-style): a single flat shelf list spans the
 * sheet's *entire* width, so a shelf's unused width past its one occupant is
 * wasted for the sheet's full remaining height — nothing above or below
 * that shelf can ever reclaim it, because every new shelf also opens at the
 * sheet's left edge. This matters most for a part whose width can never
 * pair with itself on one shelf (its width times two, plus spacing, exceeds
 * the usable sheet width) — every shelf it opens then wastes the same
 * leftover strip for the sheet's entire height. `SheetState` now holds
 * `columns: Column[]` instead of a single shelf list — each `Column` is an
 * independently-bounded x-range (`xStart`/`width`) with its *own* shelf
 * stack, so a part like that can still get its own sub-lane. The very first
 * time a column's *first* shelf is placed, if a second copy of that same
 * item wouldn't fit beside it on the same shelf, and the leftover width is
 * at least `MIN_COLUMN_SPLIT_WIDTH_MM`, the column shrinks to just that
 * item's footprint and the remainder becomes a brand-new sibling `Column`,
 * free to grow its own shelf stack (e.g. a rotated version of the same
 * part, now narrow-side-up, can stack several abreast within that reclaimed
 * lane). Gating on "would a second copy fit" rather than "is there any
 * leftover at all" matters: a column still wide enough to share its first
 * shelf is left alone, so the existing shelf x-candidate search gets the
 * chance to pack same-size neighbors onto it directly, instead of the
 * column narrowing itself down before that search ever runs. Each column
 * attempts a split at most once (`splitAttempted`), and every split
 * conserves total width while requiring each side to be at least
 * `MIN_COLUMN_SPLIT_WIDTH_MM`, so the number of columns a sheet can ever
 * produce is bounded by `usable width / MIN_COLUMN_SPLIT_WIDTH_MM` — a
 * small constant set by sheet geometry, not by instance count, which is why
 * the column search below is *not* windowed the way shelves are (unlike
 * shelves-per-column, column count can't grow with how much is already
 * placed). Column bookkeeping only narrows *where* new candidate positions
 * are generated — the real collision check against `state.placed` is exact
 * and column-agnostic, so a bookkeeping mistake here could waste placement
 * opportunities but can never let a real overlap through.
 *
 * Still short of true no-fit-polygon nesting (`nestNFP`, docs/PRD.md §9.2's
 * still-open v1.1 upgrade — see the PRD's reconsideration of whether NFP is
 * even the right next algorithm family, not assumed) in the ways already
 * documented before this shelf rewrite: vertex-based candidates approximate
 * the touching positions NFP would compute exactly, and shelf packing means
 * an item's bottom always sits flush on its shelf's floor, so it can't
 * nestle vertically within its own row the way true NFP could — within-row
 * tightness now comes only from the x-axis hull-vertex search. Two remaining
 * gaps are, however, real, bounded mitigations rather than open gaps:
 * collision uses each concave part's *real outline*, not its hull, once its
 * hull is more than `CONCAVITY_AREA_RATIO` bigger than its true area — so a
 * Z-bracket/notched part's neighbors can tuck as close as the real geometry
 * allows, not just during the downward-compaction pass (which already used
 * real outlines) but during the placement search itself. And
 * `rotationAllowed: 'free'` searches 8 angles (`FREE_ROTATIONS`), not 4.
 * Neither is NFP-exact (NFP finds the single best-fitting point and angle;
 * this still only tries a fixed, discrete candidate/angle set), but both
 * close a real gap between this algorithm and what it claims to do.
 * Multi-start ordering (`ORDERING_STRATEGIES`, `nestBLF` below) is the other
 * half of this round's improvement — not a collision/rotation fix, but
 * borrowed directly from how SVGnest/Deepnest search placement order,
 * bounded to a few fixed heuristics instead of a full genetic algorithm.
 */
import type { NestResult, NestSheet, Part, Placement, Point, Polygon, SheetConfig } from '../types';
import { area, boundingBox, boundingBoxMin, convexHull, FLOAT_EPSILON_MM, perimeterLength, polygonsCollide, rotate, translate } from '../geometry/polygon';
import { subNestIntoHoles, packInstancesIntoHost, type SubNestResult, type HostCandidate } from './holeSubNest';

/**
 * `rotationAllowed: 'free'` means any angle, so collapsing it to the same 4
 * cardinal angles as a *fixed* 4-way part silently throws that away. True
 * continuous rotation is NFP territory (this is still a bbox/shelf-based
 * search, which only needs an axis-aligned bbox per candidate angle — it
 * doesn't require the angle itself to be cardinal), so a coarser middle
 * ground: 8 angles at 45° instead of 4 at 90°. This doubles the
 * rotation-loop cost for 'free' parts only (fixed-rotation parts are
 * untouched — `candidateRotations` still returns exactly
 * `part.rotationAllowed` for those), which is the right place to spend
 * extra search budget since those parts have no other constraint narrowing
 * their orientation.
 */
const FREE_ROTATIONS = Array.from({ length: 8 }, (_, i) => i * 45);

/**
 * How much bigger a part's convex hull is allowed to be than its real
 * outline area before the placement search switches from hull-vs-hull to
 * outline-vs-outline collision for that part. Below this ratio the hull is
 * essentially the same shape (a tessellated circle/arc is already convex,
 * so its hull has ~the same area as its outline) and hull collision stays
 * exact *and* cheap — no reason to pay for the pricier outline check. Above
 * it, the part has a real concavity (a notch, a Z-bracket's inside corner)
 * that hull padding was forcing extra, unnecessary clearance around — see
 * `polygon.ts`'s own `polygonsCollide` comment on why hull was chosen as the
 * default proxy in the first place, and the file-header paragraph above on
 * why this targeted exception doesn't reintroduce that cost broadly.
 */
const CONCAVITY_AREA_RATIO = 1.03;

/**
 * Multi-start only pays for itself on jobs small enough that tripling the
 * whole placement+compaction+hole-sub-nest pipeline is still fast — past
 * this many requested instances, a large job's latency matters more than
 * the (typically smaller, proportionally) quality gain, so `nestBLF` falls
 * back to the single, original area-descending ordering. This mirrors the
 * file's existing windowing philosophy: bound every cost dimension that
 * could otherwise scale with job size, not just the ones already bounded.
 */
const MULTI_START_INSTANCE_LIMIT = 300;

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

export interface PlacedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PlacedInstance {
  rect: PlacedRect;
  hull: Polygon;
  /**
   * The real (non-hull) rotated+translated outline — carried alongside
   * `hull` purely for `compactSheetPlacementsDownward`'s exact-outline
   * collision check (see that function). Placement search still uses
   * `hull` everywhere else; this field exists only because the hull's
   * inflated silhouette on a concave part (a tab/notch) was stopping
   * compaction from sliding a part as far down as its real shape allows,
   * leaving a visible, avoidable gap between stacked rows on a real job.
   */
  outline: Polygon;
  hasBendLines: boolean;
  /**
   * Optional (not every caller constructs this via `nestBLF`'s own search —
   * `holeSubNest.ts` builds its own `PlacedInstance` literals for instances
   * it places, which are never re-examined by this file's placement search
   * once hole sub-nesting runs, so they can safely default to "use hull").
   * See `CONCAVITY_AREA_RATIO` above.
   */
  collisionIsConcave?: boolean;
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
export function effectiveSpacing(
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

/**
 * An independent x-range of the sheet, with its own shelf stack — see the
 * "Column splitting" paragraph in the file header. `xStart`/`width` bound
 * every shelf-x-candidate and new-shelf-opening check run inside this
 * column; they never cross into a sibling column's range.
 */
interface Column {
  xStart: number;
  width: number;
  shelves: Shelf[];
  /** Caps this column to one split attempt (right after its first shelf is placed) — see file header. */
  splitAttempted: boolean;
}

export interface SheetState {
  /** Every instance placed on this sheet, across all columns/shelves — what `candidateCollides` checks a new candidate against (unwindowed; see file header on why). */
  placed: PlacedInstance[];
  placements: Placement[];
  columns: Column[];
}

export interface Instance {
  partId: string;
  outline: Polygon;
  areaValue: number;
  rotations: number[];
  hasBendLines: boolean;
  /** See `CONCAVITY_AREA_RATIO` above — precomputed once per part, not per candidate, since it only depends on the unrotated outline. */
  collisionIsConcave: boolean;
}

function candidateRotations(part: Part): number[] {
  if (part.rotationAllowed === 'free') return FREE_ROTATIONS;
  return part.rotationAllowed.length > 0 ? part.rotationAllowed : [0];
}

/**
 * The per-part fields of an `Instance` that don't depend on which specific
 * copy (quantity index, or — for `instancesFromPlacements` below — which
 * already-placed Placement) is being built. Shared by `expandInstancesRaw`
 * (fresh, not-yet-placed instances) and `instancesFromPlacements` (the hole
 * backfill pass's candidate pool, built from instances already placed
 * elsewhere) so the area/rotation/concavity derivation can't drift between
 * the two call sites.
 */
function instanceTemplateForPart(part: Part): Pick<Instance, 'areaValue' | 'rotations' | 'hasBendLines' | 'collisionIsConcave'> {
  const areaValue = Math.abs(area(part.outline));
  const rotations = candidateRotations(part);
  const hasBendLines = (part.bendLines?.length ?? 0) > 0;
  const hullArea = Math.abs(area(convexHull(part.outline)));
  const collisionIsConcave = hullArea > areaValue * CONCAVITY_AREA_RATIO;
  return { areaValue, rotations, hasBendLines, collisionIsConcave };
}

/** Every requested instance, unsorted — the common expansion every ordering strategy below sorts differently. */
function expandInstancesRaw(parts: Part[]): Instance[] {
  const instances: Instance[] = [];
  for (const part of parts) {
    if (part.quantity <= 0) continue;
    const template = instanceTemplateForPart(part);
    for (let i = 0; i < part.quantity; i++) {
      instances.push({ partId: part.id, outline: part.outline, ...template });
    }
  }
  return instances;
}

/**
 * Turns already-placed *regular* instances (not hosts, not already
 * hole-nested) into an `Instance[]` candidate pool — the hole backfill pass
 * below's equivalent of `expandInstancesRaw`, except the source is "already
 * placed somewhere ordinary" rather than "not yet placed at all". Lets
 * `subNestIntoHoles` (unmodified) be reused as-is for backfill: it doesn't
 * care whether a candidate instance is fresh or a relocation, only that it's
 * a valid `Instance`.
 */
function instancesFromPlacements(placements: Placement[], parts: Part[]): Instance[] {
  const partsById = new Map(parts.map((p) => [p.id, p]));
  const instances: Instance[] = [];
  for (const placement of placements) {
    const part = partsById.get(placement.partId);
    if (!part) continue;
    instances.push({ partId: part.id, outline: part.outline, ...instanceTemplateForPart(part) });
  }
  return instances;
}

/**
 * Leftover floor space on each shelf whose occupant(s) didn't use their
 * column's full width — the *internal* gap `calculateSheetRemnant` can't see
 * (it only derives the single outer top/right remnant from the bbox of
 * every placement combined). Returned largest-first, same ordering
 * philosophy as `subNestIntoHoles`'s hole-candidate sort.
 *
 * `hostHasBendLines` only looks at the shelf's own rightmost occupant, not
 * neighbors on the shelf above/below — a known precision gap (costs a little
 * yield on a near-miss candidate that the caller's real collision check then
 * correctly rejects) rather than a safety one, same category as
 * `subNestIntoHoles`'s own documented unrotated-bbox pre-filter limitation.
 */
function deriveShelfSlivers(state: SheetState): HostCandidate[] {
  const slivers: HostCandidate[] = [];
  for (const column of state.columns) {
    for (const shelf of column.shelves) {
      if (shelf.items.length === 0) continue;
      // The item actually bordering the sliver, not "any item on this
      // shelf" — items further left never touch it.
      let rightmost = shelf.items[0];
      for (const item of shelf.items) {
        if (item.rect.x + item.rect.width > rightmost.rect.x + rightmost.rect.width) rightmost = item;
      }
      const rightEdge = rightmost.rect.x + rightmost.rect.width;
      const sliverWidth = column.xStart + column.width - rightEdge;
      if (sliverWidth < MIN_SLIVER_DIM_MM || shelf.height < MIN_SLIVER_DIM_MM) continue;

      const x = rightEdge;
      const y = shelf.yStart;
      slivers.push({
        polygon: [
          { x, y },
          { x: x + sliverWidth, y },
          { x: x + sliverWidth, y: y + shelf.height },
          { x, y: y + shelf.height },
        ],
        bboxWidth: sliverWidth,
        bboxHeight: shelf.height,
        bboxMin: { x, y },
        hostHasBendLines: rightmost.hasBendLines,
      });
    }
  }
  slivers.sort((a, b) => b.bboxWidth * b.bboxHeight - a.bboxWidth * a.bboxHeight);
  return slivers;
}

/**
 * Splices each hole-sub-nest result into `state.placed`/`state.placements`
 * immediately before its host — the cut-order guarantee writer.ts/
 * svgWriter.ts rely on (see holeSubNest.ts's header). Shared by the rescue
 * pass and the backfill pass in `runWithInstances` below, since both produce
 * the same `SubNestResult[]` shape and need the identical splice.
 */
function spliceSubNestResultsBeforeHosts(state: SheetState, results: SubNestResult[]): void {
  const insertionsByHost = new Map<Placement, SubNestResult[]>();
  for (const result of results) {
    const list = insertionsByHost.get(result.insertBeforeHost);
    if (list) list.push(result);
    else insertionsByHost.set(result.insertBeforeHost, [result]);
  }

  const newPlaced: PlacedInstance[] = [];
  const newPlacements: Placement[] = [];
  for (let i = 0; i < state.placements.length; i++) {
    const hostPlacement = state.placements[i];
    for (const result of insertionsByHost.get(hostPlacement) ?? []) {
      newPlaced.push(result.placed);
      newPlacements.push(result.placement);
    }
    newPlaced.push(state.placed[i]);
    newPlacements.push(hostPlacement);
  }
  state.placed = newPlaced;
  state.placements = newPlacements;
}

/**
 * Multi-start ordering (the SVGnest/Deepnest family's own placement-order
 * search, bounded to a few fixed heuristics instead of a full genetic
 * algorithm — see `nestBLF` below for the "run each, keep the best" loop).
 * Largest-area-first (the original v1 default) is usually right, but isn't
 * always: a long, thin part can have a small area yet dominate shelf height
 * or sheet width if placed late, so trying it first sometimes packs tighter.
 * Three cheap, distinct heuristics — not an attempt to approximate a true
 * search — chosen to be maximally different from each other rather than
 * minor variations of the same idea.
 */
const ORDERING_STRATEGIES: Array<(a: Instance, b: Instance) => number> = [
  (a, b) => b.areaValue - a.areaValue,
  (a, b) => perimeterLength(b.outline) - perimeterLength(a.outline),
  (a, b) => {
    const am = boundingBox(a.outline);
    const bm = boundingBox(b.outline);
    return Math.max(bm.width, bm.height) - Math.max(am.width, am.height);
  },
];

function buildInstanceOrderings(parts: Part[]): Instance[][] {
  const raw = expandInstancesRaw(parts);
  return ORDERING_STRATEGIES.map((cmp) => [...raw].sort(cmp));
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
 * `polygonsCollide`'s own `FLOAT_EPSILON_MM`-relative tolerance, shared
 * from `geometry/polygon.ts`) means a borderline case falls through to the
 * exact check instead, which is where this bug actually surfaced on a real
 * shop file.
 */
function rectsOverlap(a: PlacedRect, b: PlacedRect, spacing: number): boolean {
  const margin = spacing - FLOAT_EPSILON_MM;
  return !(
    a.x + a.width + margin <= b.x ||
    b.x + b.width + margin <= a.x ||
    a.y + a.height + margin <= b.y ||
    b.y + b.height + margin <= a.y
  );
}

/** The x-only half of `rectsOverlap` — used by `compactSheetPlacementsDownward` to pre-filter which settled neighbors could possibly block a downward slide, independent of the y value being probed (see that function). */
function xRangesOverlap(a: PlacedRect, b: PlacedRect, spacing: number): boolean {
  const margin = spacing - FLOAT_EPSILON_MM;
  return !(a.x + a.width + margin <= b.x || b.x + b.width + margin <= a.x);
}

/** See this file's header comment — bounds both the shelf search and the per-shelf item search to keep total cost quadratic, not cubic, in placed-instance count. */
const SHELF_WINDOW = 25;

/**
 * How much leftover width a column's first shelf must leave behind before
 * it's worth carving off as its own sibling column (see file header's
 * "Column splitting" paragraph). Big enough that a genuinely narrow sliver
 * (a few mm of float noise or a near-exact fit) doesn't fragment the sheet
 * into a useless column; small enough to catch the real case this was built
 * for — a part whose "thin" dimension, rotated into that leftover space,
 * is well under 50mm for any real sheet-metal bracket or bar stock.
 */
const MIN_COLUMN_SPLIT_WIDTH_MM = 50;

/** Floor for a shelf-floor sliver to be worth offering to `packInstancesIntoHost` — smaller than `MIN_COLUMN_SPLIT_WIDTH_MM` since a sliver only ever has to host something the main pass already passed over, not a full bracket. */
const MIN_SLIVER_DIM_MM = 10;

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
  candidateShape: Polygon,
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
    if (!translated) translated = translate(candidateShape, dx, dy);
    const otherShape = p.collisionIsConcave ? p.outline : p.hull;
    if (polygonsCollide(translated, otherShape, spacing)) return true;
  }
  return false;
}

/**
 * Candidate x-positions along one shelf's fixed floor: the shelf's owning
 * column's left edge, every occupant's right edge (abut it at whatever
 * spacing this pair actually requires — base kerf, or bend clearance if
 * either side has a bend line), and every occupant hull vertex that
 * actually touches the floor (within `FLOAT_EPSILON_MM` of `shelfY`) — the
 * latter is what lets a neighbor with a flat-ish bottom (most real parts)
 * nestle against its real silhouette instead of just its bbox corner. Only
 * the `SHELF_WINDOW` most-recently-placed occupants of this shelf are
 * considered, for the same cost reason as the shelf search itself. Sorted
 * ascending so the caller can take the first feasible one.
 */
function generateShelfXCandidates(
  items: PlacedInstance[],
  shelfY: number,
  columnXStart: number,
  instanceHasBendLines: boolean,
  baseSpacing: number,
  bendClearance?: number,
): number[] {
  const recent = items.length > SHELF_WINDOW ? items.slice(-SHELF_WINDOW) : items;
  const xs = new Set<number>([columnXStart]);
  for (const p of recent) {
    const spacing = effectiveSpacing(instanceHasBendLines, p.hasBendLines, baseSpacing, bendClearance);
    xs.add(p.rect.x + p.rect.width + spacing);
    for (const v of p.hull) {
      if (Math.abs(v.y - shelfY) < FLOAT_EPSILON_MM) xs.add(v.x);
    }
  }
  return Array.from(xs).sort((a, b) => a - b);
}

/** Lowest-x fitting, collision-free position for a rotated candidate sitting on shelf floor `shelfY`, within `[columnXStart, columnRight)`, or null if none fit. `candidateShape` is the instance's rotated hull, or its rotated outline for a concave part (see `CONCAVITY_AREA_RATIO`) — the caller decides which. */
function findXOnShelf(
  xs: number[],
  candidateShape: Polygon,
  instanceHasBendLines: boolean,
  rotatedMin: Point,
  width: number,
  height: number,
  shelfY: number,
  columnXStart: number,
  columnRight: number,
  placed: PlacedInstance[],
  sheet: SheetConfig,
): number | null {
  for (const x of xs) {
    if (x < columnXStart || x + width > columnRight) continue;
    const candidateRect: PlacedRect = { x, y: shelfY, width, height };
    const dx = x - rotatedMin.x;
    const dy = shelfY - rotatedMin.y;
    if (candidateCollides(candidateShape, instanceHasBendLines, dx, dy, candidateRect, placed, sheet.spacing, sheet.bendClearance)) continue;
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
  /** Which column this fit belongs to — a direct reference (not an index), since columns are never windowed/sliced (see file header). */
  column: Column;
}

/**
 * Tries every allowed rotation of `instance` against every already-open
 * shelf, across every already-open column (every column — not windowed,
 * since column count is bounded by sheet geometry, not instance count, see
 * file header; shelves within each column are still windowed to
 * `SHELF_WINDOW`), and commits the best fit — least wasted shelf height
 * among those that fit — or, failing that, opens a new shelf in whichever
 * column gives it the smallest height, above that column's own highest
 * existing shelf. Returns false only if the instance fits nowhere on this
 * sheet at all (no existing shelf in any column, and no feasible new shelf
 * in any column within the sheet's remaining height or that column's
 * width).
 */
function tryPlaceOnSheet(state: SheetState, instance: Instance, sheet: SheetConfig): boolean {
  let best: Fit | null = null;
  let bestWaste = Infinity;

  // Rotation is the outer loop, (column, shelf) pairs the inner one — the
  // rotated hull only depends on rotationDeg, not on which shelf is being
  // tried, so computing it once per rotation (not once per shelf-times-
  // rotation pair) avoids redundant convexHull/rotate work that otherwise
  // scales with shelf count for no benefit; this alone cut a 1600-instance
  // stress case from ~13s back down near the pre-shelf-rewrite baseline.
  // Each shelf's x-candidates depend only on its own occupants, not on
  // rotation, so they're precomputed once here too, flattened across every
  // column.
  const shelfCandidates: { column: Column; shelf: Shelf; xs: number[] }[] = [];
  for (const column of state.columns) {
    const shelvesToTry = column.shelves.length > SHELF_WINDOW ? column.shelves.slice(-SHELF_WINDOW) : column.shelves;
    for (const shelf of shelvesToTry) {
      const xs = generateShelfXCandidates(shelf.items, shelf.yStart, column.xStart, instance.hasBendLines, sheet.spacing, sheet.bendClearance);
      shelfCandidates.push({ column, shelf, xs });
    }
  }

  for (const rotationDeg of instance.rotations) {
    // Always derive the hull from the rotated outline (not a separate
    // `rotate()` call) — one rotate per rotation either way, concave or
    // not, so the concavity branch below costs nothing extra over the
    // original hull-only path.
    const rotatedOutline = rotate(instance.outline, rotationDeg);
    const rotatedHull = convexHull(rotatedOutline);
    const { width, height } = boundingBox(rotatedHull);
    const rotatedMin = boundingBoxMin(rotatedHull);
    const collisionShape = instance.collisionIsConcave ? rotatedOutline : rotatedHull;

    for (const { column, shelf, xs } of shelfCandidates) {
      if (height > shelf.height) continue; // wouldn't fit this shelf's already-fixed height
      const waste = shelf.height - height;
      if (waste > bestWaste) continue; // can't beat the current best from this shelf
      const x = findXOnShelf(xs, collisionShape, instance.hasBendLines, rotatedMin, width, height, shelf.yStart, column.xStart, column.xStart + column.width, state.placed, sheet);
      if (x === null) continue;
      if (waste < bestWaste || (best && x < best.x)) {
        bestWaste = waste;
        best = { x, y: shelf.yStart, rotationDeg, width, height, rotatedHull, rotatedMin, column };
      }
    }
  }

  let openedShelf: Shelf | null = null;
  if (!best) {
    // No existing shelf in any column fits — try opening a brand-new shelf.
    // Columns are tried in ascending order of how much height they've
    // already used, not by whichever gives the globally smallest new-shelf
    // height: a column with a smaller fixed per-shelf height (e.g. this
    // item lying flat) will always look better by that metric than a
    // column needing a taller orientation (e.g. this item standing on its
    // narrow end) — so "always take the smallest absolute height" would
    // keep extending the first column indefinitely and never touch a
    // sibling column that genuinely needs the taller orientation to be
    // used at all. Least-used-height-first balances load across columns
    // instead. Within whichever column is chosen, the
    // smallest-height-among-fitting-rotations rule still applies, to keep
    // minimizing local waste.
    const columnsByUsedHeight = state.columns
      .map((column) => {
        const last = column.shelves[column.shelves.length - 1];
        const usedHeight = last ? last.yStart + last.height : 0;
        return { column, last, usedHeight };
      })
      .sort((a, b) => a.usedHeight - b.usedHeight);

    for (const { column, last } of columnsByUsedHeight) {
      // The gap above the last shelf needs to be bend-aware too, not just the
      // base kerf — checked against whether *any* of that shelf's occupants
      // have a bend line, since the new instance could end up placed right
      // above one of them at this column's left edge. This is only the
      // starting point, not the sole guarantee of correctness: the real
      // collision check below (not skipped, unlike an earlier version of
      // this function that assumed a brand-new empty shelf can never
      // collide with anything — true for the base kerf gap alone, but not
      // once bend clearance can widen the required gap beyond it) is what
      // actually proves this placement safe.
      const lastShelfHasBendLines = last?.items.some((item) => item.hasBendLines) ?? false;
      const gap = effectiveSpacing(instance.hasBendLines, lastShelfHasBendLines, sheet.spacing, sheet.bendClearance);
      const nextY = last ? last.yStart + last.height + gap : 0;
      let bestHeightInColumn = Infinity;
      let columnFit: Fit | null = null;
      for (const rotationDeg of instance.rotations) {
        const rotatedOutline = rotate(instance.outline, rotationDeg);
        const rotatedHull = convexHull(rotatedOutline);
        const { width, height } = boundingBox(rotatedHull);
        if (width > column.width || nextY + height > sheet.height) continue;
        if (height > bestHeightInColumn) continue;
        const rotatedMin = boundingBoxMin(rotatedHull);
        const dx = column.xStart - rotatedMin.x;
        const dy = nextY - rotatedMin.y;
        const candidateRect: PlacedRect = { x: column.xStart, y: nextY, width, height };
        const collisionShape = instance.collisionIsConcave ? rotatedOutline : rotatedHull;
        if (candidateCollides(collisionShape, instance.hasBendLines, dx, dy, candidateRect, state.placed, sheet.spacing, sheet.bendClearance)) continue;
        bestHeightInColumn = height;
        columnFit = { x: column.xStart, y: nextY, rotationDeg, width, height, rotatedHull, rotatedMin, column };
      }
      if (columnFit) {
        best = columnFit;
        break; // least-used column that can fit this instance at all — stop here
      }
    }
    if (best) openedShelf = { yStart: best.y, height: best.height, items: [] };
  }

  if (!best) return false;
  // `best` is narrowed non-null here by the early return above, but that
  // narrowing doesn't carry into the `.find()` closure below (TS can't
  // prove a `let` hasn't changed by the time a closure actually runs) —
  // capturing it in a `const` makes the non-null guarantee visible inside
  // closures too, without a `best!` force-unwrap that would silently throw
  // if the shelf lookup ever failed to match instead.
  const resolvedBest = best;

  const dx = resolvedBest.x - resolvedBest.rotatedMin.x;
  const dy = resolvedBest.y - resolvedBest.rotatedMin.y;
  const rotatedOutline = rotate(instance.outline, resolvedBest.rotationDeg);
  const placedInstance: PlacedInstance = {
    rect: { x: resolvedBest.x, y: resolvedBest.y, width: resolvedBest.width, height: resolvedBest.height },
    hull: translate(resolvedBest.rotatedHull, dx, dy),
    outline: translate(rotatedOutline, dx, dy),
    hasBendLines: instance.hasBendLines,
    collisionIsConcave: instance.collisionIsConcave,
  };

  const column = resolvedBest.column;
  const isFirstShelfInColumn = column.shelves.length === 0;

  if (openedShelf) {
    openedShelf.items.push(placedInstance);
    column.shelves.push(openedShelf);
  } else {
    const shelf = column.shelves.find((s) => Math.abs(s.yStart - resolvedBest.y) < FLOAT_EPSILON_MM);
    if (!shelf) throw new Error('tryPlaceOnSheet: no shelf found at the y this instance was just placed on — column/shelf bookkeeping is inconsistent');
    shelf.items.push(placedInstance);
  }
  state.placed.push(placedInstance);
  state.placements.push({ partId: instance.partId, x: dx, y: dy, rotationDeg: resolvedBest.rotationDeg });

  // Column splitting — see file header. Only ever attempted once per
  // column, right after its first shelf is placed. Gated on whether a
  // *second* copy of the item just placed could share this same shelf
  // (`wouldPairFit`), not merely on whether there's leftover width: if a
  // same-size neighbor would fit, the existing shelf x-candidate search
  // (`generateShelfXCandidates`/`findXOnShelf`, unchanged) already finds it
  // on its own, so splitting here would only narrow the column down to one
  // item's footprint before that search gets the chance — splitting is
  // reserved for the case this was actually built for: a column whose
  // width can never be shared by two of what was just placed, no matter
  // how it's positioned.
  if (isFirstShelfInColumn && !column.splitAttempted) {
    column.splitAttempted = true;
    // The gap on both sides of the split boundary (this item's right edge,
    // and the sibling column's own left edge) must be bend-aware, same as
    // every other spacing decision in this file. A self-pairing estimate
    // (this item against itself) is the right conservative choice: it's
    // the actual required gap if the sibling column ends up holding more
    // of this same part, and erring generous only costs a little
    // reclaimable width — whereas using the base kerf alone here would
    // under-space a bend-bearing part's sibling column, and the real
    // collision check would then reject everything placed against that
    // boundary.
    const splitSpacing = effectiveSpacing(instance.hasBendLines, instance.hasBendLines, sheet.spacing, sheet.bendClearance);
    const wouldPairFit = 2 * resolvedBest.width + splitSpacing <= column.width;
    const leftover = column.width - resolvedBest.width - splitSpacing;
    if (!wouldPairFit && leftover >= MIN_COLUMN_SPLIT_WIDTH_MM) {
      const siblingXStart = column.xStart + resolvedBest.width + splitSpacing;
      column.width = resolvedBest.width + splitSpacing;
      state.columns.push({ xStart: siblingXStart, width: leftover, shelves: [], splitAttempted: false });
    }
  }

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
 *
 * Collision here checks each item's real `outline`, not its `hull` (unlike
 * the placement search above) — this pass runs once per sheet, not once per
 * candidate position, so the exact check is affordable, and it matters: a
 * concave part (a tab/notch) has a hull that's measurably bigger than its
 * real shape, which was silently capping how far a part could settle and
 * leaving a visible, avoidable gap above it on a real job.
 */
export function compactSheetPlacementsDownward(state: SheetState, sheet: SheetConfig): void {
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
        const testOutline = translate(item.outline, 0, dy);

        let collides = false;
        for (const { other, spacing } of xOverlapping) {
          if (rectsOverlap(testRect, other.rect, spacing) && polygonsCollide(testOutline, other.outline, spacing)) {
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
      item.outline = translate(item.outline, 0, totalDy);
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

/**
 * One full placement+compaction+hole-sub-nest run against a single,
 * already-ordered `instances` array — everything `nestBLF` used to do
 * directly before multi-start ordering wrapped it in a "run each candidate
 * ordering, keep the best" loop. Pulled out verbatim so the orderings loop
 * below can call it once per strategy without duplicating this logic.
 */
function runWithInstances(instances: Instance[], parts: Part[], usableSheet: SheetConfig, maxSheets: number): SheetState[] {
  const sheetsState: SheetState[] = [];
  // Instances the main shelf/column pass couldn't place anywhere at all —
  // handed to the hole sub-nesting pass below as the only candidates it's
  // allowed to try (it never reconsiders something the main pass already
  // placed, see holeSubNest.ts's header).
  const unplacedInstances: Instance[] = [];

  for (const instance of instances) {
    const placedOnExisting = sheetsState.some((state) => tryPlaceOnSheet(state, instance, usableSheet));
    if (placedOnExisting) continue;

    let placedOnNewSheet = false;
    if (sheetsState.length < maxSheets) {
      const newSheet: SheetState = {
        placed: [],
        placements: [],
        columns: [{ xStart: 0, width: usableSheet.width, shelves: [], splitAttempted: false }],
      };
      // Only count this sheet as "opened" if the instance actually fits on it —
      // an empty sheet from a too-big part shouldn't consume the sheet-count
      // budget or show up as a blank sheet in the result.
      if (tryPlaceOnSheet(newSheet, instance, usableSheet)) {
        sheetsState.push(newSheet);
        placedOnNewSheet = true;
      }
    }
    // Sheet budget exhausted, or this instance doesn't fit even a brand-new
    // sheet — either way it's unplaced by the main pass, reflected in
    // requested vs. placed unless hole sub-nesting below rescues it.
    if (!placedOnNewSheet) unplacedInstances.push(instance);
  }

  // Automatically settle each sheet downward to eliminate artificial shelf gaps
  for (const state of sheetsState) {
    compactSheetPlacementsDownward(state, usableSheet);
  }

  // Hole sub-nesting (rescue): try to place whatever's still unplaced into
  // the interior holes of instances the main pass already placed. Runs
  // after compaction (holes move with their host) and processes sheets in
  // order — `unplacedInstances` is a shared pool that shrinks as instances
  // succeed, so an instance already rescued on sheet 1 is never attempted
  // again on sheet 2. `hostsUsedByRescue` records which host each sheet's
  // results went into (by the exact `insertBeforeHost` reference
  // `subNestIntoHoles` already returns — not `Placement.nestedInHoleOfPartId`,
  // which that field's own doc comment says isn't reliable for
  // disambiguating *which* same-part host when a sheet has more than one),
  // consulted by the backfill pass below so it never recomputes capacity
  // this pass already partially consumed.
  const hostsUsedByRescue = new Map<SheetState, Set<Placement>>();
  for (const state of sheetsState) {
    if (unplacedInstances.length === 0) break;
    const subNestResults = subNestIntoHoles(state.placements, parts, unplacedInstances, usableSheet);
    if (subNestResults.length === 0) continue;
    hostsUsedByRescue.set(state, new Set(subNestResults.map((r) => r.insertBeforeHost)));
    spliceSubNestResultsBeforeHosts(state, subNestResults);
  }

  // Sliver rescue: try whatever's STILL unplaced after hole-rescue against
  // shelf-floor slivers (see `deriveShelfSlivers`), same shared pool. A
  // sliver isn't inside another part's material the way a hole is, so a
  // placed instance here is a plain new placement — no cut-order splice.
  //
  // Unlike a hole (provably empty by construction — holeSubNest.ts's own
  // correctness argument), a sliver's bookkeeping predates
  // `compactSheetPlacementsDownward` above: a different shelf's item, with
  // no x-overlap against this sliver's own bordering item, can compact down
  // into it without that collision ever being checked elsewhere. So every
  // candidate gets an explicit real-geometry check against `state.placed`
  // before it's trusted, same as the main loop's `candidateCollides` does.
  for (const state of sheetsState) {
    if (unplacedInstances.length === 0) break;
    for (const sliver of deriveShelfSlivers(state)) {
      if (unplacedInstances.length === 0) break;
      const packed = packInstancesIntoHost(sliver, unplacedInstances, usableSheet);
      for (const p of packed) {
        const reallyClear = !state.placed.some((other) => {
          const spacing = effectiveSpacing(p.placed.hasBendLines, other.hasBendLines, usableSheet.spacing, usableSheet.bendClearance);
          return polygonsCollide(p.placed.outline, other.outline, spacing);
        });
        if (!reallyClear) {
          // Stale sliver bookkeeping — put the instance back in the shared
          // pool (re-sorted, not just appended, since later slivers still
          // rely on largest-first order) instead of silently dropping it.
          unplacedInstances.push(p.instance);
          unplacedInstances.sort((a, b) => b.areaValue - a.areaValue);
          continue;
        }
        state.placed.push(p.placed);
        state.placements.push({ partId: p.partId, x: p.x, y: p.y, rotationDeg: p.rotationDeg });
      }
    }
  }

  // Hole backfill: unlike the rescue pass above (which only ever considers
  // instances the main pass couldn't place anywhere), this proactively
  // relocates already-placed *regular* instances into hole capacity the
  // rescue pass didn't touch — even when nothing failed to place at all,
  // which is the common case the rescue pass structurally can't help with
  // (a roomy sheet where everything succeeds outside a hole never reaches
  // the rescue pass, even when the hole is sitting empty). Deliberately a
  // single bounded pass per sheet, not an iterative optimizer — same
  // "Scope (v1)" philosophy as holeSubNest.ts's own rescue pass, one level
  // up.
  const partsById = new Map(parts.map((part) => [part.id, part]));
  const isHost = (placement: Placement) => (partsById.get(placement.partId)?.holes?.length ?? 0) > 0;

  for (const state of sheetsState) {
    const usedByRescue = hostsUsedByRescue.get(state);
    const backfillHosts = state.placements.filter(
      (p) => isHost(p) && !p.nestedInHoleOfPartId && !usedByRescue?.has(p),
    );
    // Candidates are NOT excluded for having holes of their own (a
    // perforated decorative panel is still valid content for a bigger
    // part's hole) — only already-nested placements are excluded here. That
    // means a part can be simultaneously host-eligible (above) and a
    // candidate, so the pool actually SAFE to remove from is narrower than
    // this — see the removal step below.
    const regularPlacements = state.placements.filter((p) => !p.nestedInHoleOfPartId);
    if (backfillHosts.length === 0 || regularPlacements.length === 0) continue;

    const backfillCandidates = instancesFromPlacements(regularPlacements, parts);
    const backfillResults = subNestIntoHoles(backfillHosts, parts, backfillCandidates, usableSheet);
    if (backfillResults.length === 0) continue;

    // A placement is only safe to remove (as "the original copy" of a
    // relocated instance) if doing so can't orphan something depending on
    // it staying exactly where it is: every placement `backfillResults`
    // proposes as an `insertBeforeHost` target (whether or not that
    // specific proposal ends up accepted below — a host offered capacity
    // this pass stays protected even for a relocation that's later
    // dropped), and every placement an EARLIER pass (rescue) already gave
    // children to via the same array-order-adjacency mechanism. A
    // perforated candidate can end up with every one of its on-sheet
    // instances protected this way, in which case `subNestIntoHoles` may
    // have proposed relocating "a copy of that part" with no safe original
    // left to remove it from — fabricating one would silently duplicate a
    // physical part, so that result is dropped instead (below), same
    // "drop what can't be proven safe" shape the sliver-rescue pass above
    // already uses for its own `reallyClear` check.
    const hostsProposed = new Set(backfillResults.map((r) => r.insertBeforeHost));
    const protectedPlacements = new Set<Placement>(hostsProposed);
    // No dedicated e2e scenario exercises this specific union member (a
    // rescue-hosting placement that's also proposed as backfill content) —
    // not an oversight: any host whose hole is roomy enough to contain some
    // OTHER placement's full outline necessarily admits, by the exact same
    // containment check, anything small enough to be a genuine rescue
    // candidate for that smaller placement's own hole. So a "clean" (never
    // rescue-touched) host big enough to later receive this placement as a
    // backfill candidate would itself have already consumed any rescue
    // candidate first (being tried before the smaller hole, largest-first) —
    // making it rescue-touched too, and thus excluded from `backfillHosts`
    // above regardless of this protection. The branch is still correct and
    // worth keeping (defense in depth against a future change to that
    // ordering assumption), just not naturally triggerable through today's
    // largest-first hole search.
    if (usedByRescue) for (const p of usedByRescue) protectedPlacements.add(p);

    // Indexed pool lookup plus a single rebuild pass (both O(N) once), not a
    // per-result rescan of `state.placements` followed by a per-result
    // `.splice()` (each `.splice()` alone is O(N)) — this file's own
    // windowing philosophy already exists because of a real 1600-instance
    // job, and `backfillResults` can be a large fraction of that.
    const indicesByPartId = new Map<string, number[]>();
    for (let i = 0; i < state.placements.length; i++) {
      const placement = state.placements[i];
      if (placement.nestedInHoleOfPartId || protectedPlacements.has(placement)) continue;
      const pool = indicesByPartId.get(placement.partId);
      if (pool) pool.push(i);
      else indicesByPartId.set(placement.partId, [i]);
    }
    const indicesToRemove = new Set<number>();
    const acceptedResults: SubNestResult[] = [];
    for (const result of backfillResults) {
      const idx = indicesByPartId.get(result.placement.partId)?.pop();
      if (idx === undefined) continue; // no provably-safe original left — drop this relocation, keep the instance where it already is
      indicesToRemove.add(idx);
      acceptedResults.push(result);
    }
    if (acceptedResults.length === 0) continue;
    if (indicesToRemove.size > 0) {
      const newPlacements: Placement[] = [];
      const newPlaced: PlacedInstance[] = [];
      for (let i = 0; i < state.placements.length; i++) {
        if (indicesToRemove.has(i)) continue;
        newPlacements.push(state.placements[i]);
        newPlaced.push(state.placed[i]);
      }
      state.placements = newPlacements;
      state.placed = newPlaced;
    }

    spliceSubNestResultsBeforeHosts(state, acceptedResults);

    // Hole-nested children are excluded from the compactable view (compaction
    // has no concept of their hole-boundary constraint). Hosts-with-children
    // stay IN the view, though — a host's full outline (holes included;
    // Part.outline never subtracts them) is what keeps every *other* regular
    // item from sliding into the space it occupies, same as the main pass.
    // So a host is left free to move if genuinely unblocked, and if it does,
    // its children are translated by the identical delta afterward (below) —
    // otherwise their position would silently stop matching the hole they
    // were validated against. "Which children belong to which host" is
    // array-order adjacency (the contiguous hole-nested run immediately
    // preceding a host — see `spliceSubNestResultsBeforeHosts`), not
    // `Placement.nestedInHoleOfPartId` partId-matching, which that field's
    // own doc comment says is unreliable when a sheet has more than one
    // instance of the same host part.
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
    const yBeforeByHost = new Map<Placement, number>([...hostsWithChildren].map((h) => [h, h.y]));

    // `compactSheetPlacementsDownward` mutates placement/placed objects in
    // place rather than replacing or reordering them, and this temporary
    // view shares those exact object references with `state`, so the
    // mutation is already reflected in `state.placed`/`state.placements`
    // once this call returns; no re-merge step is needed.
    const regularEntries = state.placements
      .map((placement, i) => ({ placement, placed: state.placed[i] }))
      .filter((e) => !e.placement.nestedInHoleOfPartId);
    compactSheetPlacementsDownward(
      {
        placed: regularEntries.map((e) => e.placed),
        placements: regularEntries.map((e) => e.placement),
        columns: state.columns,
      },
      usableSheet,
    );

    // Propagate each moved host's vertical delta to its children (compaction
    // only ever translates vertically, never horizontally — see that
    // function's own body). Index map built once rather than an `.indexOf()`
    // per host — same reasoning as the removal step above.
    const placementIndex = new Map<Placement, number>(state.placements.map((p, i) => [p, i]));
    for (const host of hostsWithChildren) {
      const dy = host.y - (yBeforeByHost.get(host) ?? host.y);
      if (dy === 0) continue;
      const hostIdx = placementIndex.get(host)!;
      for (let i = hostIdx - 1; i >= 0 && state.placements[i].nestedInHoleOfPartId; i--) {
        state.placements[i].y += dy;
        state.placed[i].rect.y += dy;
        state.placed[i].outline = translate(state.placed[i].outline, 0, dy);
        state.placed[i].hull = translate(state.placed[i].hull, 0, dy);
      }
    }
  }

  return sheetsState;
}

/** Sum, across every sheet, of the tallest occupied y-extent — a cheap compactness proxy used only to break ties between orderings that place the same count on the same number of sheets (see `nestBLF` below). Not area-based (summing real part areas would need a part lookup per placement) and not meant to be a general yield metric — `src/utils/nestMetrics.ts` owns that. */
function usedHeightSum(sheetsState: SheetState[]): number {
  let total = 0;
  for (const state of sheetsState) {
    let maxY = 0;
    for (const p of state.placed) maxY = Math.max(maxY, p.rect.y + p.rect.height);
    total += maxY;
  }
  return total;
}

export function nestBLF(parts: Part[], sheet: SheetConfig): NestResult {
  const requested = parts.reduce((sum, p) => sum + Math.max(0, p.quantity), 0);
  if (requested === 0) {
    return { sheets: [], requested: 0, placed: 0, failureReason: 'no_solution' };
  }

  const borderGap = Math.max(0, sheet.borderGap);
  const usableSheet = usableSheetConfig(sheet);
  const maxSheets = Math.max(1, sheet.sheetCount);

  // Multi-start ordering (see `ORDERING_STRATEGIES` above): run the full
  // pipeline once per candidate ordering and keep whichever placed the most
  // instances, using fewest sheets and least vertical extent as tiebreakers
  // — the same fitness priority SVGnest's own GA uses (fewest unplaceable,
  // then fewest bins, then narrowest/most-compact result), just searched
  // over a few fixed heuristics instead of a genetic algorithm. Bounded by
  // `MULTI_START_INSTANCE_LIMIT` so a large job's latency doesn't triple for
  // a proportionally smaller quality gain.
  const orderings = requested <= MULTI_START_INSTANCE_LIMIT
    ? buildInstanceOrderings(parts)
    : [expandInstancesRaw(parts).sort(ORDERING_STRATEGIES[0])];

  let bestSheetsState: SheetState[] | null = null;
  let bestPlaced = -1;
  let bestSheetCount = Infinity;
  let bestUsedHeight = Infinity;

  for (const instances of orderings) {
    const sheetsState = runWithInstances(instances, parts, usableSheet, maxSheets);
    const placedCount = sheetsState.reduce((sum, s) => sum + s.placed.length, 0);
    const sheetCount = sheetsState.length;
    const height = usedHeightSum(sheetsState);
    const better =
      placedCount > bestPlaced ||
      (placedCount === bestPlaced && sheetCount < bestSheetCount) ||
      (placedCount === bestPlaced && sheetCount === bestSheetCount && height < bestUsedHeight);
    if (better) {
      bestSheetsState = sheetsState;
      bestPlaced = placedCount;
      bestSheetCount = sheetCount;
      bestUsedHeight = height;
    }
  }

  // `orderings` always has at least one entry, so `bestSheetsState` is
  // always assigned by the loop above.
  const sheetsState = bestSheetsState as SheetState[];
  const sheets: NestSheet[] = sheetsState.map((state) => ({
    placements: state.placements.map((p) => ({ ...p, x: p.x + borderGap, y: p.y + borderGap })),
  }));
  const placed = bestPlaced;

  let failureReason: NestResult['failureReason'] = null;
  if (placed === 0) {
    const anyPartFits = parts.some((p) => p.quantity > 0 && partFitsSheetInSomeRotation(p, usableSheet));
    failureReason = anyPartFits ? 'no_solution' : 'plate_too_small';
  }

  return { sheets, requested, placed, failureReason };
}
