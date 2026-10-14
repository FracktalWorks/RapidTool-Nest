/**
 * Module-level cache for raw uploaded DXF contents, keyed by fileName.
 * Preserves raw file text so that users can adjust layer classification
 * overrides without re-uploading DXF files.
 */
import { create } from 'zustand';
import type { DxfLayerInfo, LayerRoleOverride } from '@rapidtool/nest-core';

export const dxfFileCache = new Map<string, string>();

interface LayerOverridesState {
  overrides: Record<string, LayerRoleOverride>;
  detectedLayers: DxfLayerInfo[];
  setOverride: (layerName: string, role: LayerRoleOverride) => void;
  setDetectedLayers: (layers: DxfLayerInfo[]) => void;
  resetOverrides: () => void;
}

export const useLayerOverridesStore = create<LayerOverridesState>((set) => ({
  overrides: {},
  detectedLayers: [],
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
  resetOverrides: () =>
    set(() => ({
      overrides: {},
      detectedLayers: [],
    })),
}));
