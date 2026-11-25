/**
 * Step 2 — Quantities & Rotation. Per-part quantity (feeds nestBLF's
 * instance-expansion) and a per-part rotation-allowance toggle (feeds the
 * candidate-rotation set nestBLF tries per instance — see that file's
 * `candidateRotations`).
 */
import { NumberInput, Card, Button } from '@rapidtool/cad-ui';
import { geometryCache } from '@/stores/geometryCache';
import { holesCache } from '@/stores/holesCache';
import { bendLinesCache } from '@/stores/bendLinesCache';
import { PartThumbnail } from '@/components/PartThumbnail';
import { FileDrawing } from '@/components/FileDrawing';
import { groupShapes } from '@/utils/nestUnits';
import { ALL_RIGHT_ANGLES, isRotationEnabled, useQuantities } from '../hooks/useQuantities';

export function QuantitiesStepContent() {
  const { parts, storeParts, setQuantity, setRotationAllowed, setAllQuantities, setAllRotationAllowed, allCanRotate } = useQuantities();

  if (parts.length === 0) {
    return <div className="p-4 text-sm text-muted-foreground">Import a part first.</div>;
  }

  return (
    <div className="p-4 space-y-3">
      {/* Quick Batch Controls */}
      <div className="flex flex-col gap-1.5 rounded-lg border border-border bg-card/60 p-2.5 text-xs">
        <div className="flex items-center justify-between text-muted-foreground font-medium">
          <span>Batch Actions</span>
          <span>{parts.length} item{parts.length === 1 ? '' : 's'}</span>
        </div>
        <div className="flex items-center gap-1.5 pt-1">
          <span className="text-muted-foreground text-[11px]">Set all qty:</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-6 px-2 text-[11px]"
            onClick={() => setAllQuantities(1)}
          >
            1
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-6 px-2 text-[11px]"
            onClick={() => setAllQuantities(5)}
          >
            5
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-6 px-2 text-[11px]"
            onClick={() => setAllQuantities(10)}
          >
            10
          </Button>
        </div>
        <div className="pt-1 border-t border-border/50">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 w-full justify-start px-1 text-[11px] text-muted-foreground hover:text-foreground"
            onClick={() =>
              setAllRotationAllowed(allCanRotate ? [0] : ALL_RIGHT_ANGLES)
            }
          >
            {allCanRotate ? 'Lock rotation for all (0°)' : 'Allow 90° rotation for all'}
          </Button>
        </div>
      </div>

      {/* Part List */}
      <div className="space-y-2">
        {parts.map((part) => {
          const rotationEnabled = isRotationEnabled(part.rotationAllowed);
          const outline = geometryCache.get(part.id) ?? [];
          const holes = holesCache.get(part.id);
          const bendLines = bendLinesCache.get(part.id);

          return (
            <Card key={part.id} className="p-3 space-y-2.5">
              <div className="flex items-center gap-2">
                {part.groupId ? (
                  <FileDrawing shapes={groupShapes(storeParts, part.groupId)} className="h-9 w-9 shrink-0" />
                ) : (
                  <PartThumbnail
                    outline={outline}
                    holes={holes}
                    bendLines={bendLines}
                    size={36}
                    className="shrink-0"
                  />
                )}
                <div className="flex-1 min-w-0">
                  <p
                    className="text-xs font-medium text-foreground truncate"
                    title={part.sourceFileName}
                  >
                    {part.sourceFileName}
                  </p>
                  <p className="text-[11px] text-muted-foreground tabular-nums">
                    {part.bbox.width.toFixed(1)} × {part.bbox.height.toFixed(1)} mm
                    {part.groupId && ' · nested sheet, moves as one block'}
                  </p>
                </div>
              </div>

              <div className="flex items-center justify-between gap-3 pt-1 border-t border-border/50">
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
                <label className="flex items-center gap-1.5 text-xs text-muted-foreground pt-3.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={rotationEnabled}
                    onChange={(e) =>
                      setRotationAllowed(
                        part.id,
                        e.target.checked ? ALL_RIGHT_ANGLES : [0],
                      )
                    }
                    className="accent-primary"
                  />
                  Allow 90°
                </label>
              </div>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
