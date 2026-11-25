/**
 * Main-workspace interactive surface for Step 2 — Quantities & Rotation.
 * Replaces the blank placeholder in Viewport2D, providing an expansive,
 * visual card grid where users can inspect thumbnails, modify quantities
 * individually or in bulk, and control rotation permissions.
 */
import { useMemo, useState } from 'react';
import { RotateCw, Search, Hash, Layers } from 'lucide-react';
import { Card, Button, Badge } from '@rapidtool/cad-ui';
import { geometryCache } from '@/stores/geometryCache';
import { holesCache } from '@/stores/holesCache';
import { bendLinesCache } from '@/stores/bendLinesCache';
import { PartThumbnail } from '@/components/PartThumbnail';
import { FileDrawing } from '@/components/FileDrawing';
import { groupShapes } from '@/utils/nestUnits';
import { ALL_RIGHT_ANGLES, isRotationEnabled, useQuantities } from '../hooks/useQuantities';

export function QuantitiesWorkspace() {
  const { parts, storeParts, setQuantity, setRotationAllowed, setAllQuantities, setAllRotationAllowed, allCanRotate } = useQuantities();

  const [search, setSearch] = useState('');

  const filteredParts = useMemo(() => {
    if (!search.trim()) return parts;
    const q = search.toLowerCase();
    return parts.filter((p) => p.sourceFileName.toLowerCase().includes(q));
  }, [parts, search]);

  const totalInstances = useMemo(
    () => parts.reduce((sum, p) => sum + p.quantity, 0),
    [parts],
  );

  if (parts.length === 0) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center p-6 text-center bg-secondary/30">
        <Layers className="h-12 w-12 text-muted-foreground/50 mb-3" />
        <p className="text-base font-medium">No parts imported yet</p>
        <p className="text-sm text-muted-foreground mt-1 max-w-sm">
          Please upload DXF files in Step 1 to configure quantities and rotation.
        </p>
      </div>
    );
  }

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-secondary/30">
      {/* Top Action Bar */}
      <div className="sticky top-0 z-10 border-b border-border bg-card/95 px-4 py-2.5 backdrop-blur-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Summary Readout */}
          <div className="flex items-center gap-2 text-xs">
            <span className="font-semibold text-foreground">
              {parts.length} item{parts.length === 1 ? '' : 's'}
            </span>
            <span className="text-muted-foreground">·</span>
            <Badge variant="secondary" className="font-mono text-xs">
              {totalInstances} instance{totalInstances === 1 ? '' : 's'} total
            </Badge>
          </div>

          {/* Quick Search */}
          <div className="relative min-w-[180px] max-w-xs flex-1">
            <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              type="text"
              placeholder="Search parts..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-8 w-full rounded-md border border-input bg-background pl-8 pr-3 text-xs placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
            />
          </div>

          {/* Batch Actions */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 border-r border-border pr-2">
              <span className="text-[11px] text-muted-foreground mr-1">Set all:</span>
              <Button
                variant="outline"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => setAllQuantities(1)}
              >
                1
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => setAllQuantities(5)}
              >
                5
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => setAllQuantities(10)}
              >
                10
              </Button>
            </div>

            <Button
              variant="outline"
              size="sm"
              className="h-7 gap-1 text-xs"
              onClick={() =>
                setAllRotationAllowed(allCanRotate ? [0] : ALL_RIGHT_ANGLES)
              }
            >
              <RotateCw className="h-3 w-3" />
              {allCanRotate ? 'Lock rotation (0° only)' : 'Allow rotation (all)'}
            </Button>
          </div>
        </div>
      </div>

      {/* Grid of Parts */}
      <div className="flex-1 overflow-auto p-4 sm:p-6">
        <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-4">
          {filteredParts.map((part, index) => {
            const outline = geometryCache.get(part.id) ?? [];
            const holes = holesCache.get(part.id);
            const bendLines = bendLinesCache.get(part.id);
            const rotationAllowed = isRotationEnabled(part.rotationAllowed);

            return (
              <Card
                key={part.id}
                className="flex flex-col overflow-hidden rounded-lg border-border bg-card shadow-xs transition-shadow hover:shadow-sm"
              >
                {/* Visual Preview */}
                <div className="relative flex h-44 shrink-0 items-center justify-center bg-background/80 p-4 border-b border-border/60">
                  {part.groupId ? (
                    <FileDrawing shapes={groupShapes(storeParts, part.groupId)} className="h-36 w-full" />
                  ) : (
                    <PartThumbnail
                      outline={outline}
                      holes={holes}
                      bendLines={bendLines}
                      size={150}
                      className="h-36 w-36 max-h-full max-w-full"
                    />
                  )}
                  {/* Badges Overlay */}
                  <div className="absolute top-2 left-2 flex items-center gap-1.5">
                    <Badge variant="outline" className="text-[10px] bg-card/80">
                      #{index + 1}
                    </Badge>
                  </div>
                  <div className="absolute top-2 right-2 flex flex-col items-end gap-1">
                    {holes && holes.length > 0 && (
                      <Badge variant="secondary" className="text-[10px] py-0 px-1.5">
                        {holes.length} hole{holes.length === 1 ? '' : 's'}
                      </Badge>
                    )}
                    {bendLines && bendLines.length > 0 && (
                      <Badge
                        variant="secondary"
                        className="text-[10px] py-0 px-1.5 border-amber-500/40 text-amber-600 dark:text-amber-400 bg-amber-500/10"
                      >
                        {bendLines.length} bend{bendLines.length === 1 ? '' : 's'}
                      </Badge>
                    )}
                  </div>
                </div>

                {/* Details & Controls */}
                <div className="flex flex-1 flex-col justify-between p-3.5 space-y-3">
                  <div>
                    <p
                      className="truncate text-xs font-semibold text-foreground"
                      title={part.sourceFileName}
                    >
                      {part.sourceFileName}
                    </p>
                    <p className="mt-0.5 text-xs text-muted-foreground font-mono">
                      {part.bbox.width.toFixed(1)} × {part.bbox.height.toFixed(1)} mm
                    </p>
                    {part.groupId && (
                      <p className="mt-0.5 text-[11px] text-muted-foreground">
                        Nested sheet · {storeParts.filter((p) => p.groupId === part.groupId).length} parts, moves as one block
                      </p>
                    )}
                  </div>

                  {/* Quantity Stepper */}
                  <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2.5">
                    <span className="text-xs font-medium text-muted-foreground flex items-center gap-1">
                      <Hash className="h-3.5 w-3.5" />
                      Quantity
                    </span>
                    <div className="flex items-center gap-1.5">
                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        className="h-7 w-7 text-xs"
                        disabled={part.quantity <= 0}
                        onClick={() =>
                          setQuantity(part.id, Math.max(0, part.quantity - 1))
                        }
                      >
                        -
                      </Button>
                      <input
                        type="number"
                        min={0}
                        value={part.quantity}
                        onChange={(e) => {
                          const val = parseInt(e.target.value, 10);
                          setQuantity(part.id, isNaN(val) ? 0 : Math.max(0, val));
                        }}
                        className="h-7 w-14 rounded-md border border-input bg-background text-center text-xs font-semibold tabular-nums focus:outline-none focus:ring-1 focus:ring-ring"
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        className="h-7 w-7 text-xs"
                        onClick={() => setQuantity(part.id, part.quantity + 1)}
                      >
                        +
                      </Button>
                    </div>
                  </div>

                  {/* Rotation Setting */}
                  <label className="flex items-center justify-between gap-2 border-t border-border/60 pt-2 text-xs text-muted-foreground cursor-pointer select-none">
                    <span className="flex items-center gap-1.5">
                      <RotateCw className="h-3.5 w-3.5 text-muted-foreground" />
                      Allow 90° rotation
                    </span>
                    <input
                      type="checkbox"
                      checked={rotationAllowed}
                      onChange={(e) =>
                        setRotationAllowed(
                          part.id,
                          e.target.checked ? ALL_RIGHT_ANGLES : [0],
                        )
                      }
                      className="h-4 w-4 rounded accent-primary cursor-pointer"
                    />
                  </label>
                </div>
              </Card>
            );
          })}
        </div>
      </div>
    </div>
  );
}
