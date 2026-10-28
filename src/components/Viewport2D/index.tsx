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
import { useShallow } from 'zustand/react/shallow';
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
} from 'lucide-react';
import { useWorkflowStore, selectActiveStep, Button } from '@rapidtool/cad-ui';
import { boundingBoxMin, centroid, rotateAbout, translate, nestBLF } from '@rapidtool/nest-core';
import type { Part, Placement, Point, Polygon, SheetConfig } from '@rapidtool/nest-core';
import { useNestStore } from '@/stores/nestStore';
import type { PartMeta } from '@/stores/nestStore';
import { useSheetStore } from '@/stores/sheetStore';
import { useInspectStore } from '@/stores/inspectStore';
import { useRemnantStore } from '@/stores/remnantStore';
import { geometryCache } from '@/stores/geometryCache';
import { holesCache } from '@/stores/holesCache';
import { bendLinesCache } from '@/stores/bendLinesCache';
import { ImportThumbnailGrid } from '@/features/import/components/ImportThumbnailGrid';
import { QuantitiesWorkspace } from '@/features/quantities/components/QuantitiesWorkspace';
import { calculateSheetMetrics } from '@/utils/nestMetrics';
import { estimateRequiredSheets } from '@/utils/sheetCalculation';
import { fitsSheetInSomeRotation, largestByMaxDimension } from '@/utils/sheetFit';
import { useNest } from '@/features/nest/hooks/useNest';
import { useSvgPanZoom } from './useSvgPanZoom';

const CHART_COLOR_COUNT = 8;

function ringToPathD(ring: Polygon): string {
  if (ring.length === 0) return '';
  const [first, ...rest] = ring;
  return `M ${first.x},${first.y} ${rest.map((p) => `L ${p.x},${p.y}`).join(' ')} Z`;
}

/**
 * Outline + any holes, both transformed identically, as one evenodd-fill
 * path — real cutouts, not a solid shape. Holes must rotate about the
 * *outline's* centroid, not their own — a hole is usually off-center
 * within its part (a bolt hole near one corner, say), and `rotate()`
 * derives its pivot from whatever points it's given, so rotating a hole
 * standalone would pivot it around its own small centroid instead of the
 * part's actual rotation center, landing it far from where the part's own
 * rotation actually puts it. `rotateAbout` with an explicit shared pivot
 * (the outline's own centroid) is what makes holes and bend lines rotate
 * in lockstep with the outline instead of independently drifting.
 */
function placementToPathD(outline: Polygon, holes: Polygon[], placement: Placement): string {
  const pivot = centroid(outline);
  const placedOutline = translate(rotateAbout(outline, placement.rotationDeg, pivot), placement.x, placement.y);
  const placedHoles = holes.map((h) => translate(rotateAbout(h, placement.rotationDeg, pivot), placement.x, placement.y));
  return [ringToPathD(placedOutline), ...placedHoles.map(ringToPathD)].join(' ');
}

/** Same shared-pivot requirement as holes above — a bend line's two endpoints must rotate about the outline's centroid, not their own midpoint. */
function placementToBendLines(
  bendLines: { start: Point; end: Point }[],
  outline: Polygon,
  placement: Placement,
): { start: Point; end: Point }[] {
  const pivot = centroid(outline);
  return bendLines.map((line) => {
    const rotated = rotateAbout([line.start, line.end], placement.rotationDeg, pivot);
    const [start, end] = translate(rotated, placement.x, placement.y);
    return { start, end };
  });
}

/**
 * Renders an optimized pre-nest layout of all imported parts on the sheet.
 * Uses nestBLF with quantity: 1 per distinct part, respecting part rotation
 * and sheet margins, with gravity compaction so all available sheet space
 * (including empty right-side and interior gaps) is tightly utilized.
 */
function buildPreviewPlacements(
  parts: PartMeta[],
  sheetWidth: number,
  sheetHeight: number,
  spacing: number,
  borderGap: number,
  bendClearance?: number,
): Placement[] {
  if (parts.length === 0) return [];

  const previewParts: Part[] = [];
  for (const part of parts) {
    const outline = geometryCache.get(part.id);
    if (!outline || outline.length === 0) continue;
    previewParts.push({
      id: part.id,
      sourceFileName: part.sourceFileName,
      outline,
      holes: holesCache.get(part.id),
      bendLines: bendLinesCache.get(part.id),
      bbox: part.bbox,
      quantity: 1,
      rotationAllowed: part.rotationAllowed,
    });
  }

  const sheetConfig: SheetConfig = {
    width: sheetWidth,
    height: sheetHeight,
    spacing: Math.max(spacing, 1),
    borderGap: Math.max(borderGap, 0),
    sheetCount: 1,
    bendClearance,
  };

  try {
    const res = nestBLF(previewParts, sheetConfig);
    if (res.sheets.length > 0 && res.sheets[0].placements.length > 0) {
      return res.sheets[0].placements;
    }
  } catch (err) {
    console.warn('Preview nestBLF error, falling back:', err);
  }

  return [];
}

