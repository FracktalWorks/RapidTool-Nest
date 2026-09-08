/**
 * Step 6 — Export. Downloads the NestResult as cut-ready DXF: single sheet
 * as one `.dxf`, multiple sheets as a `.zip` of one `.dxf` per sheet.
 */
import { Button } from '@rapidtool/cad-ui';
import { useNestStore } from '@/stores/nestStore';
import { useExport } from '../hooks/useExport';

export function ExportStepContent() {
  const result = useNestStore((s) => s.result);
  const { status, error, canExport, exportFiles } = useExport();

  return (
    <div className="p-4 space-y-3">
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
