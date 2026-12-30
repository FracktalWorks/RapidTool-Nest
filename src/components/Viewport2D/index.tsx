/**
 * Viewport2D — flat sheet-layout viewer (docs/PRD.md §7 step 5). Always
 * mounted as the main content area (src/layout/AppShell.tsx), independent of
 * the active workflow step: shows the empty sheet before a nest run, and the
 * real placed layout after one. Renders each placement with nest-core's own
 * `translate(rotate(outline, rotationDeg), x, y)` — the Placement contract
 * documented in packages/nest-core/src/algorithms/nestBLF.ts — so this stays
 * in lockstep with whatever produced the NestResult.
 *
 * Promote to cad-ui only once a second RapidTool product wants a 2D layout
 * viewer too (packages/cad-ui/CLAUDE.md).
 */
import { useMemo, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  ZoomIn,
  ZoomOut,
  Maximize,
  Gauge,
  Scissors,
  Share2,
  AlertTriangle,
  Sparkles,
  Plus,
  Loader2,
} from 'lucide-react';
import { useWorkflowStore, selectActiveStep, Button } from '@rapidtool/cad-ui';
import { useNestStore } from '@/stores/nestStore';
import { useStockSheet, useStockState } from '@/hooks/useStockSheet';
import { nestSheetConfig, usableStockArea } from '@/utils/stock';
import { useInspectStore } from '@/stores/inspectStore';
import { useRemnantStore } from '@/stores/remnantStore';
import { geometryCache } from '@/stores/geometryCache';
import { holesCache } from '@/stores/holesCache';
import { bendLinesCache } from '@/stores/bendLinesCache';
import { ImportThumbnailGrid } from '@/features/import/components/ImportThumbnailGrid';
import { QuantitiesWorkspace } from '@/features/quantities/components/QuantitiesWorkspace';
import { calculateSheetMetrics, isMostlyRemnantSheet } from '@/utils/nestMetrics';
import { estimateRequiredSheets } from '@/utils/sheetCalculation';
import { partTooBigForSheet } from '@/utils/sheetFit';
import { nestUnits } from '@/utils/nestUnits';
import { useNest } from '@/features/nest/hooks/useNest';
import { useSvgPanZoom } from './useSvgPanZoom';
import { usePreviewNest } from './usePreviewNest';
import { PlacedPart } from './PlacedPart';

const CHART_COLOR_COUNT = 8;

