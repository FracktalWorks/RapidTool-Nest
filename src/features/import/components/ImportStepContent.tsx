/**
 * Step 1 — Import Parts. DXF upload -> @rapidtool/nest-core's parseDXF ->
 * geometryCache + nestStore (Invariant 2, root CLAUDE.md).
 */
import { useCallback, useRef, useState } from 'react';
import { parseDXF } from '@rapidtool/nest-core';
import { useNestStore } from '@/stores/nestStore';

/** docs/PRD.md §10 — starting bar borrowed from nest2d, revisit once real usage data exists. */
const MAX_FILES = 20;
const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024;

export function ImportStepContent() {
  const parts = useNestStore((s) => s.parts);
  const addPart = useNestStore((s) => s.addPart);
  const removePart = useNestStore((s) => s.removePart);
  const [errors, setErrors] = useState<string[]>([]);
  const [isImporting, setIsImporting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const handleFiles = useCallback(
    async (fileList: FileList | null) => {
      if (!fileList || fileList.length === 0) return;
      const files = Array.from(fileList);

      if (files.length > MAX_FILES) {
        setErrors([`Too many files selected (${files.length}) — max ${MAX_FILES} at once.`]);
        return;
      }

      setIsImporting(true);
      const newErrors: string[] = [];

      for (const file of files) {
        if (file.size > MAX_FILE_SIZE_BYTES) {
          newErrors.push(`${file.name}: exceeds 5MB limit`);
          continue;
        }
        try {
          const contents = await file.text();
          const extractedParts = parseDXF(contents, file.name);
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
            );
          }
        } catch (err) {
          newErrors.push(err instanceof Error ? err.message : String(err));
        }
      }

      setErrors(newErrors);
      setIsImporting(false);
      if (inputRef.current) inputRef.current.value = '';
    },
    [addPart],
  );

  return (
    <div className="p-4 space-y-3">
      <label className="block border-2 border-dashed border-border rounded-lg p-8 text-center text-sm text-muted-foreground cursor-pointer hover:border-foreground/40 transition-colors">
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

      <p className="text-xs text-muted-foreground">{parts.length} part(s) imported.</p>

      {parts.length > 0 && (
        <ul className="space-y-1">
          {parts.map((part) => (
            <li
              key={part.id}
              className="flex items-center gap-2 text-xs border border-border rounded px-2 py-1"
            >
              <span className="truncate flex-1">{part.sourceFileName}</span>
              <span className="text-muted-foreground shrink-0">
                {part.bbox.width.toFixed(1)} × {part.bbox.height.toFixed(1)} mm
              </span>
              <button
                type="button"
                aria-label={`Remove ${part.sourceFileName}`}
                className="shrink-0 text-muted-foreground hover:text-destructive"
                onClick={() => removePart(part.id)}
              >
                ✕
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
