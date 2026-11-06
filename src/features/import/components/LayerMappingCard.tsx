/**
 * LayerMappingCard — UI for inspecting and reclassifying DXF CAD layers
 * (Phase B.4). Re-maps layers to outer profile, interior hole, bend line,
 * mark/etch, or ignore without having to re-export from CAD.
 */
import { Layers, RefreshCw } from 'lucide-react';
import { Card, Button } from '@rapidtool/cad-ui';
import type { LayerRoleOverride } from '@rapidtool/nest-core';
import { useLayerOverridesStore } from '@/stores/dxfFileCache';

interface LayerMappingCardProps {
  onReparse: () => void;
  isReparsing?: boolean;
}

const ROLE_OPTIONS: { value: LayerRoleOverride; label: string; description: string }[] = [
  { value: 'auto', label: 'Auto (Heuristic)', description: 'CAD keywords or geometric nesting' },
  { value: 'outer', label: 'Outer (Part Outline)', description: 'Forces geometry to be a solid part boundary' },
  { value: 'interior', label: 'Interior (Hole / Cutout)', description: 'Forces geometry to be a cutout' },
  { value: 'bend', label: 'Bend (Fold Axis)', description: 'Treated as open fold line, dashed' },
  { value: 'mark', label: 'Mark / Etch', description: 'Surface etch, excluded from cut' },
  { value: 'ignore', label: 'Ignore Layer', description: 'Title block, dimensions, or construction' },
];

export function LayerMappingCard({ onReparse, isReparsing }: LayerMappingCardProps) {
  const detectedLayers = useLayerOverridesStore((s) => s.detectedLayers);
  const overrides = useLayerOverridesStore((s) => s.overrides);
  const setOverride = useLayerOverridesStore((s) => s.setOverride);
  const resetOverrides = useLayerOverridesStore((s) => s.resetOverrides);
  const collapseAmbiguousArtwork = useLayerOverridesStore((s) => s.collapseAmbiguousArtwork);
  const setCollapseAmbiguousArtwork = useLayerOverridesStore((s) => s.setCollapseAmbiguousArtwork);

  if (detectedLayers.length === 0) return null;

  const hasAnyCustomOverride = Object.values(overrides).some((role) => role !== 'auto');

  const handleRoleChange = (layerName: string, newRole: LayerRoleOverride) => {
    setOverride(layerName, newRole);
    // Trigger immediate reparse on change
    setTimeout(() => {
      onReparse();
    }, 0);
  };

  const handleReset = () => {
    resetOverrides();
    setTimeout(() => {
      onReparse();
    }, 0);
  };

  return (
    <Card className="p-3 space-y-2.5 border-border bg-card/60">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-xs font-semibold">
          <Layers className="w-3.5 h-3.5 text-primary" />
          <span>DXF Layer Mapping</span>
          <span className="ml-1 px-1.5 py-0.2 rounded-full bg-secondary text-[10px] font-mono text-muted-foreground">
            {detectedLayers.length}
          </span>
        </div>
        {hasAnyCustomOverride && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={handleReset}
            className="h-6 px-1.5 text-[11px] text-muted-foreground hover:text-foreground"
          >
            Reset to Auto
          </Button>
        )}
      </div>

      <p className="text-[11px] text-muted-foreground leading-tight">
        Classify CAD layers before nesting. Adjust roles if holes or bend lines were misidentified.
      </p>

      <label className="flex items-start gap-1.5 text-[11px] cursor-pointer pt-1 border-t border-border/60">
        <input
          type="checkbox"
          checked={collapseAmbiguousArtwork}
          onChange={(e) => {
            setCollapseAmbiguousArtwork(e.target.checked);
            setTimeout(() => onReparse(), 0);
          }}
          disabled={isReparsing}
          className="accent-primary mt-0.5"
        />
        <span>
          <span className="font-medium text-foreground">Treat ambiguous decorative/artwork panels as one part</span>
          <br />
          <span className="text-muted-foreground">
            A container with too many untagged nested loops to disambiguate is normally split into independent
            parts (safe default). Turn this on only if those loops are really interior artwork/engraving, not real
            holes or real separate parts — it discards them instead.
          </span>
        </span>
      </label>

      <div className="space-y-1.5 max-h-56 overflow-y-auto pr-0.5">
        {detectedLayers.map((layer) => {
          const currentRole = overrides[layer.name] ?? overrides[layer.name.toLowerCase()] ?? 'auto';

          return (
            <div
              key={layer.name}
              className="flex items-center justify-between gap-2 p-1.5 rounded-md border border-border/60 bg-background/50 text-xs"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="font-mono font-medium truncate text-[11px]" title={layer.name}>
                    {layer.name}
                  </span>
                  <span className="text-[10px] text-muted-foreground tabular-nums">
                    ({layer.entityCount} ent)
                  </span>
                </div>
                <div className="text-[10px] text-muted-foreground">
                  Detected: <span className="capitalize">{layer.detectedRole}</span>
                </div>
              </div>

              <select
                value={currentRole}
                onChange={(e) => handleRoleChange(layer.name, e.target.value as LayerRoleOverride)}
                disabled={isReparsing}
                className="h-7 text-xs rounded border border-border bg-card px-2 py-0.5 text-foreground focus:outline-none focus:ring-1 focus:ring-primary font-medium"
              >
                {ROLE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          );
        })}
      </div>

      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={isReparsing}
        onClick={onReparse}
        className="w-full h-7 text-xs flex items-center justify-center gap-1.5 mt-1"
      >
        <RefreshCw className={`w-3 h-3 ${isReparsing ? 'animate-spin' : ''}`} />
        <span>{isReparsing ? 'Re-parsing geometry…' : 'Apply Layer Rules'}</span>
      </Button>
    </Card>
  );
}
