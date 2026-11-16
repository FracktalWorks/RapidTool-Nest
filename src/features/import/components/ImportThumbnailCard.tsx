/**
 * One cell in `ImportThumbnailGrid` — split out and `React.memo`'d for the
 * same reason `ImportedPartRow` was (see that component's own doc comment):
 * without it, every existing card's render function runs again, and its DOM
 * reconciles again, on every single import, scaling with the list's EXISTING
 * size rather than the new batch's size. A real but secondary improvement —
 * see `ImportedPartRow`'s own comment for where the dominant cost actually
 * was.
 */
import { memo } from 'react';
import { Card } from '@rapidtool/cad-ui';
import type { Polygon } from '@rapidtool/nest-core';
import type { PartMeta } from '@/stores/nestStore';
import { PartThumbnail } from '@/components/PartThumbnail';

/** Stable empty-array fallback — a fresh `[]` literal on every render would defeat `PartThumbnail`'s own `React.memo`. */
const EMPTY_OUTLINE: Polygon = [];

export interface ImportThumbnailCardProps {
  part: PartMeta;
  index: number;
  outline: Polygon | undefined;
  holes: Polygon[] | undefined;
  bendLines: { start: { x: number; y: number }; end: { x: number; y: number } }[] | undefined;
  /** Must be referentially stable — pass a raw `useState` setter (stable by React's own contract) rather than a closure rebuilt every render. */
  onSelect: (id: string) => void;
}

export const ImportThumbnailCard = memo(function ImportThumbnailCard({ part, index, outline, holes, bendLines, onSelect }: ImportThumbnailCardProps) {
  return (
    <Card
      role="button"
      tabIndex={0}
      onClick={() => onSelect(part.id)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') onSelect(part.id);
      }}
      className="flex min-h-[224px] cursor-pointer flex-col overflow-hidden rounded-md transition-shadow hover:shadow-lg hover:ring-1 hover:ring-primary/50"
    >
      <div className="flex h-40 shrink-0 items-center justify-center bg-background p-5">
        <PartThumbnail
          outline={outline ?? EMPTY_OUTLINE}
          holes={holes}
          bendLines={bendLines}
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
});
