/**
 * One uploaded DXF in the Import step's sidebar list — the file, not the
 * parts read from it. `React.memo`'d so existing rows skip re-rendering when
 * a new import adds more files alongside them.
 */
import { memo, useMemo } from 'react';
import { X } from 'lucide-react';
import { Button, Card } from '@rapidtool/cad-ui';
import type { DxfLengthUnit, DxfUnits } from '@rapidtool/nest-core';
import type { PartMeta } from '@/stores/nestStore';
import { FileDrawing } from '@/components/FileDrawing';
import { fileExtent, fileShapes } from '../utils/groupPartsByFile';

const UNIT_OPTIONS: { value: DxfLengthUnit; label: string }[] = [
  { value: 'mm', label: 'mm' },
  { value: 'cm', label: 'cm' },
  { value: 'in', label: 'inch' },
  { value: 'ft', label: 'ft' },
  { value: 'm', label: 'm' },
];

export interface ImportedFileRowProps {
  fileName: string;
  parts: PartMeta[];
  /** How the file was scaled to mm; a units choice is offered when the file doesn't state its own. */
  units?: DxfUnits;
  /** Both must be referentially stable, or the memo below never skips anything. */
  onRemove: (fileName: string) => void;
  onChooseUnits?: (fileName: string, unit: DxfLengthUnit) => void;
  disabled?: boolean;
}

export const ImportedFileRow = memo(
  function ImportedFileRow({ fileName, parts, units, onRemove, onChooseUnits, disabled }: ImportedFileRowProps) {
    const shapes = useMemo(() => fileShapes(parts), [parts]);
    const { width, height } = fileExtent(shapes);
    const offerUnits = units !== undefined && !units.stated && onChooseUnits !== undefined;

    return (
      <Card className={`flex items-center gap-2 px-2 py-1.5 text-xs${offerUnits ? ' flex-wrap' : ''}`}>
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
        {offerUnits && (
          <label className="flex w-full items-center gap-1.5 pl-9 text-[10px] text-muted-foreground" title="This file doesn't say which units it was drawn in">
            Drawn in
            <select
              aria-label={`Units of ${fileName}`}
              value={units.unit ?? 'mm'}
              disabled={disabled}
              onChange={(e) => onChooseUnits(fileName, e.target.value as DxfLengthUnit)}
              className="rounded border border-border bg-background px-1 py-0.5 text-[10px] text-foreground"
            >
              {UNIT_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
            <span>(file doesn't say)</span>
          </label>
        )}
      </Card>
    );
  },
  (a, b) =>
    a.fileName === b.fileName &&
    a.onRemove === b.onRemove &&
    a.onChooseUnits === b.onChooseUnits &&
    a.units === b.units &&
    a.disabled === b.disabled &&
    a.parts.length === b.parts.length &&
    a.parts.every((p, i) => p === b.parts[i]),
);
