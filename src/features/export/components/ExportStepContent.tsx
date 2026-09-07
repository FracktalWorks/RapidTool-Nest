/**
 * Step 6 — Export. Stub: DXF writer (@rapidtool/nest-core's writeDXF) isn't
 * implemented yet — Phase 1, docs/PRD.md §9.3.
 */
import { Button } from '@rapidtool/cad-ui';
import { useNestStore } from '@/stores/nestStore';

export function ExportStepContent() {
  const result = useNestStore((s) => s.result);

  return (
    <div className="p-4 space-y-3">
      <Button className="w-full" disabled>
        {result && result.sheets.length > 1 ? 'Download All (ZIP)' : 'Download DXF'}
      </Button>
      <p className="text-xs text-muted-foreground">DXF export not implemented yet — Phase 1.</p>
    </div>
  );
}
