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
import { useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { ChevronLeft, ChevronRight, ZoomIn, ZoomOut, Maximize } from 'lucide-react';
import { useWorkflowStore, selectActiveStep } from '@rapidtool/cad-ui';
import { boundingBoxMin, centroid, rotateAbout, translate } from '@rapidtool/nest-core';
import type { Placement, Point, Polygon } from '@rapidtool/nest-core';
import { useNestStore } from '@/stores/nestStore';
import type { PartMeta } from '@/stores/nestStore';
import { useSheetStore } from '@/stores/sheetStore';
import { geometryCache } from '@/stores/geometryCache';
import { holesCache } from '@/stores/holesCache';
import { bendLinesCache } from '@/stores/bendLinesCache';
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
 * Before any nest run, the viewport showed nothing at all for imported
 * parts — only the sidebar thumbnails and legend gave any visual feedback.
 * This lays out one instance of each distinct part (not multiplied by
 * quantity — that's what Nest is for) in a simple left-to-right wrapping
 * grid, purely so an import is visually confirmable. It is explicitly NOT
 * a nest attempt: no rotation, no collision-aware packing, and the header
 * labels it "Preview" so it's never mistaken for a real NestResult.
 */
function buildPreviewPlacements(parts: PartMeta[], sheetWidth: number, spacing: number, borderGap: number): Placement[] {
  const gap = Math.max(spacing, 2);
  const usableWidth = Math.max(0, sheetWidth - 2 * borderGap);
  let gridX = 0;
  let gridY = 0;
  let rowHeight = 0;
  const placements: Placement[] = [];

  for (const part of parts) {
    const outline = geometryCache.get(part.id);
    if (!outline || outline.length === 0) continue;

    if (gridX > 0 && gridX + part.bbox.width > usableWidth) {
      gridX = 0;
      gridY += rowHeight + gap;
      rowHeight = 0;
    }

    const min = boundingBoxMin(outline);
    placements.push({ partId: part.id, x: borderGap + gridX - min.x, y: borderGap + gridY - min.y, rotationDeg: 0 });
    gridX += part.bbox.width + gap;
    rowHeight = Math.max(rowHeight, part.bbox.height);
  }

  return placements;
}

export function Viewport2D() {
  const activeStep = useWorkflowStore(selectActiveStep);
  const parts = useNestStore((s) => s.parts);
  const result = useNestStore((s) => s.result);
  const sheet = useSheetStore(useShallow((s) => ({ width: s.width, height: s.height, spacing: s.spacing, borderGap: s.borderGap })));
  const [requestedSheetIndex, setRequestedSheetIndex] = useState(0);
  const svgRef = useRef<SVGSVGElement>(null);
  const { viewBox, isPanning, fit, zoomIn, zoomOut, handlers } = useSvgPanZoom(
    svgRef,
    Math.max(sheet.width, 1),
    Math.max(sheet.height, 1),
  );

  const sheetsCount = result?.sheets.length ?? 0;
  const sheetIndex = Math.min(requestedSheetIndex, Math.max(0, sheetsCount - 1));
  const currentSheet = result?.sheets[sheetIndex] ?? null;

  const previewPlacements = useMemo(
    () => (result || parts.length === 0 ? null : buildPreviewPlacements(parts, sheet.width, sheet.spacing, sheet.borderGap)),
    [result, parts, sheet.width, sheet.spacing, sheet.borderGap],
  );
  const displayPlacements = currentSheet?.placements ?? previewPlacements ?? [];
  const isPreview = !result && previewPlacements !== null;

  // Stable color per part across renders/sheets, keyed by import order.
  // Cycles past 8 parts — a physical cut sheet can't fold a 9th part type
  // into "Other" the way a chart legend can, so some hue reuse is accepted
  // past the palette's validated 8-slot categorical set (dataviz skill).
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

  // Only meaningful once a nest attempt has actually been made — before
  // that, "0 placed" isn't a shortfall, there's just nothing to compare yet.
  const unplacedParts = useMemo(
    () =>
      result
        ? parts
            .map((p) => ({ part: p, unplaced: p.quantity - (placedCountByPartId.get(p.id) ?? 0) }))
            .filter((entry) => entry.unplaced > 0)
        : [],
    [result, parts, placedCountByPartId],
  );

  // Import and Quantities have no sheet-relevant decision made yet (no
  // dimensions chosen, nothing nested) — showing a sheet-shaped canvas here
  // is premature context the user hasn't engaged with, and this app already
  // has a correct file/part preview surface for these steps (the imported-
  // parts list in the context panel). A second, sheet-canvas-shaped preview
  // alongside it is redundant at best and misleading at worst (it implies
  // sheet/nest context before Sheet Setup has even run). The sheet canvas
  // starts being genuinely relevant from Sheet Setup onward.
  const showSheetCanvas = activeStep !== 'import' && activeStep !== 'quantities';
  if (!showSheetCanvas) {
    return (
      <div className="w-full h-full flex flex-col bg-secondary/30">
        <div className="px-4 py-2 border-b border-border bg-card/60 text-xs text-muted-foreground">
          {parts.length} part{parts.length === 1 ? '' : 's'} imported
        </div>
        <div className="flex-1 min-h-0 flex items-center justify-center p-6">
          <p className="text-sm text-muted-foreground text-center max-w-xs">
            Sheet preview appears from Sheet Setup onward — see the imported parts list on the left.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="w-full h-full flex flex-col bg-secondary/30">
      <div className="flex items-center justify-between gap-3 px-4 py-2 border-b border-border bg-card/60 text-xs">
        <div className="text-muted-foreground">
          {parts.length} part{parts.length === 1 ? '' : 's'} imported · sheet {sheet.width}×{sheet.height} mm
        </div>
        {isPreview && (
          <span className="text-muted-foreground italic">Preview — not yet nested</span>
        )}
        {result && (
          <div className="flex items-center gap-3">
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
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  aria-label="Previous sheet"
                  disabled={sheetIndex === 0}
                  onClick={() => setRequestedSheetIndex((i) => Math.max(0, i - 1))}
                  className="p-0.5 rounded disabled:opacity-30 hover:bg-secondary"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="text-muted-foreground tabular-nums">
                  Sheet {sheetIndex + 1} / {sheetsCount}
                </span>
                <button
                  type="button"
                  aria-label="Next sheet"
                  disabled={sheetIndex === sheetsCount - 1}
                  onClick={() => setRequestedSheetIndex((i) => Math.min(sheetsCount - 1, i + 1))}
                  className="p-0.5 rounded disabled:opacity-30 hover:bg-secondary"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="flex-1 min-h-0 p-6 relative">
        <div className="absolute top-3 right-3 z-10 flex flex-col rounded-md border border-border bg-card/90 shadow-sm overflow-hidden">
          <button
            type="button"
            aria-label="Zoom in"
            onClick={zoomIn}
            className="p-1.5 hover:bg-secondary border-b border-border"
          >
            <ZoomIn className="w-4 h-4" />
          </button>
          <button
            type="button"
            aria-label="Zoom out"
            onClick={zoomOut}
            className="p-1.5 hover:bg-secondary border-b border-border"
          >
            <ZoomOut className="w-4 h-4" />
          </button>
          <button type="button" aria-label="Fit to sheet" onClick={fit} className="p-1.5 hover:bg-secondary">
            <Maximize className="w-4 h-4" />
          </button>
        </div>
        <svg
          ref={svgRef}
          viewBox={`${viewBox.x} ${viewBox.y} ${viewBox.w} ${viewBox.h}`}
          preserveAspectRatio="xMidYMid meet"
          className={`w-full h-full touch-none ${isPanning ? 'cursor-grabbing' : 'cursor-grab'}`}
          {...handlers}
        >
          {/* Flip Y: domain is bottom-left-origin/Y-up (root CLAUDE.md), SVG is top-left/Y-down. */}
          <g transform={`matrix(1,0,0,-1,0,${sheet.height})`}>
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
            {displayPlacements.map((placement, i) => {
              const outline = geometryCache.get(placement.partId);
              if (!outline) return null;
              const holes = holesCache.get(placement.partId) ?? [];
              const bendLines = bendLinesCache.get(placement.partId);
              const colorSlot = chartColorByPartId.get(placement.partId) ?? 1;
              return (
                <g key={`${placement.partId}-${i}`}>
                  <path
                    d={placementToPathD(outline, holes, placement)}
                    fillRule="evenodd"
                    style={{ fill: `var(--chart-${colorSlot})`, stroke: `var(--chart-${colorSlot})` }}
                    fillOpacity={isPreview ? 0.25 : 0.55}
                    strokeWidth={1.5}
                    strokeDasharray={isPreview ? '4 3' : undefined}
                    vectorEffect="non-scaling-stroke"
                  />
                  {bendLines && placementToBendLines(bendLines, outline, placement).map((line, li) => (
                    <line
                      key={li}
                      x1={line.start.x}
                      y1={line.start.y}
                      x2={line.end.x}
                      y2={line.end.y}
                      className="stroke-amber-500"
                      strokeWidth={1.5}
                      strokeDasharray="3 2"
                      vectorEffect="non-scaling-stroke"
                    />
                  ))}
                </g>
              );
            })}
          </g>
        </svg>
      </div>

      {parts.length > 0 && (
        <div className="border-t border-border bg-card/60 px-4 py-2 flex items-center gap-3 overflow-x-auto">
          {parts.map((part) => {
            const colorSlot = chartColorByPartId.get(part.id) ?? 1;
            const placedCount = placedCountByPartId.get(part.id) ?? 0;
            return (
              <div key={part.id} className="flex items-center gap-1.5 shrink-0 text-xs">
                <span
                  className="w-2.5 h-2.5 rounded-sm shrink-0"
                  style={{ backgroundColor: `var(--chart-${colorSlot})` }}
                />
                <span className="text-muted-foreground whitespace-nowrap">
                  {part.bbox.width.toFixed(0)}×{part.bbox.height.toFixed(0)}mm
                  {result ? ` (${placedCount}/${part.quantity})` : ` ×${part.quantity}`}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {unplacedParts.length > 0 && (
        <div className="border-t border-border px-4 py-2 text-xs text-destructive">
          Unplaced: {unplacedParts.map(({ part, unplaced }) => `${unplaced}× ${part.bbox.width.toFixed(0)}×${part.bbox.height.toFixed(0)}mm`).join(', ')}
        </div>
      )}
    </div>
  );
}
