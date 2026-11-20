/**
 * Placement primitives shared by `nestBLF.ts` and any other placement
 * engine. Deliberately independent of `nestBLF.ts`'s shelf/column-specific
 * types (`PlacedInstance`, `SheetState`, `Shelf`, `Column`), which have no
 * equivalent outside a shelf-packing algorithm and stay in that file.
 */
import type { Part, Placement, Polygon, SheetConfig } from '../types';
import { area, boundingBox, convexHull, FLOAT_EPSILON_MM, perimeterLength } from '../geometry/polygon';

export interface PlacedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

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
 * that hull padding was forcing extra, unnecessary clearance around.
 */
const CONCAVITY_AREA_RATIO = 1.03;

/**
 * `borderGap` (real stock margin — clamping allowance, warped/scrap edge
 * material) is applied by running a placement algorithm against an inset
 * "usable" rectangle instead of threading an offset through every placement
 * computation — `usableSheet.width/height` shrink by `2*borderGap`,
 * everything else stays in that frame unmodified, and the border offset is
 * added back exactly once, to each final `Placement.{x,y}`, when
 * translating out to sheet-absolute coordinates. Shared by every placement
 * engine (`nestBLF.ts`, `nfp/nestNFP.ts`) so `borderGap` semantics can't
 * drift between them.
 */
export function usableSheetConfig(sheet: SheetConfig): SheetConfig {
  const borderGap = Math.max(0, sheet.borderGap);
  return {
    ...sheet,
    width: Math.max(0, sheet.width - 2 * borderGap),
    height: Math.max(0, sheet.height - 2 * borderGap),
  };
}

