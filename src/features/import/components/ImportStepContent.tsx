/**
 * Step 1 — Import Parts. DXF upload -> @rapidtool/nest-core's parseDXF ->
 * geometryCache + nestStore (Invariant 2, root CLAUDE.md).
 * Phase B.4: Supports DXF layer inspection, per-layer role overrides, and live re-parse.
 */
import { useCallback, useRef, useState } from 'react';
import { Upload, X, Trash2, Sparkles, Box } from 'lucide-react';
import { Button, Card } from '@rapidtool/cad-ui';
import { parseDXF, inspectDXFLayers } from '@rapidtool/nest-core';
import type { DxfLayerInfo, LayerRoleOverride } from '@rapidtool/nest-core';
import { useNestStore } from '@/stores/nestStore';
import { geometryCache } from '@/stores/geometryCache';
import { holesCache } from '@/stores/holesCache';
import { bendLinesCache } from '@/stores/bendLinesCache';
import { dxfFileCache, useLayerOverridesStore } from '@/stores/dxfFileCache';
import { PartThumbnail } from '@/components/PartThumbnail';
import { LayerMappingCard } from './LayerMappingCard';
import {
  SAMPLE_SHEET_METAL_FIXTURES,
  SAMPLE_MOSAIC_FIXTURE,
  type SampleFixture,
} from '../sampleFixtures';

/** docs/PRD.md §10 — starting bar borrowed from nest2d, revisit once real usage data exists. */
const MAX_FILES = 20;
const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024;

function extractUniqueLayers(filesMap: Map<string, string>): DxfLayerInfo[] {
  const mergedMap = new Map<string, { count: number; detectedRole: LayerRoleOverride }>();
  for (const contents of filesMap.values()) {
    const layers = inspectDXFLayers(contents);
    for (const l of layers) {
      const existing = mergedMap.get(l.name);
      if (existing) {
        existing.count += l.entityCount;
        if (existing.detectedRole === 'auto' && l.detectedRole !== 'auto') {
          existing.detectedRole = l.detectedRole;
        }
      } else {
        mergedMap.set(l.name, { count: l.entityCount, detectedRole: l.detectedRole });
      }
    }
  }
  return Array.from(mergedMap.entries())
    .map(([name, data]) => ({
      name,
      entityCount: data.count,
      detectedRole: data.detectedRole,
    }))
    .sort((a, b) => b.entityCount - a.entityCount);
}

