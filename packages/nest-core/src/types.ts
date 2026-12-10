/**
 * Shared types for the nesting domain. `NestResult` is Invariant 1 (root
 * CLAUDE.md) — the client-worker adapter and the RapidTool-Backend job
 * adapter must both resolve to exactly this shape.
 */

/** A single 2D point, in millimetres, sheet-space (origin bottom-left). */
export interface Point {
  x: number;
  y: number;
}

/** A closed-loop 2D outline — the shape of one part or one placed instance. */
export type Polygon = Point[];

/** Which way a sheet-metal bend folds, as the source drawing marks it (its layer name). */
export type BendDirection = 'up' | 'down';

/** A fold line on a part, in the part's own frame. `direction` is absent when the drawing doesn't say. */
export interface BendLine {
  start: Point;
  end: Point;
  direction?: BendDirection;
}

/** One part extracted from an imported DXF file. */
export interface Part {
  id: string;
  /** Source file name, for display and re-import diffing. */
  sourceFileName: string;
  outline: Polygon;
  /**
   * Internal cutouts (bolt holes, pockets, etc.) — closed loops nested
   * inside `outline`, in the same untransformed coordinate space. Required
   * for correct rendering and DXF export: a consumer that draws/writes
   * `outline` without also drawing/writing `holes` (each transformed
   * identically — same shared-pivot `rotateAbout(hole, rotationDeg,
   * centroid(outline))` then `translate(x, y)` the outline itself uses, not
   * each hole's own centroid, matching `Viewport2D/PlacedPart.tsx`'s
   * existing convention) produces a solid shape where the real part has a
   * cutout. Also consulted by `nestBLF`'s hole sub-nesting pass (see that
   * module) — a hole large enough can host another, smaller instance that
   * wouldn't otherwise fit on the sheet.
   */
  holes?: Polygon[];
  /**
   * Fold lines for a sheet-metal part that gets bent on a press brake after
   * cutting — each a straight segment in the same untransformed coordinate
   * space as `outline`/`holes` (docs/PRD.md §5/§6: bend-aware nesting is a
   * confirmed part of this project's primary persona, not every cut shop's
   * concern, so this is legitimately empty/absent for a part with no bends).
   * Like holes, purely geometric data — `nestBLF` is what actually reserves
   * clearance around a bend during placement, this field just carries where
   * the fold is so that clearance check, rendering, and DXF export all agree
   * on the same line.
   */
  bendLines?: BendLine[];
  /** Axis-aligned bounding box, derived from `outline`. */
  bbox: { width: number; height: number };
  quantity: number;
  /** Allowed rotation increments in degrees, e.g. [0, 90, 180, 270] or a free-rotation flag. */
  rotationAllowed: number[] | 'free';
}

export interface SheetConfig {
  width: number;
  height: number;
  /** Spacing / kerf between placed parts, in millimetres ("part gap" in the UI). */
  spacing: number;
  /**
   * Margin reserved on all four sides of the sheet, in millimetres — real
   * shop stock is rarely cut flush to its outer edge (clamping allowance,
   * warped/scrap edge material). `nestBLF` treats the inset rectangle
   * `(width - 2*borderGap) x (height - 2*borderGap)` as the actual usable
   * placement area; this is a real geometric constraint, not cosmetic —
   * distinct from `spacing`, which only governs part-to-part clearance.
   */
  borderGap: number;
  sheetCount: number;
  /**
   * Optional press-brake clearance (in mm) between parts with fold lines.
   * `0` uses plain `spacing`; `undefined` uses `DEFAULT_BEND_CLEARANCE_MM`
   * (nestBLF.ts) instead — NOT the same as `0`. Real callers always send an
   * explicit `0` or a positive value (see `sheetStore.ts`), so `undefined`
   * only matters for direct `nest-core` callers that omit the field.
   */
  bendClearance?: number;
}

/** One part instance placed on one sheet. */
export interface Placement {
  partId: string;
  x: number;
  y: number;
  rotationDeg: number;
  /**
   * Set when this instance was sub-nested inside another placed instance's
   * hole, to the host's `partId` — purely informational (nesting/collision
   * for this instance was already fully resolved, exact-polygon-checked,
   * before this field was set), but it makes a safety-critical property
   * explicit and checkable rather than implicit: a sub-nested instance's
   * cut must happen before its host's, or the host's hole being cut away
   * destroys this instance along with the scrap. `nestBLF` already
   * guarantees this via `NestSheet.placements` array order (every
   * sub-nested entry is spliced in immediately before its host's), which is
   * what `writer.ts`/`svgWriter.ts` actually rely on when emitting
   * entities — this field exists so that invariant isn't *only* implicit in
   * array position. If more than one part type could physically share a
   * host's hole, `partId` alone can't disambiguate *which* placed instance
   * is the host when a part has multiple instances on the same sheet —
   * only array-order precedence is load-bearing for cut safety; treat this
   * field as documentation/assertion support, not as the source of truth.
   */
  nestedInHoleOfPartId?: string;
}

export interface NestSheet {
  placements: Placement[];
}

export interface NestResult {
  sheets: NestSheet[];
  requested: number;
  placed: number;
  failureReason?: 'plate_too_small' | 'no_solution' | null;
  /** The axis the layout was packed along. Absent on a result rebuilt from a re-imported DXF; read it with `resultSqueezeAxis`. */
  squeezeAxis?: SqueezeAxis;
}

/**
 * Why a nesting run ended. `converged`: every stage stopped on its own rule —
 * it stopped improving, or compaction reached the length its longest part
 * allows. `time_limit`: the time budget (or, in benchmarks, the work limit)
 * cut a stage short while it might still have improved.
 */
export type NestStopReason = 'converged' | 'time_limit';

/**
 * The sheet axis a nest packs along — the one whose used length it shortens.
 * `width`: parts fill from the left edge and the offcut is a full-height strip
 * on the right (a vertical cut). `height`: parts fill from the bottom and the
 * offcut is a full-width strip at the top (a horizontal cut).
 */
export type SqueezeAxis = 'width' | 'height';
