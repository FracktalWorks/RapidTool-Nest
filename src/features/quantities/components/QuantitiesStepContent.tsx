/**
 * Step 2 — Quantities & Rotation. Per-part quantity (feeds nestBLF's
 * instance-expansion) and a per-part rotation-allowance toggle (feeds the
 * candidate-rotation set nestBLF tries per instance — see that file's
 * `candidateRotations`).
 */
import { NumberInput, Card } from '@rapidtool/cad-ui';
import { useNestStore } from '@/stores/nestStore';

const ALL_RIGHT_ANGLES = [0, 90, 180, 270];

export function QuantitiesStepContent() {
  const parts = useNestStore((s) => s.parts);
  const setQuantity = useNestStore((s) => s.setQuantity);
  const setRotationAllowed = useNestStore((s) => s.setRotationAllowed);

  if (parts.length === 0) {
    return <div className="p-4 text-sm text-muted-foreground">Import a part first.</div>;
  }

  return (
    <div className="p-4 space-y-2">
      {parts.map((part) => {
        const rotationEnabled = part.rotationAllowed === 'free' || part.rotationAllowed.length > 1;
        return (
          <Card key={part.id} className="p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs text-muted-foreground truncate" title={part.sourceFileName}>
                {part.sourceFileName}
              </p>
              <p className="text-xs text-muted-foreground shrink-0 tabular-nums">
                {part.bbox.width.toFixed(1)}×{part.bbox.height.toFixed(1)} mm
              </p>
            </div>
            <div className="flex items-center gap-3">
              <div className="w-24">
                <NumberInput
                  label="Quantity"
                  value={part.quantity}
                  decimals={0}
                  step={1}
                  min={0}
                  onChange={(v) => setQuantity(part.id, Math.max(0, Math.round(v)))}
                />
              </div>
              <label className="flex items-center gap-1.5 text-xs text-muted-foreground pt-3.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={rotationEnabled}
                  onChange={(e) =>
                    setRotationAllowed(part.id, e.target.checked ? ALL_RIGHT_ANGLES : [0])
                  }
                  className="accent-primary"
                />
                Allow rotation (0/90/180/270°)
              </label>
            </div>
          </Card>
        );
      })}
    </div>
  );
}