export function ImportStepContent() {
  const parts = useNestStore((s) => s.parts);
  const addPart = useNestStore((s) => s.addPart);
  const removePart = useNestStore((s) => s.removePart);
  const resetStore = useNestStore((s) => s.reset);

  const overrides = useLayerOverridesStore((s) => s.overrides);
  const setDetectedLayers = useLayerOverridesStore((s) => s.setDetectedLayers);
  const resetOverrides = useLayerOverridesStore((s) => s.resetOverrides);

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
          dxfFileCache.set(file.name, contents);

          const { parts: extractedParts, warnings: fileWarnings } = parseDXF(contents, file.name, overrides);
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
            newErrors.push(...fileWarnings.map((w) => `${file.name}: ${w}`));
          } else {
            newWarnings.push(...fileWarnings.map((w) => `${file.name}: ${w}`));
          }
        } catch (err) {
          newErrors.push(err instanceof Error ? err.message : String(err));
        }
      }

      setDetectedLayers(extractUniqueLayers(dxfFileCache));
      setErrors(newErrors);
      setWarnings(newWarnings);
      setIsImporting(false);
      if (inputRef.current) inputRef.current.value = '';
    },
    [addPart, overrides, setDetectedLayers],
  );

  const reparseAllFiles = useCallback(() => {
    if (dxfFileCache.size === 0) return;
    setIsImporting(true);
    const newErrors: string[] = [];
    const newWarnings: string[] = [];

    // Snapshot existing quantities/rotations by sourceFileName
    const currentSettings = new Map<string, { quantity: number; rotationAllowed: number[] | 'free' }>();
    for (const p of parts) {
      currentSettings.set(p.sourceFileName, { quantity: p.quantity, rotationAllowed: p.rotationAllowed });
    }

    resetStore();

    for (const [fileName, contents] of dxfFileCache.entries()) {
      try {
        const { parts: extractedParts, warnings: fileWarnings } = parseDXF(contents, fileName, overrides);
        const savedConfig = currentSettings.get(fileName);

        for (const part of extractedParts) {
          addPart(
            {
              id: part.id,
              sourceFileName: part.sourceFileName,
              bbox: part.bbox,
              quantity: savedConfig?.quantity ?? part.quantity,
              rotationAllowed: savedConfig?.rotationAllowed ?? part.rotationAllowed,
            },
            part.outline,
            part.holes,
            part.bendLines,
          );
        }

        if (extractedParts.length === 0 && fileWarnings.length > 0) {
          newErrors.push(...fileWarnings.map((w) => `${fileName}: ${w}`));
        } else {
          newWarnings.push(...fileWarnings.map((w) => `${fileName}: ${w}`));
        }
      } catch (err) {
        newErrors.push(err instanceof Error ? err.message : String(err));
      }
    }

    setDetectedLayers(extractUniqueLayers(dxfFileCache));
    setErrors(newErrors);
    setWarnings(newWarnings);
    setIsImporting(false);
  }, [parts, resetStore, addPart, overrides, setDetectedLayers]);

  const handleRemovePart = (id: string, fileName: string) => {
    removePart(id);
    const remainingPartsForFile = parts.filter((p) => p.id !== id && p.sourceFileName === fileName);
    if (remainingPartsForFile.length === 0) {
      dxfFileCache.delete(fileName);
      setDetectedLayers(extractUniqueLayers(dxfFileCache));
    }
  };

  const handleClearAll = () => {
    resetStore();
    dxfFileCache.clear();
    resetOverrides();
    setErrors([]);
    setWarnings([]);
  };

  const handleLoadFixtures = (fixtures: SampleFixture[]) => {
    setIsImporting(true);
    const newErrors: string[] = [];
    const newWarnings: string[] = [];

    for (const file of fixtures) {
      try {
        dxfFileCache.set(file.name, file.content);
        const { parts: extractedParts, warnings: fileWarnings } = parseDXF(file.content, file.name, overrides);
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
          newErrors.push(...fileWarnings.map((w) => `${file.name}: ${w}`));
        } else {
          newWarnings.push(...fileWarnings.map((w) => `${file.name}: ${w}`));
        }
      } catch (err) {
        newErrors.push(err instanceof Error ? err.message : String(err));
      }
    }

    setDetectedLayers(extractUniqueLayers(dxfFileCache));
    setErrors(newErrors);
    setWarnings(newWarnings);
    setIsImporting(false);
  };

  return (
    <div className="p-4 space-y-3">
      <label className="flex flex-col items-center gap-2 border-2 border-dashed border-border rounded-lg p-6 text-center text-sm text-muted-foreground cursor-pointer hover:border-primary/40 hover:bg-primary/5 transition-colors">
        <Upload className="w-6 h-6 text-muted-foreground" />
        <span className="font-medium text-foreground text-xs">
          {isImporting ? 'Importing…' : 'Click or drop DXF file(s)'}
        </span>
        <span className="text-[11px] text-muted-foreground">Auto-extracts profiles, holes, and bend lines</span>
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

      {/* Sample Fixtures Quick-Load */}
      <div className="rounded-lg border border-border/70 bg-card/60 p-3 space-y-2">
        <span className="text-xs font-semibold text-foreground flex items-center gap-1.5">
          <Sparkles className="h-3.5 w-3.5 text-amber-500" />
          Quick-Load Sample DXF Fixtures
        </span>
        <div className="flex flex-col gap-1.5 pt-0.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isImporting}
            onClick={() => handleLoadFixtures(SAMPLE_SHEET_METAL_FIXTURES)}
            className="w-full text-xs justify-start h-8 px-2.5 gap-2 border-border hover:bg-secondary cursor-pointer"
            title="Load Top Plate (25 holes, 4 bends) + 4 Z-Frame brackets from /fixtures"
          >
            <Box className="h-3.5 w-3.5 text-primary shrink-0" />
            <div className="flex-1 text-left truncate">
              <span className="font-medium text-foreground">Industrial Sheet Metal</span>
              <span className="text-[10px] text-muted-foreground ml-1">(5 Parts: Plate + 4 Brackets)</span>
            </div>
          </Button>

          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isImporting}
            onClick={() => handleLoadFixtures([SAMPLE_MOSAIC_FIXTURE])}
            className="w-full text-xs justify-start h-8 px-2.5 gap-2 border-border hover:bg-secondary cursor-pointer"
            title="Load 85 complex irregular geometric shapes with curves from /fixtures"
          >
            <Sparkles className="h-3.5 w-3.5 text-amber-500 shrink-0" />
            <div className="flex-1 text-left truncate">
              <span className="font-medium text-foreground">Bauhaus Mosaic Pattern</span>
              <span className="text-[10px] text-muted-foreground ml-1">(85 Irregular Parts)</span>
            </div>
          </Button>
        </div>
      </div>

      {/* Layer Classification Card */}
      <LayerMappingCard onReparse={reparseAllFiles} isReparsing={isImporting} />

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

      <div className="flex items-center justify-between text-xs text-muted-foreground pt-1">
        <span>{parts.length} part(s) imported</span>
        {parts.length > 0 && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={handleClearAll}
            className="h-6 px-1.5 text-[11px] text-destructive hover:bg-destructive/10"
          >
            <Trash2 className="w-3 h-3 mr-1" />
            Clear all
          </Button>
        )}
      </div>

      {parts.length > 0 && (
        <div className="space-y-1.5 max-h-64 overflow-y-auto pr-0.5">
          {parts.map((part) => (
            <Card key={part.id} className="flex items-center gap-2 text-xs px-2 py-1.5">
              <PartThumbnail
                outline={geometryCache.get(part.id) ?? []}
                holes={holesCache.get(part.id)}
                bendLines={bendLinesCache.get(part.id)}
                size={28}
                className="shrink-0"
              />
              <span className="truncate flex-1 font-mono text-[11px]" title={part.sourceFileName}>
                {part.sourceFileName}
              </span>
              <span className="text-muted-foreground shrink-0 tabular-nums text-[10px]">
                {part.bbox.width.toFixed(1)} × {part.bbox.height.toFixed(1)} mm
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`Remove ${part.sourceFileName}`}
                className="shrink-0 h-6 w-6 text-muted-foreground hover:text-destructive"
                onClick={() => handleRemovePart(part.id, part.sourceFileName)}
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
