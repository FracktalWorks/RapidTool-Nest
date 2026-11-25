import { useNestStore } from '@/stores/nestStore';
import { dxfFileCache, useLayerOverridesStore } from '@/stores/dxfFileCache';
import { groupPartsByFile, type ImportedFile } from '../utils/groupPartsByFile';

/** Every uploaded DXF, one entry per file, including files that yielded no parts. */
export function useImportedFiles(): { files: ImportedFile[]; partCount: number } {
  const parts = useNestStore((s) => s.parts);
  // `dxfFileCache` is a plain Map, not reactive. Every write to it is followed
  // by `setDetectedLayers`/`resetOverrides`, so subscribing here re-renders
  // whenever the uploaded-file list changes even when no part did.
  useLayerOverridesStore((s) => s.detectedLayers);
  return { files: groupPartsByFile(parts, dxfFileCache.keys()), partCount: parts.length };
}
