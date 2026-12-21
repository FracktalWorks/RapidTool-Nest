/**
 * Module-level cache for raw uploaded DXF contents, keyed by fileName.
 * Preserves raw file text so that users can adjust layer classification
 * overrides without re-uploading DXF files.
 */
import { create } from 'zustand';
import type { DxfLayerInfo, DxfLengthUnit, DxfUnits, LayerRoleOverride } from '@rapidtool/nest-core';

export const dxfFileCache = new Map<string, string>();

/**
 * Per-file layer summary (`inspectDXFLayers`'s result), keyed the same as
 * `dxfFileCache` above and always kept in sync with it (same set/delete/clear
 * call sites). `inspectDXFLayers` does a full DXF parse (`Helper.toPolylines`)
 * — exactly as expensive as `parseDXF` itself — and its output depends only
 * on a file's raw content, never on layer-role `overrides` (confirmed by its
 * own signature: no overrides param). Without this cache, every import batch
 * re-ran that full parse against *every already-imported file*, not just the
 * new ones, to rebuild the merged "detected layers" list — real O(already-
 * imported-files) cost paid on every subsequent import, which is why
 * importing felt fine at first and got laggier the more files had already
 * been loaded. Caching the per-file result once (computed only when that
 * file is first read) turns each import batch back into O(new files in this
 * batch).
 */
export const dxfLayerInfoCache = new Map<string, DxfLayerInfo[]>();

/**
 * Per-file reading choices, kept with the layer overrides because they share
 * a lifecycle: every place that clears the uploaded files (Clear all,
 * Quick-Load, Reset, New project, opening a project) calls `resetOverrides`.
 */
interface LayerOverridesState {
  overrides: Record<string, LayerRoleOverride>;
  detectedLayers: DxfLayerInfo[];
  /** How each uploaded file was scaled to mm, from its last parse — keyed by file name. */
  fileUnits: Record<string, DxfUnits>;
  /** Units the user chose for a file that doesn't state its own — keyed by file name, passed to `parseDXF`. */
  unitChoices: Record<string, DxfLengthUnit>;
  setOverride: (layerName: string, role: LayerRoleOverride) => void;
  setDetectedLayers: (layers: DxfLayerInfo[]) => void;
  setFileUnits: (units: Record<string, DxfUnits>) => void;
  chooseUnits: (fileName: string, unit: DxfLengthUnit) => void;
  /** Forgets everything known about these files' units — for a removed file, or a re-uploaded one, which starts from what it states. */
  clearUnitChoices: (fileNames: Iterable<string>) => void;
  /**
   * Puts back the choices an undo/redo snapshot was taken with, so a later
   * re-read doesn't silently re-apply a choice the user undid, and the list
   * shows the units the restored outlines are actually in.
   */
  restoreUnitChoices: (choices: Record<string, DxfLengthUnit>) => void;
  /** Puts back what `currentLayerChoices` returned — for a re-read that was cancelled or stopped, which leaves the parts as they were. */
  restoreLayerChoices: (choices: LayerChoices) => void;
  resetOverrides: () => void;
}

export type LayerChoices = Pick<LayerOverridesState, 'overrides' | 'detectedLayers' | 'fileUnits' | 'unitChoices'>;

export const useLayerOverridesStore = create<LayerOverridesState>((set) => ({
  overrides: {},
  detectedLayers: [],
  fileUnits: {},
  unitChoices: {},
  setOverride: (layerName, role) =>
    set((state) => ({
      overrides: {
        ...state.overrides,
        [layerName.toLowerCase()]: role,
        [layerName]: role,
      },
    })),
  setDetectedLayers: (layers) =>
    set(() => ({
      detectedLayers: layers,
    })),
  setFileUnits: (units) => set((state) => ({ fileUnits: { ...state.fileUnits, ...units } })),
  chooseUnits: (fileName, unit) => set((state) => ({ unitChoices: { ...state.unitChoices, [fileName]: unit } })),
  clearUnitChoices: (fileNames) =>
    set((state) => {
      const unitChoices = { ...state.unitChoices };
      const fileUnits = { ...state.fileUnits };
      for (const name of fileNames) {
        delete unitChoices[name];
        delete fileUnits[name];
      }
      return { unitChoices, fileUnits };
    }),
  restoreUnitChoices: (choices) =>
    set((state) => {
      const fileUnits = { ...state.fileUnits };
      for (const [name, units] of Object.entries(fileUnits)) {
        if (units.stated) continue;
        const chosen = choices[name];
        fileUnits[name] = { stated: false, unit: chosen ?? 'mm', chosen: chosen !== undefined };
      }
      return { unitChoices: { ...choices }, fileUnits };
    }),
  restoreLayerChoices: ({ overrides, detectedLayers, fileUnits, unitChoices }) => set({ overrides, detectedLayers, fileUnits, unitChoices }),
  resetOverrides: () =>
    set(() => ({
      overrides: {},
      detectedLayers: [],
      fileUnits: {},
      unitChoices: {},
    })),
}));

export function currentLayerChoices(): LayerChoices {
  const { overrides, detectedLayers, fileUnits, unitChoices } = useLayerOverridesStore.getState();
  return { overrides, detectedLayers, fileUnits, unitChoices };
}

/**
 * Import-step error/warning messages — moved out of `ImportStepContent`'s
 * local `useState` into a store for the same reason `dxfFileCache`/
 * `dxfLayerInfoCache`/`useLayerOverridesStore` live here rather than as
 * component state: `AppHeader.tsx`'s Reset/New-file actions need to be able
 * to clear this on their own, from a completely different component tree,
 * and local state is invisible to them. Before this, a confirmed Reset
 * correctly cleared every imported part but left the *previous* import's
 * warning banner on screen — "0 imported parts" next to a stale "85 nested
 * loops" warning from the file that was just cleared.
 */
interface ImportMessagesState {
  errors: string[];
  warnings: string[];
  setErrors: (errors: string[]) => void;
  setWarnings: (warnings: string[]) => void;
  clearMessages: () => void;
}

export const useImportMessagesStore = create<ImportMessagesState>((set) => ({
  errors: [],
  warnings: [],
  setErrors: (errors) => set({ errors }),
  setWarnings: (warnings) => set({ warnings }),
  clearMessages: () => set({ errors: [], warnings: [] }),
}));

/**
 * The file the Import step is reading now, in a store rather than component
 * state because reading runs in a worker and outlives the Import step being
 * on screen: coming back to it must still show "Reading…" and its Cancel,
 * and keep a second import from starting alongside.
 */
interface DxfReadingState {
  reading: { fileName: string; index: number; count: number } | null;
  setReading: (reading: DxfReadingState['reading']) => void;
}

export const useDxfReadingStore = create<DxfReadingState>((set) => ({
  reading: null,
  setReading: (reading) => set({ reading }),
}));

// Module-level like nestStore's `activeNestCancel`: a live handle, not state.
// Reset, New project and opening a project stop a read too, or its parts
// would land in the session that replaced it.
let activeDxfReadCancel: (() => void) | null = null;

export function registerActiveDxfReadCancel(cancel: (() => void) | null) {
  activeDxfReadCancel = cancel;
}

export function cancelActiveDxfRead() {
  activeDxfReadCancel?.();
}