export function candidateRotations(part: Part): number[] {
  if (part.rotationAllowed === 'free') return FREE_ROTATIONS;
  return part.rotationAllowed.length > 0 ? part.rotationAllowed : [0];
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

/**
 * The per-part fields of an `Instance` that don't depend on which specific
 * copy (quantity index, or — for `instancesFromPlacements` below — which
 * already-placed Placement) is being built. Shared by `expandInstancesRaw`
 * (fresh, not-yet-placed instances) and `instancesFromPlacements` (the hole
 * backfill pass's candidate pool, built from instances already placed
 * elsewhere) so the area/rotation/concavity derivation can't drift between
 * the two call sites.
 */
export function instanceTemplateForPart(part: Part): Pick<Instance, 'areaValue' | 'rotations' | 'hasBendLines' | 'collisionIsConcave'> {
  const areaValue = Math.abs(area(part.outline));
  const rotations = candidateRotations(part);
  const hasBendLines = (part.bendLines?.length ?? 0) > 0;
  const hullArea = Math.abs(area(convexHull(part.outline)));
  const collisionIsConcave = hullArea > areaValue * CONCAVITY_AREA_RATIO;
  return { areaValue, rotations, hasBendLines, collisionIsConcave };
}

/** Every requested instance, unsorted — the common expansion every ordering strategy below sorts differently. */
export function expandInstancesRaw(parts: Part[]): Instance[] {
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
 * hole-nested) into an `Instance[]` candidate pool — the hole backfill pass's
 * equivalent of `expandInstancesRaw`, except the source is "already placed
 * somewhere ordinary" rather than "not yet placed at all". Lets
 * `subNestIntoHoles` (unmodified) be reused as-is for backfill: it doesn't
 * care whether a candidate instance is fresh or a relocation, only that it's
 * a valid `Instance`.
 */
export function instancesFromPlacements(placements: Placement[], parts: Part[]): Instance[] {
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
 * Multi-start ordering (the SVGnest/Deepnest family's own placement-order
 * search, bounded to a few fixed heuristics instead of a full genetic
 * algorithm). Largest-area-first (the original v1 default) is usually right,
 * but isn't always: a long, thin part can have a small area yet dominate
 * shelf height or sheet width if placed late, so trying it first sometimes
 * packs tighter. Three cheap, distinct heuristics — not an attempt to
 * approximate a true search — chosen to be maximally different from each
 * other rather than minor variations of the same idea.
 */
export const ORDERING_STRATEGIES: Array<(a: Instance, b: Instance) => number> = [
  (a, b) => b.areaValue - a.areaValue,
  (a, b) => perimeterLength(b.outline) - perimeterLength(a.outline),
  (a, b) => {
    const am = boundingBox(a.outline);
    const bm = boundingBox(b.outline);
    return Math.max(bm.width, bm.height) - Math.max(am.width, am.height);
  },
];

/**
 * A 4th ordering heuristic — most-concave-first (`hullArea - area`,
 * descending) — kept OUT of `ORDERING_STRATEGIES` deliberately: that array
 * is shared with `nestBLF.ts`'s own multi-start loop (via
 * `buildInstanceOrderings` below), and adding a 4th entry there would
 * silently make every `nestBLF` call do 4 passes instead of 3. `nestNFP.ts`
 * (whose own multi-start is cheap enough per-pass, thanks to its shared
 * `NfpCache`, to afford a 4th ordering) imports this directly instead.
 * Recomputed per comparison rather than cached on `Instance` — matches the
 * existing style of the other three comparators above, and is cheap at the
 * instance counts multi-start is actually used at.
 */
export const CONCAVITY_DESCENDING_ORDERING = (a: Instance, b: Instance): number => {
  const aConcavity = Math.abs(area(convexHull(a.outline))) - a.areaValue;
  const bConcavity = Math.abs(area(convexHull(b.outline))) - b.areaValue;
  return bConcavity - aConcavity;
};

export function buildInstanceOrderings(parts: Part[]): Instance[][] {
  const raw = expandInstancesRaw(parts);
  return ORDERING_STRATEGIES.map((cmp) => [...raw].sort(cmp));
}

/**
 * This pre-filter's whole job is to let a caller skip an exact polygon check
 * when it's *confident* two bboxes are already `spacing` apart — but a shelf
 * x-candidate is deliberately constructed as "neighbor's right edge +
 * spacing", i.e. exactly on that boundary, and accumulated rotate/translate
 * float error can land a hair under the true value. If this pre-filter is
 * too optimistic there, it skips the exact check entirely and a real (if
 * microscopic) violation slips through with no second chance to catch it.
 * Requiring a bit more margin than the bare `spacing` before confidently
 * calling something "clear" (matching `polygonsCollide`'s own
 * `FLOAT_EPSILON_MM`-relative tolerance, shared from `geometry/polygon.ts`)
 * means a borderline case falls through to the exact check instead, which is
 * where this bug actually surfaced on a real shop file.
 */
export function rectsOverlap(a: PlacedRect, b: PlacedRect, spacing: number): boolean {
  const margin = spacing - FLOAT_EPSILON_MM;
  return !(
    a.x + a.width + margin <= b.x ||
    b.x + b.width + margin <= a.x ||
    a.y + a.height + margin <= b.y ||
    b.y + b.height + margin <= a.y
  );
}

/**
 * Splices each hole-sub-nest result into `state.placed`/`state.placements`
 * immediately before its host — the cut-order guarantee writer.ts/
 * svgWriter.ts rely on (see `holeSubNest.ts`'s header). Generic over the
 * placed-instance shape `T` (rather than `nestBLF.ts`'s concrete
 * `PlacedInstance`) so both `nestBLF.ts`'s shelf/column state and a future
 * `nestNFP` state shape can share this exact splice logic without either
 * file importing the other's internal types.
 */
export function spliceSubNestResultsBeforeHosts<T>(
  state: { placed: T[]; placements: Placement[] },
  results: Array<{ placed: T; placement: Placement; insertBeforeHost: Placement }>,
): void {
  const insertionsByHost = new Map<Placement, Array<{ placed: T; placement: Placement; insertBeforeHost: Placement }>>();
  for (const result of results) {
    const list = insertionsByHost.get(result.insertBeforeHost);
    if (list) list.push(result);
    else insertionsByHost.set(result.insertBeforeHost, [result]);
  }

  const newPlaced: T[] = [];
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
