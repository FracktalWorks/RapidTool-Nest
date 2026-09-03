/**
 * Step 1 — Import Parts. Stub: DXF upload + part extraction land in Phase 1
 * (PROGRESS.md "What's next" #2, the riskiest spike — DXF parsing via
 * @rapidtool/nest-core's parseDXF, not implemented yet).
 */
import { useNestStore } from '@/stores/nestStore';

export function ImportStepContent() {
  const partCount = useNestStore((s) => s.parts.length);

  return (
    <div className="p-4 space-y-3">
      <div className="border-2 border-dashed border-border rounded-lg p-8 text-center text-sm text-muted-foreground">
        DXF upload not implemented yet — Phase 1.
      </div>
      <p className="text-xs text-muted-foreground">{partCount} part(s) imported.</p>
    </div>
  );
}
