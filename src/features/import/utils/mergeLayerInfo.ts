import type { DxfLayerInfo, LayerRoleOverride } from '@rapidtool/nest-core';

/** Merges each file's already-computed layer summary — cheap, no DXF re-parse (see `dxfLayerInfoCache`'s own comment for why that matters). */
export function mergeLayerInfo(perFileLayers: Map<string, DxfLayerInfo[]>): DxfLayerInfo[] {
  const mergedMap = new Map<string, { count: number; detectedRole: LayerRoleOverride }>();
  for (const layers of perFileLayers.values()) {
    for (const l of layers) {
      const existing = mergedMap.get(l.name);
      if (existing) {
        existing.count += l.entityCount;
        if (existing.detectedRole === 'auto' && l.detectedRole !== 'auto') {
          existing.detectedRole = l.detectedRole;
        }
      } else {
        mergedMap.set(l.name, { count: l.entityCount, detectedRole: l.detectedRole });
      }
    }
  }
  return Array.from(mergedMap.entries())
    .map(([name, data]) => ({
      name,
      entityCount: data.count,
      detectedRole: data.detectedRole,
    }))
    .sort((a, b) => b.entityCount - a.entityCount);
}
