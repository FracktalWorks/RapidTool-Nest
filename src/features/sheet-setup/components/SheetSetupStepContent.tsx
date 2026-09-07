/**
 * Step 3 — Sheet Setup. Wires directly to sheetStore since it's simple,
 * low-risk config (docs/PRD.md Phase 1 sequencing — do this in parallel
 * with the DXF-parsing spike, not blocked by it).
 */
import { NumberInput } from '@rapidtool/cad-ui';
import { useShallow } from 'zustand/react/shallow';
import { useSheetStore } from '@/stores/sheetStore';

export function SheetSetupStepContent() {
  const { width, height, spacing, sheetCount, updateSheet } = useSheetStore(
    useShallow((s) => ({
      width: s.width,
      height: s.height,
      spacing: s.spacing,
      sheetCount: s.sheetCount,
      updateSheet: s.updateSheet,
    })),
  );

  return (
    <div className="p-4 space-y-3">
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
      <NumberInput
        label="Spacing"
        unit="mm"
        value={spacing}
        onChange={(v) => updateSheet({ spacing: v })}
      />
      <NumberInput
        label="Sheet count"
        unit="units"
        value={sheetCount}
        onChange={(v) => updateSheet({ sheetCount: Math.max(1, Math.round(v)) })}
      />
    </div>
  );
}