export function Viewport2D() {
  const activeStep = useWorkflowStore(selectActiveStep);
  const parts = useNestStore((s) => s.parts);
  const result = useNestStore((s) => s.result);
  const sheet = useSheetStore(
    useShallow((s) => ({
      width: s.width,
      height: s.height,
      spacing: s.spacing,
      borderGap: s.borderGap,
      sheetCount: s.sheetCount,
      bendClearance: s.bendClearance,
    })),
  );
  const [requestedSheetIndex, setRequestedSheetIndex] = useState(0);
  const { containerRef, viewBox, isPanning, fit, zoomIn, zoomOut, handlers } = useSvgPanZoom(
    Math.max(sheet.width, 1),
    Math.max(sheet.height, 1),
  );
  const { generate, status: nestStatus } = useNest();

  const { hoveredPartId, selectedPartId, setHoveredPartId, setSelectedPartId } =
    useInspectStore();

  const sheetsCount = result?.sheets.length ?? 0;
  const sheetIndex = Math.min(requestedSheetIndex, Math.max(0, sheetsCount - 1));
  const currentSheet = result?.sheets[sheetIndex] ?? null;

  const currentSheetMetrics = useMemo(() => {
    if (!currentSheet) return null;
    return calculateSheetMetrics(currentSheet, sheetIndex, {
      width: sheet.width,
      height: sheet.height,
      spacing: sheet.spacing,
      borderGap: sheet.borderGap,
      sheetCount: sheet.sheetCount ?? 1,
    });
  }, [currentSheet, sheetIndex, sheet]);

  const { showRemnantOverlay, setShowRemnantOverlay } = useRemnantStore();
  const [showCommonCutOverlay, setShowCommonCutOverlay] = useState(true);

  const previewPlacements = useMemo(
    () =>
      result || parts.length === 0
        ? null
        : buildPreviewPlacements(
            parts,
            sheet.width,
            sheet.height,
            sheet.spacing,
            sheet.borderGap,
            sheet.bendClearance,
          ),
    [result, parts, sheet.width, sheet.height, sheet.spacing, sheet.borderGap, sheet.bendClearance],
  );
  const displayPlacements = currentSheet?.placements ?? previewPlacements ?? [];
  const isPreview = !result && previewPlacements !== null;

  const requestedParts = useMemo(() => parts.filter((p) => p.quantity > 0), [parts]);
  const largestPart = useMemo(() => largestByMaxDimension(requestedParts), [requestedParts]);
  const usableWidth = Math.max(0, sheet.width - 2 * sheet.borderGap);
  const usableHeight = Math.max(0, sheet.height - 2 * sheet.borderGap);
  const largestFits = useMemo(() => {
    if (!largestPart) return true;
    return fitsSheetInSomeRotation(largestPart.bbox, usableWidth, usableHeight);
  }, [largestPart, usableWidth, usableHeight]);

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
    () => estimateRequiredSheets(parts, sheet, result),
    [parts, sheet, result],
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

  return (
    <div
      className="w-full h-full flex flex-col bg-secondary/30"
      onClick={() => setSelectedPartId(null)}
    >
      {/* Top Header Bar */}
      <div className="flex items-center justify-between gap-3 px-4 py-2 border-b border-border bg-card/60 text-xs">
        <div className="flex items-center gap-2 text-muted-foreground">
          <span>
            {parts.length} part{parts.length === 1 ? '' : 's'} imported · sheet {sheet.width}×{sheet.height} mm
          </span>
          {sheet.borderGap > 0 && (
            <span className="text-[11px] text-muted-foreground/80">
              ({sheet.borderGap}mm border margin)
            </span>
          )}
        </div>

        {isPreview && (
          <div className="flex items-center gap-2">
            {!largestFits && (
              <span className="text-destructive font-medium flex items-center gap-1">
                <AlertTriangle className="h-3.5 w-3.5 text-destructive" />
                Part exceeds sheet size — see Sheet Setup
              </span>
            )}
            <div className="flex items-center gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-0.5 text-amber-700 dark:text-amber-400 font-medium">
              <Sparkles className="h-3 w-3 shrink-0" />
              <span>
                Pre-Nest Preview ({previewPlacements?.length ?? 0}/{parts.length} distinct parts)
              </span>
              <span className="text-[10px] text-muted-foreground font-normal hidden md:inline">
                · Advance to Step 4 to nest full quantities
              </span>
            </div>
            <Button
              type="button"
              size="sm"
              disabled={nestStatus === 'running'}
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
                <span className="font-semibold text-primary">
                  Yield: {currentSheetMetrics.grossYieldPct.toFixed(1)}%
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
                  Remnant: {Math.round(sheetRemnant.primaryRemnant.width)}×{Math.round(sheetRemnant.primaryRemnant.height)}mm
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
                    : `${result.placed} of ${result.requested} placed`}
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
                {/* Primary Remnant Rectangle */}
                {sheetRemnant.primaryRemnant && (
                  <g>
                    <rect
                      x={sheetRemnant.primaryRemnant.x}
                      y={sheetRemnant.primaryRemnant.y}
                      width={sheetRemnant.primaryRemnant.width}
                      height={sheetRemnant.primaryRemnant.height}
                      fill="rgba(245, 158, 11, 0.12)"
                      stroke="rgba(245, 158, 11, 0.7)"
                      strokeWidth={1.5}
                      strokeDasharray="8 4"
                      vectorEffect="non-scaling-stroke"
                    />
                    {/* Guillotine Shear Cutoff Line */}
                    <line
                      x1={0}
                      y1={sheetRemnant.horizontalCutY}
                      x2={sheet.width}
                      y2={sheetRemnant.horizontalCutY}
                      stroke="rgba(239, 68, 68, 0.85)"
                      strokeWidth={2}
                      strokeDasharray="5 3"
                      vectorEffect="non-scaling-stroke"
                    />
                  </g>
                )}
                {/* Secondary Right Remnant Rectangle */}
                {sheetRemnant.secondaryRemnant && (
                  <rect
                    x={sheetRemnant.secondaryRemnant.x}
                    y={sheetRemnant.secondaryRemnant.y}
                    width={sheetRemnant.secondaryRemnant.width}
                    height={sheetRemnant.secondaryRemnant.height}
                    fill="rgba(245, 158, 11, 0.08)"
                    stroke="rgba(245, 158, 11, 0.5)"
                    strokeWidth={1.5}
                    strokeDasharray="8 4"
                    vectorEffect="non-scaling-stroke"
                  />
                )}
              </g>
            )}
            {/* Placed Parts */}
            {displayPlacements.map((placement, i) => {
              const outline = geometryCache.get(placement.partId);
              if (!outline) return null;
              const holes = holesCache.get(placement.partId) ?? [];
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
                <g
                  key={`${placement.partId}-${i}`}
                  className="pointer-events-auto cursor-pointer transition-opacity"
                  onPointerEnter={() => setHoveredPartId(placement.partId)}
                  onPointerLeave={() => setHoveredPartId(null)}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedPartId(placement.partId);
                  }}
                >
                  <path
                    d={placementToPathD(outline, holes, placement)}
                    fillRule="evenodd"
                    style={{ fill: `var(--chart-${colorSlot})`, stroke: `var(--chart-${colorSlot})` }}
                    fillOpacity={opacity}
                    strokeWidth={strokeWidth}
                    strokeDasharray={isPreview ? '4 3' : undefined}
                    vectorEffect="non-scaling-stroke"
                  />
                  {bendLines &&
                    placementToBendLines(bendLines, outline, placement).map((line, li) => (
                      <line
                        key={li}
                        x1={line.start.x}
                        y1={line.start.y}
                        x2={line.end.x}
                        y2={line.end.y}
                        className="stroke-amber-500"
                        strokeWidth={isTargeted ? 2 : 1.5}
                        strokeDasharray="3 2"
                        vectorEffect="non-scaling-stroke"
                      />
                    ))}
                </g>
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
                {totalUnplacedCount} of {result ? result.requested : parts.reduce((s, p) => s + p.quantity, 0)} parts unplaced
              </span>
              <span className="text-[11px] text-muted-foreground ml-2 hidden sm:inline">
                ({unplacedParts.map(({ part, unplaced }) => `${unplaced}× ${part.sourceFileName}`).join(', ')})
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <Button
              type="button"
              size="sm"
              disabled={nestStatus === 'running'}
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
              disabled={nestStatus === 'running'}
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
          </div>
        </div>
      )}
    </div>
  );
}
