/**
 * PartDetailModal — click-to-view detail overlay for a part card in the
 * Import step's thumbnail grid. Same hand-rolled modal shape as
 * CutTicketModal (no shared Dialog primitive exists in cad-ui yet).
 */
import { X } from 'lucide-react';
import { Button } from '@rapidtool/cad-ui';
import { geometryCache } from '@/stores/geometryCache';
import { holesCache } from '@/stores/holesCache';
import { bendLinesCache } from '@/stores/bendLinesCache';
import { PartThumbnail } from '@/components/PartThumbnail';
import type { PartMeta } from '@/stores/nestStore';

interface PartDetailModalProps {
  part: PartMeta | null;
  onClose: () => void;
}

function formatRotation(rotationAllowed: number[] | 'free'): string {
  if (rotationAllowed === 'free') return 'Free';
  if (rotationAllowed.length <= 1) return 'None (0°)';
  return rotationAllowed.map((d) => `${d}°`).join(' / ');
}

export function PartDetailModal({ part, onClose }: PartDetailModalProps) {
  if (!part) return null;

  const outline = geometryCache.get(part.id) ?? [];
  const holes = holesCache.get(part.id);
  const bendLines = bendLinesCache.get(part.id);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-lg border border-border bg-card shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <p className="truncate text-sm font-semibold" title={part.sourceFileName}>
            {part.sourceFileName}
          </p>
          <Button variant="ghost" size="icon" onClick={onClose} className="h-8 w-8 shrink-0 text-muted-foreground hover:text-foreground">
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="flex h-72 shrink-0 items-center justify-center bg-background p-6">
          <PartThumbnail outline={outline} holes={holes} bendLines={bendLines} size={256} className="h-full w-full" />
        </div>

        <div className="grid grid-cols-2 gap-x-4 gap-y-3 border-t border-border p-4 text-sm">
          <div>
            <p className="text-xs text-muted-foreground">Dimensions</p>
            <p className="tabular-nums font-medium">
              {part.bbox.width.toFixed(1)} x {part.bbox.height.toFixed(1)} mm
            </p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Quantity</p>
            <p className="tabular-nums font-medium">{part.quantity}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Rotation allowed</p>
            <p className="font-medium">{formatRotation(part.rotationAllowed)}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Holes</p>
            <p className="tabular-nums font-medium">{holes?.length ?? 0}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Bend lines</p>
            <p className="tabular-nums font-medium">{bendLines?.length ?? 0}</p>
          </div>
        </div>
      </div>
    </div>
  );
}
