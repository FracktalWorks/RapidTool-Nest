/**
 * Main-workspace preview for the Import step. The workflow panel owns file
 * selection and removal; this surface makes every extracted part immediately
 * inspectable at a useful size without implying a sheet or nest result.
 */
import { useState } from 'react';
import { Card } from '@rapidtool/cad-ui';
import { useNestStore } from '@/stores/nestStore';
import { geometryCache } from '@/stores/geometryCache';
import { holesCache } from '@/stores/holesCache';
import { bendLinesCache } from '@/stores/bendLinesCache';
import { PartThumbnail } from '@/components/PartThumbnail';
import { PartDetailModal } from './PartDetailModal';

export function ImportThumbnailGrid() {
  const parts = useNestStore((s) => s.parts);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedPart = parts.find((p) => p.id === selectedId) ?? null;

  return (
    <div className="h-full w-full overflow-auto bg-secondary/30">
      <div className="sticky top-0 z-10 border-b border-border bg-card/90 px-4 py-2 text-xs text-muted-foreground backdrop-blur-sm">
        {parts.length} imported part{parts.length === 1 ? '' : 's'}
      </div>

      {parts.length === 0 ? (
        <div className="flex min-h-full items-center justify-center p-6 text-center text-sm text-muted-foreground">
          Upload DXF files to preview extracted parts.
        </div>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3 p-4 sm:p-6">
          {parts.map((part, index) => {
            const outline = geometryCache.get(part.id) ?? [];

            return (
              <Card
                key={part.id}
                role="button"
                tabIndex={0}
                onClick={() => setSelectedId(part.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') setSelectedId(part.id);
                }}
                className="flex min-h-[224px] cursor-pointer flex-col overflow-hidden rounded-md transition-shadow hover:shadow-lg hover:ring-1 hover:ring-primary/50"
              >
                <div className="flex h-40 shrink-0 items-center justify-center bg-background p-5">
                  <PartThumbnail
                    outline={outline}
                    holes={holesCache.get(part.id)}
                    bendLines={bendLinesCache.get(part.id)}
                    size={144}
                    className="h-36 w-36 max-h-full max-w-full"
                  />
                </div>
                <div className="border-t border-border p-3">
                  <p className="truncate text-sm font-medium" title={part.sourceFileName}>
                    {part.sourceFileName}
                  </p>
                  <div className="mt-1 flex items-center justify-between gap-2 text-xs text-muted-foreground tabular-nums">
                    <span>Part {index + 1}</span>
                    <span>
                      {part.bbox.width.toFixed(1)} x {part.bbox.height.toFixed(1)} mm
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground tabular-nums">Qty {part.quantity}</p>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <PartDetailModal part={selectedPart} onClose={() => setSelectedId(null)} />
    </div>
  );
}
