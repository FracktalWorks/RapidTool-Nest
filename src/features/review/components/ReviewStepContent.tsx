/**
 * Step 5 — Review Results Sidebar.
 * Displays overall nesting performance metrics, material utilization / yield %,
 * total cut length, sheets used, and an interactive per-part placement manifest.
 */
import { useMemo } from 'react';
import { Layers, Scissors, CheckCircle2, AlertTriangle, XCircle, Gauge, Download, Sparkles } from 'lucide-react';
import { Badge, Card, Button } from '@rapidtool/cad-ui';
import { writeRemnantDXF } from '@rapidtool/nest-core';
import type { RemnantRect } from '@rapidtool/nest-core';
import { downloadFile } from '@rapidtool/cad-core';
import { useNestStore } from '@/stores/nestStore';
import { useStockSheet, useStockState } from '@/hooks/useStockSheet';
import { useInspectStore } from '@/stores/inspectStore';
import { useRemnantStore } from '@/stores/remnantStore';
import { useProjectStore } from '@/stores/projectStore';
import { fileNameStem } from '@/utils/fileNameStem';
import { geometryCache } from '@/stores/geometryCache';
import { holesCache } from '@/stores/holesCache';
import { bendLinesCache } from '@/stores/bendLinesCache';
import { PartThumbnail } from '@/components/PartThumbnail';
import { calculateJobMetrics } from '@/utils/nestMetrics';
import { estimateRequiredSheets } from '@/utils/sheetCalculation';
import { useNest } from '@/features/nest/hooks/useNest';

