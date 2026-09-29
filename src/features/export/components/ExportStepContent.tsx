/**
 * Step 6 — Export. Downloads the NestResult as cut-ready DXF: single sheet
 * as one `.dxf`, multiple sheets as a `.zip` of one `.dxf` per sheet.
 *
 * Micro-joints/holding tabs (docs/PRD.md Phase 2) are configured here, not
 * in Sheet Setup — they're a pure export-time transform of the cut path
 * (see nest-core's writer.ts) with zero effect on nesting/placement, so
 * this is the one place a user would actually think to look for them.
 */
import { Button, Card, NumberInput } from '@rapidtool/cad-ui';
import { useNestStore } from '@/stores/nestStore';
import { useExport } from '../hooks/useExport';

export function ExportStepContent() {
  const result = useNestStore((s) => s.result);
  const {
    status,
    error,
    canExport,
    exportFiles,
    tabsEnabled,
    setTabsEnabled,
    tabCount,
    setTabCount,
    tabWidthMM,
    setTabWidthMM,
  } = useExport();

  return (
    <div className="p-4 space-y-3">
      <Card className="p-3 space-y-3">
        <label className="flex items-center gap-1.5 text-xs cursor-pointer">
          <input
            type="checkbox"
            checked={tabsEnabled}
            onChange={(e) => setTabsEnabled(e.target.checked)}
            className="accent-primary"
          />
          Leave holding tabs (micro-joints) on cut path
        </label>
        {tabsEnabled && (
          <div className="grid grid-cols-2 gap-2">
            <NumberInput
              label="Tabs per part"
              value={tabCount}
              decimals={0}
              step={1}
              min={1}
              onChange={(v) => setTabCount(Math.max(1, Math.round(v)))}
            />
            <NumberInput
              label="Tab width"
              unit="mm"
              value={tabWidthMM}
              min={0.1}
              onChange={(v) => setTabWidthMM(Math.max(0.1, v))}
            />
          </div>
        )}
      </Card>
      <Button className="w-full" disabled={!canExport || status === 'exporting'} onClick={exportFiles}>
        {status === 'exporting'
          ? 'Preparing…'
          : result && result.sheets.length > 1
            ? 'Download All (ZIP)'
            : 'Download DXF'}
      </Button>
      {error && <p className="text-xs text-destructive">{error}</p>}
      {!canExport && !error && (
        <p className="text-xs text-muted-foreground">Run Nest and place at least one part before exporting.</p>
      )}
    </div>
  );
}
