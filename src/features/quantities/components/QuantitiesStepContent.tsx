/**
 * Step 2 — Quantities & Rotation. Stub: per-part quantity/rotation controls
 * land in Phase 1, once step 1 actually produces parts to configure.
 */
import { useNestStore } from '@/stores/nestStore';

export function QuantitiesStepContent() {
  const parts = useNestStore((s) => s.parts);

  if (parts.length === 0) {
    return <div className="p-4 text-sm text-muted-foreground">Import a part first.</div>;
  }

  return (
    <div className="p-4 space-y-2 text-sm text-muted-foreground">
      Quantity/rotation controls not implemented yet — Phase 1.
    </div>
  );
}