export function ReviewStepContent() {
  const result = useNestStore((s) => s.result);
  // Kept from a run stopped while placing parts: the rest may still fit.
  const unfinished = useNestStore((s) => s.result !== null && s.resultUnfinished);
  const parts = useNestStore((s) => s.parts);
  const stock = useStockState();
  const isStrip = stock.stockMode === 'strip';
  // A strip is measured cut off at its used length (src/utils/stock.ts).
  const sheet = useStockSheet(isStrip ? (result?.sheets[0]?.placements ?? null) : null);
  const { generate, cancel } = useNest();
  // Store-global (src/stores/nestStore.ts), not this instance's own
  // `status` — a run started from the Nest step's or Viewport2D's own
  // `useNest()` instance wouldn't otherwise be reflected here.
  const isNestingGlobally = useNestStore((s) => s.isNesting);

  const estimatedSheets = useMemo(
    () => estimateRequiredSheets(parts, stock, result),
    [parts, stock, result],
  );

  const { hoveredPartId, selectedPartId, setHoveredPartId, setSelectedPartId } =
    useInspectStore();

  const saveRemnantItem = useRemnantStore((s) => s.saveRemnantItem);
  const remnantsOnShear = useRemnantStore((s) => s.remnantsOnShear);
  const setRemnantsOnShear = useRemnantStore((s) => s.setRemnantsOnShear);
  const fileStem = fileNameStem(useProjectStore((s) => s.name));

  const metrics = useMemo(
    () => calculateJobMetrics(result, sheet, remnantsOnShear),
    [result, sheet, remnantsOnShear],
  );

  const placedCountsByPartId = useMemo(() => {
    const counts = new Map<string, number>();
    if (result) {
      for (const s of result.sheets) {
        for (const p of s.placements) {
          counts.set(p.partId, (counts.get(p.partId) ?? 0) + 1);
        }
      }
    }
    return counts;
  }, [result]);

  const usableRemnants = useMemo(() => {
    if (!metrics) return [];
    return metrics.sheets
      .flatMap((s) =>
        [s.remnant?.primaryRemnant, s.remnant?.secondaryRemnant]
          .filter((piece): piece is RemnantRect => !!piece)
          .map((piece, i) => ({ sheetIndex: s.sheetIndex, piece, key: `${s.sheetIndex}-${i}` })),
      );
  }, [metrics]);

  const handleDownloadRemnant = (remnant: RemnantRect, sheetIdx: number) => {
    const dxf = writeRemnantDXF(remnant, sheet, sheetIdx);
    downloadFile(
      dxf,
      `${fileStem ? `${fileStem}-` : ''}sheet-${sheetIdx + 1}-remnant-${Math.round(remnant.width)}x${Math.round(remnant.height)}.dxf`,
      'application/dxf',
    );
    saveRemnantItem(remnant, sheet, sheetIdx);
  };

  if (!result) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center p-6 text-center text-sm text-muted-foreground">
        <Layers className="h-8 w-8 text-muted-foreground/40 mb-2" />
        <p>Run Nest in Step 4 to review results.</p>
      </div>
    );
  }

  if (result.failureReason) {
    return (
      <div className="p-4 space-y-3">
        <Card className="p-3.5 space-y-2 bg-destructive/5 border-destructive/30">
          <div className="flex items-center gap-2">
            <XCircle className="h-4 w-4 text-destructive" />
            <Badge variant="destructive">
              {result.failureReason === 'plate_too_small' ? 'Plate Too Small' : 'No Solution Found'}
            </Badge>
          </div>
          <p className="text-xs text-destructive leading-relaxed">
            {result.failureReason === 'plate_too_small'
              ? 'Configured sheet dimensions are smaller than the largest part. Please increase sheet size in Sheet Setup.'
              : 'Could not pack all requested parts within the configured sheet count. Increase sheet count or dimensions.'}
          </p>
          <div className="pt-1 text-xs text-muted-foreground font-mono">
            {result.placed} of {result.requested} parts placed
          </div>
        </Card>
      </div>
    );
  }

  const allPlaced = result.placed === result.requested;
  const yieldPct = metrics?.overallGrossYieldPct ?? 0;
  const usableYieldPct = metrics?.overallUsableYieldPct ?? 0;

  return (
    <div className="p-4 space-y-3.5">
      {/* Primary Nesting Status & Yield Card */}
      <Card
        className={`p-3.5 space-y-3 ${
          allPlaced
            ? 'bg-primary/5 border-primary/30'
            : 'bg-amber-500/5 border-amber-500/30'
        }`}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            {allPlaced ? (
              <CheckCircle2 className="h-4 w-4 text-primary" />
            ) : (
              <AlertTriangle className="h-4 w-4 text-amber-500" />
            )}
            <Badge variant={allPlaced ? 'default' : 'secondary'} className="text-xs">
              {allPlaced ? '100% Placed' : `${result.placed} / ${result.requested} Placed`}
            </Badge>
          </div>
          <span className="text-xs font-semibold text-muted-foreground" data-testid="stock-used">
            {isStrip
              ? `${sheet.width} mm of ${sheet.height} mm coil`
              : `${result.sheets.length} Sheet${result.sheets.length === 1 ? '' : 's'}`}
          </span>
        </div>

        {/* Material Yield Gauge Bar */}
        <div className="space-y-1.5 pt-1">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-foreground flex items-center gap-1">
              <Gauge className="h-3.5 w-3.5 text-primary" />
              Material Yield
            </span>
            <span className="font-mono text-sm font-bold text-foreground">
              {yieldPct.toFixed(1)}%
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-secondary">
            <div
              className={`h-full transition-all duration-500 ${
                yieldPct >= 70
                  ? 'bg-primary'
                  : yieldPct >= 45
                    ? 'bg-amber-500'
                    : 'bg-destructive'
              }`}
              style={{ width: `${Math.min(100, Math.max(0, yieldPct))}%` }}
            />
          </div>
          <div className="flex items-center justify-between text-[11px] text-muted-foreground">
            <span>Usable Area Yield: {usableYieldPct.toFixed(1)}%</span>
            <span>Scrap: {(100 - yieldPct).toFixed(1)}%</span>
          </div>
        </div>

        {!allPlaced && (
          <div className="pt-2 border-t border-amber-500/30">
            {isNestingGlobally ? (
              <Button
                size="sm"
                variant="outline"
                onClick={cancel}
                className="w-full text-xs gap-1.5 h-8 cursor-pointer"
              >
                Cancel Nesting
              </Button>
            ) : unfinished ? (
              <div className="space-y-2">
                <p className="text-[11px] text-muted-foreground">
                  Nesting was stopped while placing parts — the other {result.requested - result.placed} aren't placed yet.
                </p>
                <Button
                  size="sm"
                  onClick={() => generate()}
                  className="w-full text-xs gap-1.5 h-8 bg-primary text-primary-foreground hover:bg-primary/90 font-medium cursor-pointer"
                >
                  Nest Again
                </Button>
              </div>
            ) : isStrip ? (
              <p className="text-[11px] text-muted-foreground">
                The coil length available is too short — raise or remove the limit in Sheet Setup.
              </p>
            ) : (
              <Button
                size="sm"
                onClick={() => generate(estimatedSheets)}
                className="w-full text-xs gap-1.5 h-8 bg-primary text-primary-foreground hover:bg-primary/90 font-medium cursor-pointer"
                title={`Provision ${estimatedSheets} sheets and re-run nest`}
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>Auto-Add Sheets ({estimatedSheets} Total) & Re-Nest</span>
              </Button>
            )}
          </div>
        )}
      </Card>

      {/* Cutting Performance Stats */}
      <Card className="p-3 text-xs space-y-2">
        <span className="font-semibold text-foreground">Job Cutting Statistics</span>
        <div className="grid grid-cols-2 gap-2 pt-1">
          <div className="rounded-md bg-secondary/50 p-2">
            <span className="text-[11px] text-muted-foreground block">Net Parts Area</span>
            <span className="font-mono font-semibold text-foreground">
              {metrics ? (metrics.totalNetPlacedAreaMM2 / 1_000_000).toFixed(2) : 0} m²
            </span>
          </div>
          <div className="rounded-md bg-secondary/50 p-2">
            <span className="text-[11px] text-muted-foreground block flex items-center gap-1">
              <Scissors className="h-3 w-3" />
              Cut Length
            </span>
            <span className="font-mono font-semibold text-foreground">
              {metrics ? metrics.totalCutLengthM.toFixed(1) : 0} m
            </span>
          </div>
        </div>

        {metrics && metrics.totalCommonCutLengthM > 0 && (
          <div className="rounded-md bg-cyan-500/10 border border-cyan-500/30 p-2 space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-cyan-600 dark:text-cyan-400">
                Common-Line Shared Edges
              </span>
              <span className="text-[10px] font-mono font-semibold text-cyan-700 dark:text-cyan-300">
                -{metrics.overallCutSavingsPct.toFixed(1)}% cut travel
              </span>
            </div>
            <div className="text-[10px] text-muted-foreground">
              Shared seam: <span className="font-mono font-medium text-foreground">{metrics.totalCommonCutLengthM.toFixed(1)} m</span> saved · Net cut path:{' '}
              <span className="font-mono font-medium text-foreground">{metrics.effectiveCutLengthM.toFixed(1)} m</span>
            </div>
          </div>
        )}
      </Card>

      {/* Salvaged Sheet Remnants Card — shown with the shear setting on even when it leaves no piece, so it can be turned off again. */}
      {metrics && (usableRemnants.length > 0 || remnantsOnShear) && (
        <Card className="p-3 text-xs space-y-2.5 bg-amber-500/5 border-amber-500/30">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-foreground flex items-center gap-1.5">
              <Scissors className="h-3.5 w-3.5 text-amber-500" />
              Salvaged Offcut Remnants
            </span>
            {usableRemnants.length > 0 && (
              <Badge variant="outline" className="border-amber-500/40 text-amber-600 dark:text-amber-400 text-[10px]">
                +{metrics.overallRemnantPct.toFixed(0)}% Salvaged Stock
              </Badge>
            )}
          </div>

          {usableRemnants.length > 0 && (
            <p className="text-[11px] text-muted-foreground leading-tight">
              {remnantsOnShear
                ? 'Reusable offcut plates, freed with straight through-cuts for a shear.'
                : 'Reusable offcut plates, cut free on the machine, stepping down where the nest is lower.'}{' '}
              True scrap is reduced to only {metrics.overallNetScrapPct.toFixed(1)}%.
            </p>
          )}

          <label className="flex items-center gap-1.5 text-[11px] cursor-pointer font-medium text-foreground">
            <input
              type="checkbox"
              checked={remnantsOnShear}
              onChange={(e) => setRemnantsOnShear(e.target.checked)}
              className="accent-primary"
            />
            Remnants cut on a shear (straight through-cuts only)
          </label>

          {usableRemnants.length === 0 && (
            <p className="text-[11px] text-muted-foreground">No reusable offcut with straight through-cuts on this layout.</p>
          )}

          <div className="space-y-2 pt-0.5">
            {usableRemnants.map(({ sheetIndex, piece, key }) => (
              <div
                key={key}
                className="flex items-center justify-between p-2 rounded-md bg-background/80 border border-border"
              >
                <div>
                  <div className="font-medium text-foreground text-[11px]">
                    Sheet {sheetIndex + 1}: {Math.round(piece.width)} × {Math.round(piece.height)} mm
                  </div>
                  <div className="text-[10px] text-muted-foreground font-mono">
                    {(piece.areaMM2 / 1_000_000).toFixed(2)} m² usable stock
                  </div>
                </div>

                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 text-[11px] gap-1 px-2 border-amber-500/40 text-amber-600 dark:text-amber-400 hover:bg-amber-500/10 cursor-pointer"
                  onClick={() => handleDownloadRemnant(piece, sheetIndex)}
                  title="Export remnant sheet boundary as DXF"
                >
                  <Download className="h-3 w-3" />
                  <span>DXF</span>
                </Button>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* Per-Part Placement Manifest */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-xs font-semibold px-0.5 text-muted-foreground">
          <span>Part Manifest</span>
          <span>Placed / Qty</span>
        </div>

        <div className="space-y-1.5 max-h-[320px] overflow-y-auto pr-1">
          {parts.map((part) => {
            const placed = placedCountsByPartId.get(part.id) ?? 0;
            const isFullyPlaced = placed >= part.quantity;
            const outline = geometryCache.get(part.id) ?? [];
            const holes = holesCache.get(part.id);
            const bendLines = bendLinesCache.get(part.id);

            const isHovered = hoveredPartId === part.id;
            const isSelected = selectedPartId === part.id;

            return (
              <Card
                key={part.id}
                onPointerEnter={() => setHoveredPartId(part.id)}
                onPointerLeave={() => setHoveredPartId(null)}
                onClick={() => setSelectedPartId(part.id)}
                className={`p-2 flex items-center gap-2 text-xs cursor-pointer transition-all ${
                  isHovered || isSelected
                    ? 'ring-1 ring-primary bg-primary/10 border-primary'
                    : 'hover:bg-secondary/60'
                }`}
              >
                <PartThumbnail
                  outline={outline}
                  holes={holes}
                  bendLines={bendLines}
                  size={32}
                  className="shrink-0"
                />
                <div className="flex-1 min-w-0">
                  <p className="truncate font-medium text-foreground text-[11px]" title={part.sourceFileName}>
                    {part.sourceFileName}
                  </p>
                  <p className="text-[10px] text-muted-foreground font-mono">
                    {part.bbox.width.toFixed(0)} × {part.bbox.height.toFixed(0)} mm
                  </p>
                </div>
                <Badge
                  variant={isFullyPlaced ? 'outline' : 'secondary'}
                  className={`text-[10px] font-mono tabular-nums shrink-0 ${
                    !isFullyPlaced ? 'border-amber-500/40 text-amber-600 dark:text-amber-400' : ''
                  }`}
                >
                  {placed} / {part.quantity}
                </Badge>
              </Card>
            );
          })}
        </div>
      </div>
    </div>
  );
}
