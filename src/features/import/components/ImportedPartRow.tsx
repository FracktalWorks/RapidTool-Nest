/**
 * One row in the Import step's part list — split out of `ImportStepContent`
 * and `React.memo`'d so an unchanged part skips re-rendering entirely when a
 * NEW import adds more rows alongside it. `PartThumbnail` was already
 * memoized (see its own doc comment), but that only skipped its internal SVG
 * rebuild — the surrounding `<Card>`/`<Button>` (neither memoized in
 * `cad-ui`) still had their render functions called, and the DOM still
 * reconciled, for every existing row on every import, since `parts.map()`
 * in the parent creates fresh JSX for the whole list on every render
 * regardless. A real but secondary improvement — the dominant cost behind a
 * measured, reproducible per-import slowdown turned out to be
 * `Viewport2D`'s preview `nestBLF` run (see that component's own comment),
 * not list rendering; this is still worth keeping since it's a genuine,
 * zero-cost-to-maintain win in its own right.
 */
import { memo } from 'react';
import { X } from 'lucide-react';
import { Button, Card } from '@rapidtool/cad-ui';
import type { Polygon } from '@rapidtool/nest-core';
import type { PartMeta } from '@/stores/nestStore';
import { PartThumbnail } from '@/components/PartThumbnail';

const EMPTY_OUTLINE: Polygon = [];

export interface ImportedPartRowProps {
  part: PartMeta;
  outline: Polygon | undefined;
  holes: Polygon[] | undefined;
  bendLines: { start: { x: number; y: number }; end: { x: number; y: number } }[] | undefined;
  /**
   * Must be referentially stable across renders (e.g. built with
   * `useCallback` with no dependency on the reactive `parts` array itself) —
   * otherwise every parent re-render hands this row a "new" prop and the
   * memo below never actually skips anything, silently undoing the whole
   * point of this component.
   */
  onRemove: (id: string, fileName: string) => void;
}

export const ImportedPartRow = memo(function ImportedPartRow({ part, outline, holes, bendLines, onRemove }: ImportedPartRowProps) {
  return (
    <Card className="flex items-center gap-2 text-xs px-2 py-1.5">
      <PartThumbnail
        outline={outline ?? EMPTY_OUTLINE}
        holes={holes}
        bendLines={bendLines}
        size={28}
        className="shrink-0"
      />
      <span className="truncate flex-1 font-mono text-[11px]" title={part.sourceFileName}>
        {part.sourceFileName}
      </span>
      <span className="text-muted-foreground shrink-0 tabular-nums text-[10px]">
        {part.bbox.width.toFixed(1)} × {part.bbox.height.toFixed(1)} mm
      </span>
      <span className="text-muted-foreground shrink-0 tabular-nums text-[10px]" title="Quantity">
        ×{part.quantity}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={`Remove ${part.sourceFileName}`}
        className="shrink-0 h-6 w-6 text-muted-foreground hover:text-destructive"
        onClick={() => onRemove(part.id, part.sourceFileName)}
      >
        <X className="w-3.5 h-3.5" />
      </Button>
    </Card>
  );
});
