/**
 * One uploaded DXF in the Import step's sidebar list — the file, not the
 * parts read from it. `React.memo`'d so existing rows skip re-rendering when
 * a new import adds more files alongside them.
 */
import { memo, useMemo } from 'react';
import { X } from 'lucide-react';
import { Button, Card } from '@rapidtool/cad-ui';
import type { PartMeta } from '@/stores/nestStore';
import { FileDrawing } from '@/components/FileDrawing';
import { fileExtent, fileShapes } from '../utils/groupPartsByFile';

export interface ImportedFileRowProps {
  fileName: string;
  parts: PartMeta[];
  /** Must be referentially stable, or the memo below never skips anything. */
  onRemove: (fileName: string) => void;
}

export const ImportedFileRow = memo(
  function ImportedFileRow({ fileName, parts, onRemove }: ImportedFileRowProps) {
    const shapes = useMemo(() => fileShapes(parts), [parts]);
    const { width, height } = fileExtent(shapes);

    return (
      <Card className="flex items-center gap-2 px-2 py-1.5 text-xs">
        <FileDrawing shapes={shapes} className="h-7 w-7 shrink-0" />
        <span className="flex-1 truncate font-mono text-[11px]" title={fileName}>
          {fileName}
        </span>
        {parts.length === 0 ? (
          <span className="shrink-0 text-[10px] text-destructive">No parts read</span>
        ) : (
          <span className="shrink-0 text-[10px] text-muted-foreground tabular-nums">
            {parts.length > 1 ? `${parts.length} parts` : `${width.toFixed(1)} × ${height.toFixed(1)} mm · Qty ${parts[0].quantity}`}
          </span>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={`Remove ${fileName}`}
          className="h-6 w-6 shrink-0 text-muted-foreground hover:text-destructive"
          onClick={() => onRemove(fileName)}
        >
          <X className="h-3.5 w-3.5" />
        </Button>
      </Card>
    );
  },
  (a, b) =>
    a.fileName === b.fileName &&
    a.onRemove === b.onRemove &&
    a.parts.length === b.parts.length &&
    a.parts.every((p, i) => p === b.parts[i]),
);