export function Viewport2D() {
  const activeStep = useWorkflowStore(selectActiveStep);
  const parts = useNestStore((s) => s.parts);
  const result = useNestStore((s) => s.result);
  // The first pass's layout so far: it hadn't ended, so the parts missing from it may still fit.
  const unfinished = useNestStore((s) => s.result !== null && s.resultUnfinished);
  const stock = useStockState();
  const isStrip = stock.stockMode === 'strip';
  const [requestedSheetIndex, setRequestedSheetIndex] = useState(0);
  const { generate, cancel } = useNest();
  // Store-global flag (src/stores/nestStore.ts) — true for the duration of
  // ANY real nest run, including ones started from the Nest step's or
  // Review step's own separate `useNest()` instances, not just the one
  // `generate()` above belongs to: a per-instance status can't see those,
  // and both the preview-pause check and the buttons below need to.
  const isNestingGlobally = useNestStore((s) => s.isNesting);

  const { hoveredPartId, selectedPartId, setHoveredPartId, setSelectedPartId } =
    useInspectStore();

  const sheetsCount = result?.sheets.length ?? 0;
  const sheetIndex = Math.min(requestedSheetIndex, Math.max(0, sheetsCount - 1));
  const currentSheet = result?.sheets[sheetIndex] ?? null;
  const squeezeAxis = result?.squeezeAxis;

  // Selector, not a whole-store subscription — `useRemnantStore` also holds
  // `savedRemnants` (unused here), which changes independently of overlay
  // visibility and would otherwise re-render this whole (heavy) viewport on
  // every remnant save/remove.
  const showRemnantOverlay = useRemnantStore((s) => s.showRemnantOverlay);
  const setShowRemnantOverlay = useRemnantStore((s) => s.setShowRemnantOverlay);
  const remnantsOnShear = useRemnantStore((s) => s.remnantsOnShear);
  const [showCommonCutOverlay, setShowCommonCutOverlay] = useState(true);

  const previewEnabled =
    !result &&
    parts.length > 0 &&
    activeStep !== 'import' &&
    activeStep !== 'quantities' &&
    !isNestingGlobally;
  const nestSheet = useMemo(() => nestSheetConfig(stock), [stock]);
  const { placements: previewPlacements, isComputing: isPreviewComputing } = usePreviewNest(parts, nestSheet, previewEnabled, isStrip);
  const displayPlacements = currentSheet?.placements ?? previewPlacements;
  const isPreview = previewEnabled;
  // A strip is drawn cut off where the layout shown ends (src/utils/stock.ts).
  const sheet = useStockSheet(isStrip ? displayPlacements : null);
  const { containerRef, viewBox, isPanning, fit, zoomIn, zoomOut, handlers } = useSvgPanZoom(
    Math.max(sheet.width, 1),
    Math.max(sheet.height, 1),
  );

  const currentSheetMetrics = useMemo(
    () => (currentSheet ? calculateSheetMetrics(currentSheet, sheetIndex, sheet, squeezeAxis, remnantsOnShear) : null),
    [currentSheet, sheetIndex, sheet, squeezeAxis, remnantsOnShear],
  );

  const requestedParts = useMemo(() => parts.filter((p) => p.quantity > 0), [parts]);
  // The preview always shows exactly 1 of each shape (see `usePreviewNest.ts`'s
  // own comment — it forces `quantity: 1` for speed), so `requestedParts.length`
  // alone reads as "this many parts total," which is wrong whenever any part's
  // real quantity is > 1. This total is only for the preview's own label.
  const totalRequestedInstances = useMemo(() => requestedParts.reduce((sum, p) => sum + p.quantity, 0), [requestedParts]);
  const largestFits = useMemo(() => {
    const usable = usableStockArea(stock);
    return !partTooBigForSheet(nestUnits(requestedParts), usable.width, usable.height);
  }, [requestedParts, stock]);

  // Stable color per part across renders/sheets, keyed by import order.
  const chartColorByPartId = useMemo(() => {
    const map = new Map<string, number>();
    parts.forEach((p, i) => map.set(p.id, (i % CHART_COLOR_COUNT) + 1));
    return map;
  }, [parts]);

  const placedCountByPartId = useMemo(() => {
    const counts = new Map<string, number>();
    if (result) {
      for (const s of result.sheets) {
        for (const placement of s.placements) {
          counts.set(placement.partId, (counts.get(placement.partId) ?? 0) + 1);
        }
      }
    }
    return counts;
  }, [result]);

  const unplacedParts = useMemo(
    () =>
      result
        ? parts
            .map((p) => ({ part: p, unplaced: p.quantity - (placedCountByPartId.get(p.id) ?? 0) }))
            .filter((entry) => entry.unplaced > 0)
        : [],
    [result, parts, placedCountByPartId],
  );

  const totalUnplacedCount = useMemo(
    () => unplacedParts.reduce((sum, item) => sum + item.unplaced, 0),
    [unplacedParts],
  );

  const estimatedNeededSheets = useMemo(
    () => estimateRequiredSheets(parts, stock, result),
    [parts, stock, result],
  );

  const activeInspectedPart = useMemo(() => {
    const targetId = hoveredPartId ?? selectedPartId;
    if (!targetId) return null;
    return parts.find((p) => p.id === targetId) ?? null;
  }, [hoveredPartId, selectedPartId, parts]);

  if (activeStep === 'import') {
    return <ImportThumbnailGrid />;
  }

  if (activeStep === 'quantities') {
    return <QuantitiesWorkspace />;
  }

  const sheetRemnant = currentSheetMetrics?.remnant;
  const copyIndex = new Map<string, number>();

  return (
    <div
      className="w-full h-full flex flex-col bg-secondary/30"
      onClick={() => setSelectedPartId(null)}
    >
      {/* Top Header Bar */}
      <div className="flex items-center justify-between gap-3 px-4 py-2 border-b border-border bg-card/60 text-xs">
        <div className="flex items-center gap-2 text-muted-foreground">
          <span>
            {parts.length} part{parts.length === 1 ? '' : 's'} imported ·{' '}
            {isStrip
              ? `strip ${sheet.height} mm wide · ${displayPlacements.length > 0 ? `${sheet.width} mm of coil ${result ? 'used' : 'in preview'}` : 'open length'}`
              : `sheet ${sheet.width}×${sheet.height} mm`}
          </span>
          {sheet.borderGap > 0 && (
            <span className="text-[11px] text-muted-foreground/80">
              ({sheet.borderGap}mm border margin)
            </span>
          )}
        </div>

        {/* Shown regardless of `isPreview`/`result` — a run started from
            THIS banner's own "Run Nest"/"Auto-Add Sheets" buttons below
            hides those blocks entirely while running (isPreview goes
            false, and the unplaced-parts banner swaps its buttons out),
            so without this the header would otherwise show nothing at all
            for the whole run. cancel() stops whichever `useNest()`
            instance actually owns the run (useNest.ts). */}
        {isNestingGlobally && (
          <div className="flex items-center gap-2 rounded-md border border-primary/30 bg-primary/10 px-2.5 py-0.5 text-primary font-medium">
            <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
            <span>Nesting…</span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={(e) => {
                e.stopPropagation();
                cancel();
              }}
              className="h-6 text-[11px] gap-1 px-2.5 cursor-pointer"
            >
              Cancel
            </Button>
          </div>
        )}

        {isPreview && (
          <div className="flex items-center gap-2">
            {!largestFits && (
              <span className="text-destructive font-medium flex items-center gap-1">
                <AlertTriangle className="h-3.5 w-3.5 text-destructive" />
                Part exceeds sheet size — see Sheet Setup
              </span>
            )}
            <div className="flex items-center gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-0.5 text-amber-700 dark:text-amber-400 font-medium">
              {isPreviewComputing ? (
                <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
              ) : (
                <Sparkles className="h-3 w-3 shrink-0" />
              )}
              <span>
                {isPreviewComputing
                  ? `Computing preview… (1 of each shape — ${requestedParts.length} distinct)`
                  : `Pre-Nest Preview — 1 of each shape shown (${requestedParts.length} distinct, ${totalRequestedInstances} total once nested)`}
              </span>
              <span className="text-[10px] text-muted-foreground font-normal hidden md:inline">
                · Advance to Step 4 to nest full quantities
              </span>
            </div>
            <Button
              type="button"
              size="sm"
              disabled={isNestingGlobally}
              onClick={(e) => {
                e.stopPropagation();
                generate();
              }}
              className="h-6 text-[11px] gap-1 px-2.5 bg-primary text-primary-foreground hover:bg-primary/90 font-medium cursor-pointer"
              title="Run production nest with full quantities now"
            >
              <span>Run Nest</span>
            </Button>
          </div>
        )}

        {result && (
          <div className="flex items-center gap-2.5">
            {/* Sheet Yield Badge */}
            {currentSheetMetrics && (
              <div className="flex items-center gap-1.5 rounded-md border border-primary/30 bg-primary/10 px-2 py-0.5">
                <Gauge className="h-3 w-3 text-primary" />
                <span
                  className="font-semibold text-primary"
                  title="Part area over the used strip (used length × sheet width)"
                >
                  Efficiency: {currentSheetMetrics.usedLengthEfficiencyPct.toFixed(1)}%
                </span>
                <span className="text-[10px] text-muted-foreground tabular-nums">
                  {(currentSheetMetrics.usedLengthMM / 1000).toFixed(2)} m used
                </span>
                <span
                  className="text-[10px] text-muted-foreground tabular-nums"
                  title="Part area over the whole stock sheet, remnant included"
                >
                  · Stock yield {currentSheetMetrics.grossYieldPct.toFixed(1)}%
                </span>
                <span className="text-[10px] text-muted-foreground tabular-nums">
                  ({currentSheetMetrics.totalCutLengthM.toFixed(1)}m cut)
                </span>
              </div>
            )}

            {/* Remnant Offcut Toggle Button */}
            {sheetRemnant?.isUsable && sheetRemnant.primaryRemnant && (
              <button
                type="button"
                onClick={() => setShowRemnantOverlay(!showRemnantOverlay)}
                className={`flex items-center gap-1 px-2 py-0.5 rounded-md border text-xs cursor-pointer transition-colors ${
                  showRemnantOverlay
                    ? 'bg-amber-500/15 border-amber-500/40 text-amber-600 dark:text-amber-400 font-semibold'
                    : 'border-border bg-card/60 text-muted-foreground hover:bg-secondary'
                }`}
                title="Toggle display of salvageable offcut / remnant stock"
              >
                <Scissors className="h-3 w-3 text-amber-500" />
                <span>
                  Remnant: {Math.round(sheetRemnant.primaryRemnant.width)}×{Math.round(sheetRemnant.primaryRemnant.height)}
                  {sheetRemnant.secondaryRemnant && ` + ${Math.round(sheetRemnant.secondaryRemnant.width)}×${Math.round(sheetRemnant.secondaryRemnant.height)}`}mm
                </span>
                <span className="text-[10px] opacity-80 tabular-nums">
                  (+{sheetRemnant.remnantPercentage.toFixed(0)}% stock)
                </span>
              </button>
            )}

            {/* Common Cuts Highlight Toggle */}
            {currentSheetMetrics && currentSheetMetrics.commonCuts.length > 0 && (
              <button
                type="button"
                onClick={() => setShowCommonCutOverlay(!showCommonCutOverlay)}
                className={`flex items-center gap-1 px-2 py-0.5 rounded-md border text-xs cursor-pointer transition-colors ${
                  showCommonCutOverlay
                    ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-600 dark:text-cyan-400 font-semibold'
                    : 'border-border bg-card/60 text-muted-foreground hover:bg-secondary'
                }`}
                title="Toggle display of shared common-cut lines"
              >
                <Share2 className="h-3 w-3 text-cyan-500" />
                <span>
                  Common Cuts: {currentSheetMetrics.commonCuts.length}
                </span>
                <span className="text-[10px] opacity-80 tabular-nums">
                  (-{currentSheetMetrics.commonCutLengthM.toFixed(1)}m)
                </span>
              </button>
            )}

            <span className={result.failureReason ? 'text-destructive font-medium' : 'text-foreground font-medium'}>
              {result.failureReason === 'plate_too_small'
                ? 'Plate too small'
                : result.failureReason === 'no_solution'
                  ? 'No solution found'
                  : result.placed === result.requested
                    ? 'All parts placed'
                    : `${result.placed} of ${result.requested} placed${unfinished && isNestingGlobally ? ' so far' : ''}`}
            </span>

            {sheetsCount > 1 && (
              <div className="flex items-center gap-1 border-l border-border pl-2">
                <button
                  type="button"
                  aria-label="Previous sheet"
                  disabled={sheetIndex === 0}
                  onClick={(e) => {
                    e.stopPropagation();
                    setRequestedSheetIndex((i) => Math.max(0, i - 1));
                  }}
                  className="p-0.5 rounded disabled:opacity-30 hover:bg-secondary cursor-pointer"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="text-muted-foreground tabular-nums font-mono text-[11px]">
                  Sheet {sheetIndex + 1} / {sheetsCount}
                  {currentSheetMetrics && isMostlyRemnantSheet(currentSheetMetrics.grossYieldPct) && (
                    <span className="ml-1 text-amber-600 dark:text-amber-400 font-sans font-semibold">— Remnant</span>
                  )}
                </span>
                <button
                  type="button"
                  aria-label="Next sheet"
                  disabled={sheetIndex === sheetsCount - 1}
                  onClick={(e) => {
                    e.stopPropagation();
                    setRequestedSheetIndex((i) => Math.min(sheetsCount - 1, i + 1));
                  }}
                  className="p-0.5 rounded disabled:opacity-30 hover:bg-secondary cursor-pointer"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Main SVG Viewport */}
      <div
        ref={containerRef}
        className={`flex-1 min-h-0 p-6 relative select-none overflow-hidden touch-none ${
          isPanning ? 'cursor-grabbing' : 'cursor-grab'
        }`}
        {...handlers}
      >
        {/* On-screen Zoom & Fit Controls */}
        <div
          className="absolute top-3 right-3 z-10 flex flex-col rounded-md border border-border bg-card/90 shadow-sm overflow-hidden pointer-events-auto"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            aria-label="Zoom in"
            onClick={(e) => {
              e.stopPropagation();
              zoomIn();
            }}
            className="p-1.5 hover:bg-secondary border-b border-border cursor-pointer"
          >
            <ZoomIn className="w-4 h-4" />
          </button>
          <button
            type="button"
            aria-label="Zoom out"
            onClick={(e) => {
              e.stopPropagation();
              zoomOut();
            }}
            className="p-1.5 hover:bg-secondary border-b border-border cursor-pointer"
          >
            <ZoomOut className="w-4 h-4" />
          </button>
          <button
            type="button"
            aria-label="Fit to sheet"
            onClick={(e) => {
              e.stopPropagation();
              fit();
            }}
            className="p-1.5 hover:bg-secondary cursor-pointer"
          >
            <Maximize className="w-4 h-4" />
          </button>
        </div>

        {/* Hover / Click Part Inspector Floating Badge */}
        {activeInspectedPart && (
          <div className="absolute bottom-3 left-3 z-10 rounded-md border border-border bg-card/95 px-3 py-2 text-xs shadow-md backdrop-blur-sm pointer-events-none">
            <p className="font-semibold text-foreground truncate max-w-[220px]">
              {activeInspectedPart.sourceFileName}
            </p>
            <p className="text-muted-foreground font-mono mt-0.5">
              {activeInspectedPart.bbox.width.toFixed(1)} × {activeInspectedPart.bbox.height.toFixed(1)} mm
            </p>
            {result && (
              <p className="text-primary font-medium mt-0.5">
                {placedCountByPartId.get(activeInspectedPart.id) ?? 0} of {activeInspectedPart.quantity} placed
              </p>
            )}
          </div>
        )}

        <svg
          viewBox={`${viewBox.x} ${viewBox.y} ${viewBox.w} ${viewBox.h}`}
          preserveAspectRatio="xMidYMid meet"
          className="w-full h-full pointer-events-none"
        >
          {/* Flip Y: domain is bottom-left-origin/Y-up (root CLAUDE.md), SVG is top-left/Y-down. */}
          <g transform={`matrix(1,0,0,-1,0,${sheet.height})`}>
            {/* Sheet Background & Outer Border */}
            <rect
              x={0}
              y={0}
              width={sheet.width}
              height={sheet.height}
              fill="hsl(var(--card))"
              stroke="hsl(var(--border))"
              strokeWidth={2}
              vectorEffect="non-scaling-stroke"
            />
            {/* Border Gap (Margin) Inset Guide */}
            {sheet.borderGap > 0 && (
              <rect
                x={sheet.borderGap}
                y={sheet.borderGap}
                width={Math.max(0, sheet.width - 2 * sheet.borderGap)}
                height={Math.max(0, sheet.height - 2 * sheet.borderGap)}
                fill="none"
                stroke="hsl(var(--muted-foreground))"
                strokeWidth={1}
                strokeDasharray="6 4"
                vectorEffect="non-scaling-stroke"
                pointerEvents="none"
              />
            )}
            {/* Reusable Remnant / Offcut Overlay */}
            {result && showRemnantOverlay && sheetRemnant?.isUsable && (
              <g pointerEvents="none">
                {sheetRemnant.primaryRemnant && (
                  <rect
                    x={sheetRemnant.primaryRemnant.x}
                    y={sheetRemnant.primaryRemnant.y}
                    width={sheetRemnant.primaryRemnant.width}
                    height={sheetRemnant.primaryRemnant.height}
                    fill="rgba(100, 116, 139, 0.45)"
                    stroke="rgba(71, 85, 105, 0.9)"
                    strokeWidth={2}
                    vectorEffect="non-scaling-stroke"
                  />
                )}
                {sheetRemnant.secondaryRemnant && (
                  <rect
                    x={sheetRemnant.secondaryRemnant.x}
                    y={sheetRemnant.secondaryRemnant.y}
                    width={sheetRemnant.secondaryRemnant.width}
                    height={sheetRemnant.secondaryRemnant.height}
                    fill="rgba(100, 116, 139, 0.35)"
                    stroke="rgba(71, 85, 105, 0.7)"
                    strokeWidth={2}
                    vectorEffect="non-scaling-stroke"
                  />
                )}
                {sheetRemnant.cuts.map((cut, i) => (
                  <line
                    key={i}
                    x1={cut.x1}
                    y1={cut.y1}
                    x2={cut.x2}
                    y2={cut.y2}
                    stroke="rgba(239, 68, 68, 0.85)"
                    strokeWidth={2}
                    strokeDasharray="5 3"
                    vectorEffect="non-scaling-stroke"
                  />
                ))}
              </g>
            )}
            {/* Placed Parts */}
            {displayPlacements.map((placement) => {
              const outline = geometryCache.get(placement.partId);
              if (!outline) return null;
              // Keyed by which copy of its part this is, not by array position: the
              // next layout reorders placements, and this key keeps each copy's SVG
              // element (and its long path data) in place, so only its transform changes.
              const copy = copyIndex.get(placement.partId) ?? 0;
              copyIndex.set(placement.partId, copy + 1);
              // No `?? []` fallback here — an allocated empty-array literal would be a
              // new reference every render, defeating PlacedPart's React.memo below.
              const holes = holesCache.get(placement.partId);
              const bendLines = bendLinesCache.get(placement.partId);
              const colorSlot = chartColorByPartId.get(placement.partId) ?? 1;

              const isTargeted =
                hoveredPartId === placement.partId || selectedPartId === placement.partId;
              const hasActiveTarget = hoveredPartId !== null || selectedPartId !== null;
              const opacity = isTargeted
                ? 0.9
                : hasActiveTarget
                  ? 0.2
                  : isPreview
                    ? 0.25
                    : 0.6;
              const strokeWidth = isTargeted ? 2.5 : 1.5;

              return (
                <PlacedPart
                  key={`${placement.partId}-${copy}`}
                  placement={placement}
                  outline={outline}
                  holes={holes}
                  bendLines={bendLines}
                  colorSlot={colorSlot}
                  isTargeted={isTargeted}
                  opacity={opacity}
                  strokeWidth={strokeWidth}
                  isPreview={isPreview}
                  onHover={setHoveredPartId}
                  onSelect={setSelectedPartId}
                />
              );
            })}

            {/* Common Cut Shared Seams Overlay */}
            {result && showCommonCutOverlay && currentSheetMetrics?.commonCuts && currentSheetMetrics.commonCuts.length > 0 && (
              <g pointerEvents="none">
                {currentSheetMetrics.commonCuts.map((cut, idx) => (
                  <line
                    key={idx}
                    x1={cut.start.x}
                    y1={cut.start.y}
                    x2={cut.end.x}
                    y2={cut.end.y}
                    stroke="#06b6d4"
                    strokeWidth={2.5}
                    strokeLinecap="round"
                    vectorEffect="non-scaling-stroke"
                  />
                ))}
              </g>
            )}
          </g>
        </svg>
      </div>

      {/* Bottom Interactive Legend */}
      {parts.length > 0 && (
        <div className="border-t border-border bg-card/60 px-4 py-2 flex items-center gap-2 overflow-x-auto">
          {parts.map((part) => {
            const colorSlot = chartColorByPartId.get(part.id) ?? 1;
            const placedCount = placedCountByPartId.get(part.id) ?? 0;
            const isTargeted =
              hoveredPartId === part.id || selectedPartId === part.id;

            return (
              <button
                type="button"
                key={part.id}
                onPointerEnter={() => setHoveredPartId(part.id)}
                onPointerLeave={() => setHoveredPartId(null)}
                onClick={(e) => {
                  e.stopPropagation();
                  setSelectedPartId(part.id);
                }}
                className={`flex items-center gap-1.5 shrink-0 text-xs px-2 py-1 rounded transition-colors cursor-pointer select-none ${
                  isTargeted
                    ? 'bg-primary/20 ring-1 ring-primary'
                    : 'hover:bg-secondary/80'
                }`}
              >
                <span
                  className="w-2.5 h-2.5 rounded-sm shrink-0"
                  style={{ backgroundColor: `var(--chart-${colorSlot})` }}
                />
                <span className="text-foreground font-medium truncate max-w-[120px]" title={part.sourceFileName}>
                  {part.sourceFileName}
                </span>
                <span className="text-muted-foreground whitespace-nowrap font-mono tabular-nums text-[11px]">
                  {part.bbox.width.toFixed(0)}×{part.bbox.height.toFixed(0)}mm
                  {result ? ` (${placedCount}/${part.quantity})` : ` ×${part.quantity}`}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Unplaced Parts Actionable Banner */}
      {unplacedParts.length > 0 && (
        <div className="border-t border-amber-500/30 bg-amber-500/10 dark:bg-amber-950/40 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="h-4 w-4 text-amber-500 shrink-0" />
            <div className="min-w-0">
              <span className="font-semibold text-amber-700 dark:text-amber-400">
                {totalUnplacedCount} of {result ? result.requested : parts.reduce((s, p) => s + p.quantity, 0)} parts {unfinished ? (isNestingGlobally ? 'still to place' : 'not placed yet') : 'unplaced'}
              </span>
              {!unfinished && (
                <span className="text-[11px] text-muted-foreground ml-2 hidden sm:inline">
                  ({unplacedParts.map(({ part, unplaced }) => `${unplaced}× ${part.sourceFileName}`).join(', ')})
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isNestingGlobally ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={(e) => {
                  e.stopPropagation();
                  cancel();
                }}
                className="h-7 text-xs gap-1.5 px-3 cursor-pointer"
              >
                Cancel Nesting
              </Button>
            ) : unfinished ? (
              <Button
                type="button"
                size="sm"
                onClick={(e) => {
                  e.stopPropagation();
                  generate();
                }}
                className="h-7 text-xs gap-1.5 px-3 bg-primary text-primary-foreground hover:bg-primary/90 font-medium cursor-pointer"
              >
                Nest Again
              </Button>
            ) : isStrip ? (
              <span className="text-[11px] text-muted-foreground">Raise or remove the coil length limit in Sheet Setup</span>
            ) : (
              <>
                <Button
                  type="button"
                  size="sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    generate(estimatedNeededSheets);
                  }}
                  className="h-7 text-xs gap-1.5 px-3 bg-primary text-primary-foreground hover:bg-primary/90 font-medium cursor-pointer"
                  title={`Provision ${estimatedNeededSheets} sheets and re-run nest`}
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>Auto-Add Sheets ({estimatedNeededSheets} Total) & Re-Nest</span>
                </Button>

                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    generate(sheet.sheetCount + 1);
                  }}
                  className="h-7 text-xs gap-1 px-2 border-border hover:bg-secondary cursor-pointer"
                  title="Add 1 sheet and re-run nest"
                >
                  <Plus className="h-3 w-3" />
                  <span>+1 Sheet</span>
                </Button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
