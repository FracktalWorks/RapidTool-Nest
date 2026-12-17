/**
 * @rapidtool/storage — File Format Types
 *
 * Defines the schema for `.rtnest` project files saved to the user's local
 * filesystem via the File System Access API.
 *
 * Unlike RapidTool-Fixture's `.rapidtool` format (which stores only S3
 * references for imported 3D models — geometry is far too large to inline,
 * and is re-fetched from S3 on open), a DXF part's outline is a small array
 * of 2D points. There's no backend model store for Nest, so the outline is
 * embedded directly — no S3 refs, no re-fetch step, no expiry handling.
 * A `.rtnest` extension (distinct from Fixture's `.rapidtool`) avoids a
 * Nest project file being mistaken for — or opened as — a Fixture one.
 */

export const RAPIDTOOL_NEST_FILE_VERSION = 1;
export const RAPIDTOOL_NEST_FILE_EXTENSION = '.rtnest';
export const RAPIDTOOL_NEST_MIME_TYPE = 'application/json';

/** Local copy of nest-core's `Point` shape — not worth a package dependency for one field. */
export interface SerializedPoint {
  x: number;
  y: number;
}

export interface SerializedPart {
  id: string;
  sourceFileName: string;
  outline: SerializedPoint[];
  /** Internal cutouts — see nest-core's `Part.holes`. Omitted for holeless parts, not an empty array. */
  holes?: SerializedPoint[][];
  /** Fold lines — see nest-core's `Part.bendLines`. Omitted for parts with no bends, not an empty array. */
  bendLines?: { start: SerializedPoint; end: SerializedPoint; direction?: 'up' | 'down' }[];
  bbox: { width: number; height: number };
  quantity: number;
  rotationAllowed: number[] | 'free';
  /** Shared by every part of one re-imported nest-sheet export, which nests as one rigid block. Omitted for ordinary parts. */
  groupId?: string;
}

export interface SerializedSheet {
  width: number;
  height: number;
  spacing: number;
  borderGap: number;
  sheetCount: number;
  /** Extra spacing between two parts that both have bend lines. Files from before bend clearance have none. */
  bendClearance?: number;
  /** `'strip'` nests onto a coil (`stripWidth` across, `stripLength` available, `null` open). Files from before strip mode have none of the three: a sheet. */
  stockMode?: 'sheet' | 'strip';
  stripWidth?: number;
  stripLength?: number | null;
  /** Written only by older versions that cropped the sheet after nesting: the physical stock size, with `width`/`height` holding the crop. Loading restores the stock (sheetStore's `stockSheetSize`). */
  preTightenSize?: { width: number; height: number } | null;
}

/**
 * Top-level structure written to disk. All fields are plain JSON.
 * Deliberately excludes the last `NestResult` — it's cheap to recompute
 * (`nestBLF` is fast, see packages/nest-core/CLAUDE.md) and would go stale
 * the instant `parts`/`sheet` changed anyway, same as `nestStore.result`
 * being nulled out on every part/sheet mutation today.
 */
export interface RapidToolNestFile {
  /** Schema version — bump when making breaking changes to the format. */
  version: typeof RAPIDTOOL_NEST_FILE_VERSION;
  /** ISO-8601 timestamp of the last save. */
  savedAt: string;
  /** Human-readable project name (shown in the title bar). */
  projectName: string;
  parts: SerializedPart[];
  sheet: SerializedSheet;
}

// ─── Session status ───────────────────────────────────────────────────────────

export type FileSessionStatus =
  | 'idle' // No file associated yet
  | 'unsaved' // In-memory changes not yet written to disk
  | 'saving' // Write in progress
  | 'saved' // File is up to date
  | 'error'; // Last write failed

export interface FileSessionState {
  status: FileSessionStatus;
  fileName: string | null;
  lastSavedAt: string | null;
  error: string | null;
}
