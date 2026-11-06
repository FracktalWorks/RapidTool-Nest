/**
 * Module-level cache for raw uploaded DXF contents, keyed by fileName.
 * Preserves raw file text so that users can adjust layer classification
 * overrides without re-uploading DXF files.
 */
import { create } from 'zustand';
import type { DxfLayerInfo, LayerRoleOverride } from '@rapidtool/nest-core';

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

interface LayerOverridesState {
  overrides: Record<string, LayerRoleOverride>;
  detectedLayers: DxfLayerInfo[];
  /**
   * User opt-in for parseDXF's `collapseAmbiguousArtwork` flag — never
   * automatic (see that flag's own comment in parser.ts for why: a
   * legitimate perforated/mesh panel can share the same "many nested loops,
   * large combined area" signature as decorative artwork, so guessing this
   * for the user risks silently discarding real holes). Defaults off,
   * preserving today's safe bailout behavior until explicitly turned on.
   */
  collapseAmbiguousArtwork: boolean;
  setOverride: (layerName: string, role: LayerRoleOverride) => void;
  setDetectedLayers: (layers: DxfLayerInfo[]) => void;
  setCollapseAmbiguousArtwork: (value: boolean) => void;
  resetOverrides: () => void;
}

export const useLayerOverridesStore = create<LayerOverridesState>((set) => ({
  overrides: {},
  detectedLayers: [],
  collapseAmbiguousArtwork: false,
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
  setCollapseAmbiguousArtwork: (value) =>
    set(() => ({
      collapseAmbiguousArtwork: value,
    })),
  resetOverrides: () =>
    set(() => ({
      overrides: {},
      detectedLayers: [],
      collapseAmbiguousArtwork: false,
    })),
}));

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
