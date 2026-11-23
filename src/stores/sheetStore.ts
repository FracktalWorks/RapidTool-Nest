/**
 * sheetStore — material sheet configuration. Mirrors SoftJaws' viseStore
 * role: global config every downstream step depends on.
 */
import { create } from 'zustand';
import { devtools, subscribeWithSelector } from 'zustand/middleware';
import { immer } from 'zustand/middleware/immer';

export interface SheetState {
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
  /**
   * Physical stock size from before `applyTightenedSheetSize` auto-cropped
   * `width`/`height` to the nest's tight-fit boundary — lets Review-step
   * yield/remnant measure the real sheet instead of the crop, which has no
   * leftover area of its own to report. `null` when no crop is in effect.
   */
  preTightenSize?: { width: number; height: number } | null;
}

interface SheetActions {
  updateSheet: (patch: Partial<SheetState>) => void;
  /**
   * Auto-tighten's own setter — separate from `updateSheet` so a manual
   * resize (which clears `preTightenSize`, since it redefines "configured")
   * never gets confused with this crop. Won't overwrite an already-set
   * `preTightenSize`, so re-tightening after a non-size change can't record
   * an already-cropped size as if it were the original.
   */
  applyTightenedSheetSize: (size: { width: number; height: number }) => void;
  resetSheet: () => void;
}

// nest2d's own defaults are a reasonable starting bar (docs/PRD.md §4/§10).
const DEFAULT_SHEET: SheetState = {
  width: 1219, // mm — a common 4x8ft sheet's shorter edge
  height: 2438,
  spacing: 3,
  borderGap: 5, // mm — matches the default shown in competitor tooling's own sheet-setting screens
  sheetCount: 1,
  bendClearance: 0,
  preTightenSize: null,
};

export const useSheetStore = create<SheetState & SheetActions>()(
  devtools(
    subscribeWithSelector(
      immer((set) => ({
        ...DEFAULT_SHEET,

        updateSheet: (patch) =>
          set((state) => {
            Object.assign(state, patch);
            // A manual width/height edit redefines "configured", so it
            // invalidates any recorded pre-tighten original — unless the
            // caller explicitly supplied its own preTightenSize (snapshot
            // restore in useProjectSession.ts), in which case that value
            // wins instead of being immediately cleared again.
            if (
              (patch.width !== undefined || patch.height !== undefined) &&
              patch.preTightenSize === undefined
            ) {
              state.preTightenSize = null;
            }
          }),

        applyTightenedSheetSize: (size) =>
          set((state) => {
            if (!state.preTightenSize) {
              state.preTightenSize = { width: state.width, height: state.height };
            }
            state.width = size.width;
            state.height = size.height;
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
