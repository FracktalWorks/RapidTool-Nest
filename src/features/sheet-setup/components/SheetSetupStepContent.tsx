/**
 * Step 3 — Sheet Setup. Configures sheet dimensions, standard presets,
 * part gap (spacing), sheet border gap, and available sheet count.
 */
import { useMemo, useState } from 'react';
import { ArrowLeftRight, Sparkles, Box } from 'lucide-react';
import { Card, NumberInput, Button, Badge } from '@rapidtool/cad-ui';
import { useShallow } from 'zustand/react/shallow';
import { useSheetStore } from '@/stores/sheetStore';
import {
  SHEET_SIZE_PRESETS,
  MATERIAL_PRESETS,
  type SheetSizePreset,
} from '../presets';

export function SheetSetupStepContent() {
  const { width, height, spacing, borderGap, sheetCount, updateSheet } =
    useSheetStore(
      useShallow((s) => ({
        width: s.width,
        height: s.height,
        spacing: s.spacing,
        borderGap: s.borderGap,
        sheetCount: s.sheetCount,
        updateSheet: s.updateSheet,
      })),
    );

  const [selectedMaterialId, setSelectedMaterialId] = useState<string>('mild-steel');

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

  return (
    <div className="p-4 space-y-3.5">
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
          value={matchedPreset?.id ?? 'custom'}
          onChange={(e) => {
            const p = SHEET_SIZE_PRESETS.find((item) => item.id === e.target.value);
            if (p) handleApplyPreset(p);
          }}
          className="h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
        >
          <option value="custom">Custom Dimensions ({width} × {height} mm)</option>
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

        {/* Quick Chips for Top 4 Common Presets */}
        <div className="flex flex-wrap gap-1.5 pt-1">
          {SHEET_SIZE_PRESETS.slice(0, 4).map((p) => {
            const isSelected = matchedPreset?.id === p.id;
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

        <NumberInput
          label="Available sheet count"
          value={sheetCount}
          decimals={0}
          step={1}
          min={1}
          onChange={(v) => updateSheet({ sheetCount: Math.max(1, Math.round(v)) })}
        />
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
