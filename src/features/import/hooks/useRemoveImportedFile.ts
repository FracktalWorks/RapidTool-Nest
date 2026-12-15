import { useCallback } from 'react';
import { useNestStore } from '@/stores/nestStore';
import { dxfFileCache, dxfLayerInfoCache, useLayerOverridesStore } from '@/stores/dxfFileCache';
import { mergeLayerInfo } from '../utils/mergeLayerInfo';

/** Removes an uploaded DXF as a whole: every part read from it (geometry caches via `removePart`, Invariant 2) and its cached source. */
export function useRemoveImportedFile() {
  return useCallback((fileName: string) => {
    const { parts, removePart } = useNestStore.getState();
    for (const p of parts) if (p.sourceFileName === fileName) removePart(p.id);
    dxfFileCache.delete(fileName);
    dxfLayerInfoCache.delete(fileName);
    useLayerOverridesStore.getState().clearUnitChoices([fileName]);
    useLayerOverridesStore.getState().setDetectedLayers(mergeLayerInfo(dxfLayerInfoCache));
  }, []);
}
