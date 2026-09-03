/**
 * Step 6 — Export. Stub: DXF writer (@rapidtool/nest-core's writeDXF) isn't
 * implemented yet — Phase 1, docs/PRD.md §9.3.
 */
import { useNestStore } from '@/stores/nestStore';

export function ExportStepContent() {
  const result = useNestStore((s) => s.result);

  return (
    <div className="p-4 space-y-3">
      <button
        type="button"
        disabled
        className="w-full py-2 rounded-md bg-primary text-primary-foreground text-sm font-medium opacity-50"
      >
        {result && result.sheets.length > 1 ? 'Download All (ZIP)' : 'Download DXF'}
      </button>
      <p className="text-xs text-muted-foreground">DXF export not implemented yet — Phase 1.</p>
    </div>
  );
}
