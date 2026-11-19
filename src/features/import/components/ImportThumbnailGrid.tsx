/**
 * Main-workspace preview for the Import step. The workflow panel owns file
 * selection and removal; this surface makes every extracted part immediately
 * inspectable at a useful size without implying a sheet or nest result.
 */
import { useState } from 'react';
import { useNestStore } from '@/stores/nestStore';
import { geometryCache } from '@/stores/geometryCache';
import { holesCache } from '@/stores/holesCache';
import { bendLinesCache } from '@/stores/bendLinesCache';
import { ImportThumbnailCard } from './ImportThumbnailCard';
import { PartDetailModal } from './PartDetailModal';

export function ImportThumbnailGrid() {
  const parts = useNestStore((s) => s.parts);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedPart = parts.find((p) => p.id === selectedId) ?? null;

  return (
    <div className="h-full w-full overflow-auto bg-secondary/30">
      <div className="sticky top-0 z-10 border-b border-border bg-card/90 px-4 py-2 text-xs text-muted-foreground backdrop-blur-sm">
        {parts.length} part{parts.length === 1 ? '' : 's'} imported
      </div>

      {parts.length === 0 ? (
        <div className="flex min-h-full items-center justify-center p-6 text-center text-sm text-muted-foreground">
          Upload DXF files to preview extracted parts.
        </div>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3 p-4 sm:p-6">
          {parts.map((part, index) => (
            <ImportThumbnailCard
              key={part.id}
              part={part}
              index={index}
              outline={geometryCache.get(part.id)}
              holes={holesCache.get(part.id)}
              bendLines={bendLinesCache.get(part.id)}
              onSelect={setSelectedId}
            />
          ))}
        </div>
      )}

      <PartDetailModal part={selectedPart} onClose={() => setSelectedId(null)} />
    </div>
  );
}
