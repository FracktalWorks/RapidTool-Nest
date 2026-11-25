/**
 * One uploaded DXF in the Import step's main grid: the file's name, the file
 * drawn as-is, and how many parts it holds. Memoised on the file's part ids
 * so importing more files doesn't redraw the existing ones.
 */
import { memo, useMemo } from 'react';
import { Trash2 } from 'lucide-react';
import { Button, Card } from '@rapidtool/cad-ui';
import type { PartMeta } from '@/stores/nestStore';
import { FileDrawing } from '@/components/FileDrawing';
import { fileExtent, fileShapes } from '../utils/groupPartsByFile';

export interface ImportFileCardProps {
  fileName: string;
  parts: PartMeta[];
  /** Both must be referentially stable — see `ImportThumbnailGrid`. */
  onOpen: (fileName: string) => void;
  onRemove: (fileName: string) => void;
}

export const ImportFileCard = memo(
  function ImportFileCard({ fileName, parts, onOpen, onRemove }: ImportFileCardProps) {
    const shapes = useMemo(() => fileShapes(parts), [parts]);
    const { width, height } = fileExtent(shapes);

    return (
      <Card
        role="button"
        tabIndex={0}
        onClick={() => onOpen(fileName)}
        onKeyDown={(e) => {
          if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) onOpen(fileName);
        }}
        className="flex min-h-56 cursor-pointer flex-col overflow-hidden rounded-md transition-shadow hover:shadow-lg hover:ring-1 hover:ring-primary/50"
      >
        <p className="truncate px-3 pt-3 text-sm font-medium" title={fileName}>
          {fileName}
        </p>
        <div className="flex h-40 shrink-0 items-center justify-center p-3">
          <FileDrawing shapes={shapes} className="h-full w-full" />
        </div>
        <div className="mt-auto flex items-center justify-between gap-2 px-3 pb-3 text-xs">
          {parts.length === 0 ? (
            <span className="font-medium text-destructive">No parts read</span>
          ) : parts.length > 1 ? (
            <span className="rounded bg-primary px-2 py-0.5 font-medium text-primary-foreground tabular-nums">
              {parts.length} parts
            </span>
          ) : (
            <span className="text-muted-foreground tabular-nums">
              {width.toFixed(1)} × {height.toFixed(1)} mm · Qty {parts[0]?.quantity ?? 0}
            </span>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={`Remove ${fileName}`}
            title="Remove file"
            className="h-7 w-7 shrink-0 text-muted-foreground hover:text-destructive"
            onClick={(e) => {
              e.stopPropagation();
              onRemove(fileName);
            }}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      </Card>
    );
  },
  (a, b) =>
    a.fileName === b.fileName &&
    a.onOpen === b.onOpen &&
    a.onRemove === b.onRemove &&
    a.parts.length === b.parts.length &&
    a.parts.every((p, i) => p === b.parts[i]),
);
