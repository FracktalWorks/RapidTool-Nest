/**
 * Step 3 — Sheet Setup. Configures sheet dimensions, standard presets,
 * part gap (spacing), sheet border gap, and available sheet count.
 */
import { useMemo, useState } from 'react';
import { ArrowLeftRight, Sparkles, Box, Scissors, AlertCircle, Maximize, Shrink } from 'lucide-react';
import { Card, NumberInput, Button, Badge } from '@rapidtool/cad-ui';
import { useShallow } from 'zustand/react/shallow';
import { useSheetStore } from '@/stores/sheetStore';
import { useRemnantStore } from '@/stores/remnantStore';
import { useNestStore } from '@/stores/nestStore';
import { estimateRequiredSheets, recommendSheetSize } from '@/utils/sheetCalculation';
import { fitsSheetInSomeRotation, largestByMaxDimension } from '@/utils/sheetFit';
import { nestUnits } from '@/utils/nestUnits';
import {
  SHEET_SIZE_PRESETS,
  MATERIAL_PRESETS,
  type SheetSizePreset,
} from '../presets';

export function SheetSetupStepContent() {
  const { width, height, spacing, borderGap, sheetCount, bendClearance, updateSheet } =
    useSheetStore(
      useShallow((s) => ({
        width: s.width,
        height: s.height,
        spacing: s.spacing,
        borderGap: s.borderGap,
        sheetCount: s.sheetCount,
        bendClearance: s.bendClearance,
        updateSheet: s.updateSheet,
      })),
    );

  const [selectedMaterialId, setSelectedMaterialId] = useState<string>('mild-steel');

  const savedRemnants = useRemnantStore((s) => s.savedRemnants);
  const parts = useNestStore((s) => s.parts);
  const result = useNestStore((s) => s.result);

  const totalRequested = useMemo(
    () => parts.reduce((sum, p) => sum + Math.max(0, p.quantity), 0),
    [parts],
  );

  const estimatedSheets = useMemo(
    () =>
      estimateRequiredSheets(
        parts,
        { width, height, spacing, borderGap, sheetCount, bendClearance },
        result,
      ),
    [parts, width, height, spacing, borderGap, sheetCount, bendClearance, result],
  );

  const matchedRemnant = useMemo(() => {
    return savedRemnants.find(
      (r) =>
        (r.width === width && r.height === height) ||
        (r.width === height && r.height === width),
    );
  }, [savedRemnants, width, height]);

  // Find if current width/height matches an existing preset
  const matchedPreset = useMemo(() => {
    return SHEET_SIZE_PRESETS.find(
      (p) =>
        (p.width === width && p.height === height) ||
        (p.width === height && p.height === width),
    );
  }, [width, height]);

  const handleApplyPreset = (preset: SheetSizePreset) => {
    updateSheet({ width: preset.width, height: preset.height });
  };

  const handleSwapOrientation = () => {
    updateSheet({ width: height, height: width });
  };

  const handleSelectMaterial = (materialId: string) => {
    setSelectedMaterialId(materialId);
    const mat = MATERIAL_PRESETS.find((m) => m.id === materialId);
    if (mat) {
      updateSheet({
        spacing: mat.defaultSpacing,
        borderGap: mat.defaultBorderGap,
      });
    }
  };

  const usableWidth = Math.max(0, width - 2 * borderGap);
  const usableHeight = Math.max(0, height - 2 * borderGap);
  const totalAreaM2 = (width * height) / 1_000_000;
  const usableAreaM2 = (usableWidth * usableHeight) / 1_000_000;

  const requestedParts = useMemo(() => parts.filter((p) => p.quantity > 0), [parts]);
  const largestPart = useMemo(() => largestByMaxDimension(nestUnits(requestedParts)), [requestedParts]);
  const largestFits = useMemo(() => {
    if (!largestPart) return true;
    return fitsSheetInSomeRotation(largestPart.bbox, usableWidth, usableHeight);
  }, [largestPart, usableWidth, usableHeight]);

  // The inverse of "too small": nothing otherwise stops the user from
  // nesting a handful of small parts onto an oversized sheet and getting a
  // technically-correct but mostly-empty result. Only surfaced once a nest
  // hasn't already run for this config — once `result` exists, the Nest
  // step's own post-nest auto-tighten (`applyTightFitAfterNest`, grounded
  // in the actual placements, not an estimate) has already taken over.
  const sizeRecommendation = useMemo(
    () => recommendSheetSize(requestedParts, spacing, borderGap, SHEET_SIZE_PRESETS),
    [requestedParts, spacing, borderGap],
  );
  const isOversized = useMemo(() => {
    if (result || !sizeRecommendation) return false;
    const recommendedArea = sizeRecommendation.width * sizeRecommendation.height;
    const currentArea = width * height;
    const sameAsCurrent =
      (sizeRecommendation.width === width && sizeRecommendation.height === height) ||
      (sizeRecommendation.width === height && sizeRecommendation.height === width);
    // Only nudge when the recommended preset is meaningfully smaller (40%+
    // less area) — avoids nagging over a reasonable, close-enough choice.
    return !sameAsCurrent && recommendedArea < currentArea * 0.6;
  }, [result, sizeRecommendation, width, height]);

  return (
    <div className="p-4 space-y-3.5">
      {/* Plate Too Small Warning & 1-Click Auto-Expand Action */}
      {!largestFits && largestPart && (
        <Card className="p-3.5 space-y-2.5 bg-destructive/10 border-destructive/40 text-xs">
          <div className="flex items-center gap-1.5 text-destructive font-semibold">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>Sheet Too Small for Largest Part</span>
          </div>
          <p className="text-muted-foreground leading-relaxed">
            <span className="font-semibold text-foreground truncate max-w-[200px] inline-block align-bottom" title={largestPart.sourceFileName}>
              {largestPart.sourceFileName}
            </span>{' '}
            is{' '}
            <span className="font-mono font-bold text-destructive">
              {largestPart.bbox.width.toFixed(0)} × {largestPart.bbox.height.toFixed(0)} mm
            </span>
            , which exceeds usable sheet cut area ({usableWidth} × {usableHeight} mm).
          </p>
          <Button
            type="button"
            onClick={() => {
              const minW = Math.ceil(Math.min(largestPart.bbox.width, largestPart.bbox.height) + 2 * borderGap + 20);
              const minH = Math.ceil(Math.max(largestPart.bbox.width, largestPart.bbox.height) + 2 * borderGap + 20);
              const expandedW = Math.ceil(minW / 100) * 100;
              const expandedH = Math.ceil(minH / 100) * 100;
              updateSheet({ width: expandedW, height: expandedH });
            }}
            className="w-full text-xs gap-1.5 h-8 bg-destructive text-destructive-foreground hover:bg-destructive/90 font-medium cursor-pointer"
          >
            <Maximize className="h-3.5 w-3.5" />
            <span>
              Auto-Expand Sheet ({Math.ceil(Math.min(largestPart.bbox.width, largestPart.bbox.height) + 2 * borderGap + 20)} × {Math.ceil(Math.max(largestPart.bbox.width, largestPart.bbox.height) + 2 * borderGap + 20)} mm)
            </span>
          </Button>
        </Card>
      )}

      {/* Oversized-Sheet Recommendation & 1-Click Right-Size Action */}
      {isOversized && sizeRecommendation && (
        <Card className="p-3.5 space-y-2.5 bg-amber-500/10 border-amber-500/30 text-xs">
          <div className="flex items-center gap-1.5 text-amber-700 dark:text-amber-400 font-semibold">
            <Shrink className="h-4 w-4 shrink-0" />
            <span>Sheet Looks Oversized for This Job</span>
          </div>
          <p className="text-muted-foreground leading-relaxed">
            Current sheet is{' '}
            <span className="font-mono font-medium text-foreground">{width} × {height} mm</span>, but{' '}
            <span className="font-mono font-medium text-foreground">{sizeRecommendation.presetName}</span>{' '}
            ({sizeRecommendation.width} × {sizeRecommendation.height} mm) already fits every requested
            part — picking it now avoids nesting onto mostly-empty stock.
          </p>
          <Button
            type="button"
            onClick={() => updateSheet({ width: sizeRecommendation.width, height: sizeRecommendation.height })}
            className="w-full text-xs gap-1.5 h-8 bg-amber-500 text-white hover:bg-amber-500/90 font-medium cursor-pointer"
          >
            <Shrink className="h-3.5 w-3.5" />
            <span>
              Use {sizeRecommendation.presetName} ({sizeRecommendation.width} × {sizeRecommendation.height} mm)
            </span>
          </Button>
        </Card>
      )}

      {/* Sheet Size Preset Selector */}
      <Card className="p-3 space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-foreground flex items-center gap-1.5">
            <Box className="h-3.5 w-3.5 text-primary" />
            Standard Sheet Size
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 gap-1 px-1.5 text-[11px] text-muted-foreground hover:text-foreground"
            onClick={handleSwapOrientation}
            title="Swap width and height (portrait/landscape)"
          >
            <ArrowLeftRight className="h-3 w-3" />
            Swap W/H
          </Button>
        </div>

        {/* Preset Select Dropdown */}
        <select
          value={matchedRemnant ? `remnant-${matchedRemnant.id}` : (matchedPreset?.id ?? 'custom')}
          onChange={(e) => {
            const val = e.target.value;
            if (val.startsWith('remnant-')) {
              const remId = val.replace('remnant-', '');
              const rem = savedRemnants.find((r) => r.id === remId);
              if (rem) updateSheet({ width: rem.width, height: rem.height });
              return;
            }
            const p = SHEET_SIZE_PRESETS.find((item) => item.id === val);
            if (p) handleApplyPreset(p);
          }}
          className="h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
        >
          <option value="custom">Custom Dimensions ({width} × {height} mm)</option>
          {savedRemnants.length > 0 && (
            <optgroup label="Saved Offcut Remnants">
              {savedRemnants.map((r) => (
                <option key={r.id} value={`remnant-${r.id}`}>
                  {r.name} — {r.sourceSheet}
                </option>
              ))}
            </optgroup>
          )}
          <optgroup label="Imperial Standards">
            {SHEET_SIZE_PRESETS.filter((p) => p.standard === 'imperial').map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} — {p.description}
              </option>
            ))}
          </optgroup>
          <optgroup label="Metric Standards">
            {SHEET_SIZE_PRESETS.filter((p) => p.standard === 'metric').map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} — {p.description}
              </option>
            ))}
          </optgroup>
        </select>

        {/* Quick Chips for Common Presets and Remnants */}
        <div className="flex flex-wrap gap-1.5 pt-1">
          {savedRemnants.slice(0, 1).map((r) => {
            const isSelected = matchedRemnant?.id === r.id;
            return (
              <button
                key={r.id}
                type="button"
                onClick={() => updateSheet({ width: r.width, height: r.height })}
                className={`rounded-md border px-2 py-1 text-[11px] font-medium transition-colors flex items-center gap-1 ${
                  isSelected
                    ? 'border-amber-500 bg-amber-500/15 text-amber-600 dark:text-amber-400 font-semibold'
                    : 'border-amber-500/30 bg-amber-500/5 text-amber-600 dark:text-amber-400 hover:bg-amber-500/10'
                }`}
                title={`Use saved remnant: ${r.name}`}
              >
                <Scissors className="h-3 w-3" />
                <span>Remnant {r.width}×{r.height}</span>
              </button>
            );
          })}
          {SHEET_SIZE_PRESETS.slice(0, 4).map((p) => {
            const isSelected = !matchedRemnant && matchedPreset?.id === p.id;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => handleApplyPreset(p)}
                className={`rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
                  isSelected
                    ? 'border-primary bg-primary/10 text-primary font-semibold'
                    : 'border-border bg-card/60 text-muted-foreground hover:bg-secondary hover:text-foreground'
                }`}
              >
                {p.name}
              </button>
            );
          })}
        </div>
      </Card>

      {/* Dimensions & Gaps Configuration */}
      <Card className="p-3 space-y-3">
        <span className="text-xs font-semibold text-foreground">
          Sheet Dimensions & Offsets
        </span>

        <div className="grid grid-cols-2 gap-2">
          <NumberInput
            label="Width"
            unit="mm"
            value={width}
            onChange={(v) => updateSheet({ width: v })}
          />
          <NumberInput
            label="Height"
            unit="mm"
            value={height}
            onChange={(v) => updateSheet({ height: v })}
          />
        </div>

        <div className="grid grid-cols-2 gap-2">
          <NumberInput
            label="Part gap (kerf)"
            unit="mm"
            value={spacing}
            min={0.1}
            onChange={(v) => updateSheet({ spacing: Math.max(0.1, v) })}
          />
          <NumberInput
            label="Border margin"
            unit="mm"
            value={borderGap}
            min={0}
            onChange={(v) => updateSheet({ borderGap: Math.max(0, v) })}
          />
        </div>

        {/* Press-brake fold line clearance */}
        <div className="rounded-md border border-border/60 bg-muted/20 p-2 space-y-1.5">
          <label className="flex items-center justify-between text-xs font-medium cursor-pointer">
            <span className="text-foreground">Press-Brake Bend Clearance</span>
            <input
              type="checkbox"
              checked={!!bendClearance && bendClearance > 0}
              onChange={(e) => updateSheet({ bendClearance: e.target.checked ? 20 : 0 })}
              className="h-3.5 w-3.5 rounded border-input text-primary focus:ring-1 focus:ring-ring"
            />
          </label>
          {!!bendClearance && bendClearance > 0 ? (
            <NumberInput
              label="Fold line clearance"
              unit="mm"
              value={bendClearance}
              min={spacing}
              onChange={(v) => updateSheet({ bendClearance: Math.max(spacing, v) })}
            />
          ) : (
            <p className="text-[11px] text-muted-foreground">
              Disabled — standard part gap ({spacing}mm) applies to all edges.
            </p>
          )}
        </div>

        <div className="space-y-1.5">
          <NumberInput
            label="Available sheet count"
            value={sheetCount}
            decimals={0}
            step={1}
            min={1}
            onChange={(v) => updateSheet({ sheetCount: Math.max(1, Math.round(v)) })}
          />
          {totalRequested > 0 && estimatedSheets > sheetCount && (
            <div className="flex items-center justify-between rounded-md bg-amber-500/10 border border-amber-500/30 p-2 text-[11px]">
              <span className="text-amber-700 dark:text-amber-400">
                Batch needs ~{estimatedSheets} sheets for {totalRequested} parts
              </span>
              <button
                type="button"
                onClick={() => updateSheet({ sheetCount: estimatedSheets })}
                className="px-2 py-0.5 rounded bg-primary text-primary-foreground font-medium hover:bg-primary/90 cursor-pointer text-[10px]"
              >
                Auto-Fit ({estimatedSheets})
              </button>
            </div>
          )}
        </div>
      </Card>

      {/* Material & Kerf Recommendation */}
      <Card className="p-3 space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-foreground flex items-center gap-1.5">
            <Sparkles className="h-3.5 w-3.5 text-amber-500" />
            Material Preset (Default Gaps)
          </span>
        </div>

        <select
          value={selectedMaterialId}
          onChange={(e) => handleSelectMaterial(e.target.value)}
          className="h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
        >
          {MATERIAL_PRESETS.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name} ({m.defaultSpacing}mm gap / {m.defaultBorderGap}mm margin)
            </option>
          ))}
        </select>
      </Card>

      {/* Live Usable Area Summary */}
      <div className="rounded-lg border border-border/60 bg-card/60 p-2.5 text-xs space-y-1.5">
        <div className="flex items-center justify-between text-muted-foreground">
          <span>Total Sheet Area:</span>
          <span className="font-mono font-medium text-foreground">
            {totalAreaM2.toFixed(2)} m² ({(totalAreaM2 * 10.7639).toFixed(1)} sq ft)
          </span>
        </div>
        <div className="flex items-center justify-between text-muted-foreground">
          <span>Usable Cut Area:</span>
          <span className="font-mono font-medium text-foreground">
            {usableWidth} × {usableHeight} mm ({usableAreaM2.toFixed(2)} m²)
          </span>
        </div>
        <div className="flex items-center justify-between text-[11px] text-muted-foreground pt-1 border-t border-border/40">
          <span>Edge clamp margin:</span>
          <Badge variant="outline" className="text-[10px] py-0 px-1 font-mono">
            {borderGap} mm all sides
          </Badge>
        </div>
      </div>
    </div>
  );
}
