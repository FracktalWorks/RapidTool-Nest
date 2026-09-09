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

/** One part extracted from an imported DXF file. */
export interface Part {
  id: string;
  /** Source file name, for display and re-import diffing. */
  sourceFileName: string;
  outline: Polygon;
  /**
   * Internal cutouts (bolt holes, pockets, etc.) — closed loops nested
   * inside `outline`, in the same untransformed coordinate space. Purely
   * informational for nesting/collision (only `outline` is considered for
   * placement — a hole doesn't let another part's material occupy that
   * space, and nesting *into* a hole is a further optimization this project
   * doesn't attempt), but required for correct rendering and DXF export: a
   * consumer that draws/writes `outline` without also drawing/writing
   * `holes` (each transformed identically — same `translate(rotate(hole,
   * rotationDeg), x, y)`) produces a solid shape where the real part has a
   * cutout.
   */
  holes?: Polygon[];
  /** Axis-aligned bounding box, derived from `outline`. */
  bbox: { width: number; height: number };
  quantity: number;
  /** Allowed rotation increments in degrees, e.g. [0, 90, 180, 270] or a free-rotation flag. */
  rotationAllowed: number[] | 'free';
}

export interface SheetConfig {
  width: number;
  height: number;
  /** Spacing / kerf between placed parts, in millimetres. */
  spacing: number;
  sheetCount: number;
}

/** One part instance placed on one sheet. */
export interface Placement {
  partId: string;
  x: number;
  y: number;
  rotationDeg: number;
}

export interface NestSheet {
  placements: Placement[];
}

export interface NestResult {
  sheets: NestSheet[];
  requested: number;
  placed: number;
  failureReason?: 'plate_too_small' | 'no_solution' | null;
}
