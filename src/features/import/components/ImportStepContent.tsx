/**
 * Step 1 — Import Parts. DXF upload -> @rapidtool/nest-core's parseDXF ->
 * geometryCache + nestStore (Invariant 2, root CLAUDE.md).
 */
import { useCallback, useRef, useState } from 'react';
import { Upload, X } from 'lucide-react';
import { Button, Card } from '@rapidtool/cad-ui';
import { parseDXF } from '@rapidtool/nest-core';
import { useNestStore } from '@/stores/nestStore';
import { geometryCache } from '@/stores/geometryCache';
import { holesCache } from '@/stores/holesCache';
import { bendLinesCache } from '@/stores/bendLinesCache';
import { PartThumbnail } from '@/components/PartThumbnail';

/** docs/PRD.md §10 — starting bar borrowed from nest2d, revisit once real usage data exists. */
const MAX_FILES = 20;
const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024;

export function ImportStepContent() {
  const parts = useNestStore((s) => s.parts);
  const addPart = useNestStore((s) => s.addPart);
  const removePart = useNestStore((s) => s.removePart);
  const [errors, setErrors] = useState<string[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [isImporting, setIsImporting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const handleFiles = useCallback(
    async (fileList: FileList | null) => {
      if (!fileList || fileList.length === 0) return;
      const files = Array.from(fileList);

      if (files.length > MAX_FILES) {
        setErrors([`Too many files selected (${files.length}) — max ${MAX_FILES} at once.`]);
        setWarnings([]);
        return;
      }

      setIsImporting(true);
      const newErrors: string[] = [];
      const newWarnings: string[] = [];

      for (const file of files) {
        if (file.size > MAX_FILE_SIZE_BYTES) {
          newErrors.push(`${file.name}: exceeds 5MB limit`);
          continue;
        }
        try {
          const contents = await file.text();
          const { parts: extractedParts, warnings: fileWarnings } = parseDXF(contents, file.name);
          for (const part of extractedParts) {
            addPart(
              {
                id: part.id,
                sourceFileName: part.sourceFileName,
                bbox: part.bbox,
                quantity: part.quantity,
                rotationAllowed: part.rotationAllowed,
              },
              part.outline,
              part.holes,
              part.bendLines,
            );
          }
          if (extractedParts.length === 0 && fileWarnings.length > 0) {
            // Nothing usable came out of this file — every warning here
            // explains why, so surface them as the file's error instead of
            // a generic "failed" message with no detail.
            newErrors.push(...fileWarnings.map((w) => `${file.name}: ${w}`));
          } else {
            newWarnings.push(...fileWarnings.map((w) => `${file.name}: ${w}`));
          }
        } catch (err) {
          newErrors.push(err instanceof Error ? err.message : String(err));
        }
      }

      setErrors(newErrors);
      setWarnings(newWarnings);
      setIsImporting(false);
      if (inputRef.current) inputRef.current.value = '';
    },
    [addPart],
  );

  return (
    <div className="p-4 space-y-3">
      <label className="flex flex-col items-center gap-2 border-2 border-dashed border-border rounded-lg p-8 text-center text-sm text-muted-foreground cursor-pointer hover:border-primary/40 hover:bg-primary/5 transition-colors">
        <Upload className="w-6 h-6 text-muted-foreground" />
        {isImporting ? 'Importing…' : 'Click to upload DXF file(s)'}
        <input
          ref={inputRef}
          type="file"
          accept=".dxf"
          multiple
          className="hidden"
          disabled={isImporting}
          onChange={(e) => handleFiles(e.target.files)}
        />
      </label>

      {errors.length > 0 && (
        <ul className="space-y-1">
          {errors.map((message) => (
            <li key={message} className="text-xs text-destructive">
              {message}
            </li>
          ))}
        </ul>
      )}

      {warnings.length > 0 && (
        <ul className="space-y-1 rounded-md border border-amber-500/30 bg-amber-500/5 p-2">
          {warnings.map((message) => (
            <li key={message} className="text-xs text-amber-700 dark:text-amber-400">
              {message}
            </li>
          ))}
        </ul>
      )}

      <p className="text-xs text-muted-foreground">{parts.length} part(s) imported.</p>

      {parts.length > 0 && (
        <div className="space-y-1.5">
          {parts.map((part) => (
            <Card key={part.id} className="flex items-center gap-2 text-xs px-2 py-1.5">
              <PartThumbnail
                outline={geometryCache.get(part.id) ?? []}
                holes={holesCache.get(part.id)}
                bendLines={bendLinesCache.get(part.id)}
                size={28}
                className="shrink-0"
              />
              <span className="truncate flex-1" title={part.sourceFileName}>
                {part.sourceFileName}
              </span>
              <span className="text-muted-foreground shrink-0 tabular-nums">
                {part.bbox.width.toFixed(1)} × {part.bbox.height.toFixed(1)} mm
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`Remove ${part.sourceFileName}`}
                className="shrink-0 h-6 w-6 text-muted-foreground hover:text-destructive"
                onClick={() => removePart(part.id)}
              >
                <X className="w-3.5 h-3.5" />
              </Button>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
