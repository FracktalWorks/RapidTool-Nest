/**
 * Step 3 — Sheet Setup. Wires directly to sheetStore since it's simple,
 * low-risk config (docs/PRD.md Phase 1 sequencing — do this in parallel
 * with the DXF-parsing spike, not blocked by it).
 */
import { Card, NumberInput } from '@rapidtool/cad-ui';
import { useShallow } from 'zustand/react/shallow';
import { useSheetStore } from '@/stores/sheetStore';

export function SheetSetupStepContent() {
  const { width, height, spacing, borderGap, sheetCount, updateSheet } = useSheetStore(
    useShallow((s) => ({
      width: s.width,
      height: s.height,
      spacing: s.spacing,
      borderGap: s.borderGap,
      sheetCount: s.sheetCount,
      updateSheet: s.updateSheet,
    })),
  );

  return (
    <div className="p-4">
      <Card className="p-3 space-y-3">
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
            label="Part gap"
            unit="mm"
            value={spacing}
            onChange={(v) => updateSheet({ spacing: v })}
          />
          <NumberInput
            label="Sheet border gap"
            unit="mm"
            value={borderGap}
            min={0}
            onChange={(v) => updateSheet({ borderGap: Math.max(0, v) })}
          />
        </div>
        <NumberInput
          label="Sheet count"
          value={sheetCount}
          decimals={0}
          step={1}
          min={1}
          onChange={(v) => updateSheet({ sheetCount: Math.max(1, Math.round(v)) })}
        />
      </Card>
    </div>
  );
}
