/**
 * sheetStore — material sheet configuration. Mirrors SoftJaws' viseStore
 * role: global config every downstream step depends on.
 */
import { create } from 'zustand';
import { devtools, subscribeWithSelector } from 'zustand/middleware';
import { immer } from 'zustand/middleware/immer';

/** What the stock is: fixed sheets, or a strip (coil) of fixed width cut off at whatever length the job needs. */
export type StockMode = 'sheet' | 'strip';

export interface SheetState {
  stockMode: StockMode;
  /** Strip mode: the coil's width across, in millimetres. Its length runs along x. */
  stripWidth: number;
  /** Strip mode: coil length available, in millimetres — `null` when the job may use as much as it needs. */
  stripLength: number | null;
  width: number;
  height: number;
  /** Gap between placed parts (kerf), in millimetres — "part gap" in the UI. */
  spacing: number;
  /** Margin reserved on all four sides of the sheet, in millimetres. See nest-core's `SheetConfig.borderGap`. */
  borderGap: number;
  sheetCount: number;
  /**
   * Clearance (in mm) between parts with fold lines. `0` (this store's own
   * default, and what the Sheet Setup toggle always sends when off) means
   * "match plain spacing" — see `nestBLF.ts`'s `effectiveSpacing` for the
   * full three-way behavior, including the different meaning of `undefined`.
   */
  bendClearance?: number;
}

interface SheetActions {
  updateSheet: (patch: Partial<SheetState>) => void;
  resetSheet: () => void;
}

/**
 * Saved sessions and DXF exports from before the post-nest auto-crop was
 * removed can carry the cropped size as width/height plus the real stock as
 * a separate pre-tighten size. The working sheet is always the stock now —
 * the leftover shows as a remnant instead of being cropped away.
 */
export function stockSheetSize(
  size: { width: number; height: number },
  preTightenSize: { width: number; height: number } | null | undefined,
): { width: number; height: number } {
  // Never smaller than the working size — placements were nested against it.
  return {
    width: Math.max(size.width, preTightenSize?.width ?? 0),
    height: Math.max(size.height, preTightenSize?.height ?? 0),
  };
}

// nest2d's own defaults are a reasonable starting bar (docs/PRD.md §4/§10).
export const DEFAULT_SHEET: SheetState = {
  stockMode: 'sheet',
  stripWidth: 1250, // mm — a common coil width (metric sheet is cut from it: 1250×2500)
  stripLength: null,
  width: 1219, // mm — a common 4x8ft sheet's shorter edge
  height: 2438,
  spacing: 3,
  borderGap: 5, // mm — matches the default shown in competitor tooling's own sheet-setting screens
  sheetCount: 1,
  bendClearance: 0,
};

export const useSheetStore = create<SheetState & SheetActions>()(
  devtools(
    subscribeWithSelector(
      immer((set) => ({
        ...DEFAULT_SHEET,

        updateSheet: (patch) =>
          set((state) => {
            Object.assign(state, patch);
          }),

        resetSheet: () =>
          set((state) => {
            Object.assign(state, DEFAULT_SHEET);
          }),
      })),
    ),
    { name: 'sheetStore' },
  ),
);
