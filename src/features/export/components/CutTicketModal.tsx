/**
 * CutTicketModal — printable Shop Floor Cut Ticket / Job Traveller (Phase B.5).
 * Formats a clean, high-density production document for CNC laser / plasma / waterjet
 * operators with sheet layout diagram, part manifest table, yield metrics, and QC signoff.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Printer, X, FileText, CheckCircle2, AlertTriangle } from 'lucide-react';
import { Button } from '@rapidtool/cad-ui';
import type { RemnantRect } from '@rapidtool/nest-core';
import { useNestStore } from '@/stores/nestStore';
import { useRemnantStore } from '@/stores/remnantStore';
import { useProjectStore } from '@/stores/projectStore';
import { fileNameStem } from '@/utils/fileNameStem';
import { useSheetStore } from '@/stores/sheetStore';
import { useStockSheet } from '@/hooks/useStockSheet';
import { buildFullParts } from '@/stores/buildFullParts';
import { calculateSheetMetrics, isMostlyRemnantSheet } from '@/utils/nestMetrics';
import { placementToPathD } from '@/utils/svgPath';

interface CutTicketModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function CutTicketModal({ isOpen, onClose }: CutTicketModalProps) {
  const result = useNestStore((s) => s.result);
  const parts = useNestStore((s) => s.parts);
  const isStrip = useSheetStore((s) => s.stockMode === 'strip');
  const stockSheet = useStockSheet(isStrip ? (result?.sheets[0]?.placements ?? null) : null);
  const { width: sheetWidth, height: sheetHeight, spacing: sheetSpacing, borderGap: sheetBorderGap } = stockSheet;
  const [activeSheetIndex, setActiveSheetIndex] = useState(0);
  const remnantsOnShear = useRemnantStore((s) => s.remnantsOnShear);
  const projectName = useProjectStore((s) => s.name);
  // The page's own title while the ticket's stands in for it during a print.
  const pageTitleRef = useRef<string | null>(null);
  const restorePageTitle = () => {
    if (pageTitleRef.current === null) return;
    document.title = pageTitleRef.current;
    pageTitleRef.current = null;
  };
  // A print that never happens (printing blocked) fires no afterprint: closing the ticket puts the title back.
  useEffect(() => {
    if (!isOpen) restorePageTitle();
    return restorePageTitle;
  }, [isOpen]);

  const fullParts = useMemo(() => buildFullParts(parts), [parts]);

  const currentSheet = result?.sheets[activeSheetIndex];
  const sheetMetrics = useMemo(() => {
    if (!currentSheet) return null;
    return calculateSheetMetrics(currentSheet, activeSheetIndex, stockSheet, undefined, remnantsOnShear);
  }, [currentSheet, activeSheetIndex, stockSheet, remnantsOnShear]);

  const remnant = sheetMetrics?.remnant?.isUsable ? sheetMetrics.remnant : null;
  const remnantPieces = remnant
    ? [remnant.primaryRemnant, remnant.secondaryRemnant].filter((piece): piece is RemnantRect => !!piece)
    : [];

  // Every sheet's own yield, for the tab strip below — unlike `sheetMetrics`
  // above (just the active sheet), the tab strip shows all sheets at once so
  // it needs all of their yields to flag which ones are mostly leftover stock.
  const mostlyRemnantBySheet = useMemo(() => {
    if (!result) return [];
    return result.sheets.map((sh, i) => isMostlyRemnantSheet(calculateSheetMetrics(sh, i, stockSheet, undefined, remnantsOnShear).grossYieldPct));
  }, [result, stockSheet, remnantsOnShear]);

  // Placed count per part on current sheet & across all sheets
  const partStats = useMemo(() => {
    if (!result) return new Map<string, { placedCurrent: number; placedTotal: number }>();
    const stats = new Map<string, { placedCurrent: number; placedTotal: number }>();

    for (const p of parts) {
      stats.set(p.id, { placedCurrent: 0, placedTotal: 0 });
    }

    result.sheets.forEach((sh, sIdx) => {
      for (const pl of sh.placements) {
        const item = stats.get(pl.partId);
        if (item) {
          item.placedTotal += 1;
          if (sIdx === activeSheetIndex) {
            item.placedCurrent += 1;
          }
        }
      }
    });

    return stats;
  }, [result, parts, activeSheetIndex]);

  if (!isOpen || !result) return null;

  // The browser names a printed PDF after the page title: the ticket's, for as long as the print lasts.
  const handlePrint = () => {
    const stem = fileNameStem(projectName);
    if (pageTitleRef.current === null) pageTitleRef.current = document.title;
    document.title = `${stem ? `${stem}-` : ''}cut-ticket-sheet-${activeSheetIndex + 1}`;
    window.addEventListener('afterprint', restorePageTitle, { once: true });
    window.print();
  };

  const currentDate = new Date().toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  // Portaled to document.body, not rendered inline inside the Export step's
  // sidebar panel — a fixed-position overlay still participates in that
  // panel's own normal document flow otherwise (it only breaks out visually,
  // not for layout/print purposes), and more importantly `window.print()`
  // prints the whole page DOM, not just this modal: without the portal,
  // the printed output includes the entire surrounding app chrome (sidebar,
  // header, viewport) alongside the ticket. The global `#root` print rule in
  // src/index.css hides everything except this portaled subtree when printing.
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm print:p-0 print:bg-white print:static">
      <div className="flex max-h-[90vh] w-full max-w-4xl flex-col rounded-lg border border-border bg-card shadow-2xl print:max-h-none print:w-full print:border-none print:shadow-none">
        {/* Modal Controls Bar (Hidden in Print) */}
        <div className="flex items-center justify-between border-b border-border px-4 py-3 bg-secondary/30 print:hidden">
          <div className="flex items-center gap-2">
            <FileText className="h-4 w-4 text-primary" />
            <span className="font-semibold text-sm">Shop Cut Ticket & Traveller</span>
            {result.sheets.length > 1 && (
              <div className="flex items-center gap-1 ml-4 bg-background border border-border rounded px-1.5 py-0.5 text-xs">
                <span className="text-muted-foreground mr-1">Sheet:</span>
                {result.sheets.map((_, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => setActiveSheetIndex(i)}
                    title={mostlyRemnantBySheet[i] ? 'Mostly leftover stock, not a real cutting job' : undefined}
                    className={`px-1.5 py-0.5 rounded text-xs font-mono font-medium ${
                      activeSheetIndex === i ? 'bg-primary text-primary-foreground' : 'hover:bg-secondary'
                    } ${mostlyRemnantBySheet[i] ? 'border border-dashed border-amber-500/60 text-amber-600 dark:text-amber-400' : ''}`}
                  >
                    #{i + 1}
                    {mostlyRemnantBySheet[i] && <span className="ml-0.5">·R</span>}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button size="sm" onClick={handlePrint} className="flex items-center gap-1.5 h-8 text-xs">
              <Printer className="h-3.5 w-3.5" />
              <span>Print / Save PDF</span>
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={onClose}
              className="h-8 w-8 text-muted-foreground hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>

        {/* Printable Ticket Content */}
        <div id="cut-ticket-print-area" className="overflow-y-auto p-6 space-y-6 bg-card print:p-8 print:bg-white print:text-black">
          {/* Header */}
          <div className="flex items-start justify-between border-b border-border/80 pb-4">
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-xl font-bold tracking-tight text-foreground print:text-black">
                  RAPIDTOOL NEST
                </h1>
                <span className="rounded bg-primary/10 border border-primary/20 px-2 py-0.5 text-[11px] font-semibold text-primary print:border-black print:text-black">
                  JOB TRAVELLER
                </span>
              </div>
              {projectName && (
                <p className="text-sm font-semibold text-foreground print:text-black mt-1" data-testid="ticket-project-name">
                  {projectName}
                </p>
              )}
              <p className="text-xs text-muted-foreground print:text-gray-600 mt-1">
                CNC Cutting & Fabrication Run Ticket · Generated {currentDate}
              </p>
            </div>
            <div className="text-right text-xs font-mono space-y-0.5 text-muted-foreground print:text-gray-700">
              <div>Job Sheet: <strong className="text-foreground print:text-black">{activeSheetIndex + 1} of {result.sheets.length}</strong></div>
              <div>Placed: <strong className="text-foreground print:text-black">{result.placed} / {result.requested} parts</strong></div>
            </div>
          </div>

          {/* Job Specifications Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs bg-secondary/20 p-3 rounded-md border border-border/60 print:bg-gray-50 print:border-gray-300">
            <div>
              <span className="text-muted-foreground print:text-gray-500 block text-[10px] uppercase font-mono">Stock Dimensions</span>
              <span className="font-semibold font-mono text-sm">{sheetWidth} × {sheetHeight} mm</span>
            </div>
            <div>
              <span className="text-muted-foreground print:text-gray-500 block text-[10px] uppercase font-mono">Border Clearance</span>
              <span className="font-semibold font-mono text-sm">{sheetBorderGap} mm margin</span>
            </div>
            <div>
              <span className="text-muted-foreground print:text-gray-500 block text-[10px] uppercase font-mono">Part Kerf / Gap</span>
              <span className="font-semibold font-mono text-sm">{sheetSpacing} mm</span>
            </div>
            <div>
              <span className="text-muted-foreground print:text-gray-500 block text-[10px] uppercase font-mono">Yield (Material)</span>
              <span className="font-bold text-primary print:text-black font-mono text-sm">
                {sheetMetrics ? `${sheetMetrics.grossYieldPct.toFixed(1)}%` : '—'}
              </span>
            </div>
          </div>

          {/* Vector Sheet Layout Drawing */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold uppercase font-mono tracking-wider text-muted-foreground print:text-gray-600 text-[11px]">
                Sheet Layout Preview (Sheet #{activeSheetIndex + 1})
              </span>
              <span className="text-muted-foreground print:text-gray-500 font-mono text-[11px]">
                {currentSheet?.placements.length ?? 0} placements
              </span>
            </div>
            <div className="w-full rounded border border-border/80 bg-background/50 p-2 flex items-center justify-center print:border-gray-400 print:bg-white">
              {/* `w-full` + `max-h-64` + a fixed aspect-ratio fight each other for any
                  sheet that isn't 16:9 — width stays at the full container width (it's
                  not `auto`), so the height clamp alone can't also shrink the width to
                  match, leaving a wide/short box with the portrait sheet's real content
                  squeezed into a barely-visible sliver inside it (object-contain scales
                  the viewBox *down* to fit the wrong-shaped box, it can't fix the box's
                  own shape). `width/height: auto` + `max-width/max-height` lets the
                  browser size the box directly from the aspect-ratio, bounded by both
                  constraints — the standard "shrink to fit, keep real proportions" CSS
                  pattern for a replaced element like this. */}
              <svg
                viewBox={`0 0 ${sheetWidth} ${sheetHeight}`}
                className="max-w-full max-h-64"
                style={{ width: 'auto', height: 'auto', aspectRatio: `${sheetWidth} / ${sheetHeight}` }}
              >
                {/* Flip Y: domain is bottom-left-origin/Y-up (root CLAUDE.md), SVG is
                    top-left/Y-down — same convention Viewport2D already uses. Without
                    this, a job whose real packed content sits low in sheet-space (near
                    y=0, i.e. the bottom) renders squeezed into the TOP of this box
                    instead, with the actual (correctly-sized, post the earlier box-CSS
                    fix) empty space below it looking like a rendering bug. */}
                <g transform={`matrix(1,0,0,-1,0,${sheetHeight})`}>
                  {/* Sheet Boundary */}
                  <rect
                    x={0}
                    y={0}
                    width={sheetWidth}
                    height={sheetHeight}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="0.5"
                    vectorEffect="non-scaling-stroke"
                    className="text-muted-foreground/40 print:text-gray-300"
                  />
                  {/* Border Margin */}
                  {sheetBorderGap > 0 && (
                    <rect
                      x={sheetBorderGap}
                      y={sheetBorderGap}
                      width={sheetWidth - 2 * sheetBorderGap}
                      height={sheetHeight - 2 * sheetBorderGap}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="0.3"
                      strokeDasharray="4 4"
                      vectorEffect="non-scaling-stroke"
                      className="text-muted-foreground/30 print:text-gray-200"
                    />
                  )}
                  {/* Placements */}
                  {currentSheet?.placements.map((placement, i) => {
                    const part = fullParts.find((p) => p.id === placement.partId);
                    if (!part) return null;
                    return (
                      <g key={i}>
                        <path
                          d={placementToPathD(part.outline, part.holes, placement)}
                          fill="currentColor"
                          stroke="currentColor"
                          strokeWidth="0.5"
                          vectorEffect="non-scaling-stroke"
                          fillRule="evenodd"
                          className="text-primary/40 hover:text-primary/60 stroke-primary print:text-gray-300 print:stroke-black"
                        />
                      </g>
                    );
                  })}
                  {remnantPieces.map((piece, i) => (
                    <rect
                      key={`piece-${i}`}
                      x={piece.x}
                      y={piece.y}
                      width={piece.width}
                      height={piece.height}
                      fill="currentColor"
                      stroke="none"
                      className="text-fuchsia-500/10 print:text-gray-100"
                    />
                  ))}
                  {remnant?.cuts.map((cut, i) => (
                    <line
                      key={`cut-${i}`}
                      data-testid="ticket-remnant-cut"
                      x1={cut.x1}
                      y1={cut.y1}
                      x2={cut.x2}
                      y2={cut.y2}
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeDasharray="6 4"
                      vectorEffect="non-scaling-stroke"
                      className="text-fuchsia-500 print:text-black"
                    />
                  ))}
                </g>
              </svg>
            </div>
          </div>

          {remnantPieces.length > 0 && (
            <div className="space-y-1.5" data-testid="ticket-remnants">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold uppercase font-mono tracking-wider text-muted-foreground print:text-gray-600 text-[11px]">
                  Remnant Pieces (Sheet #{activeSheetIndex + 1})
                </span>
                <span className="text-muted-foreground print:text-gray-500 font-mono text-[11px]">
                  {remnantsOnShear ? 'Cut on a shear: straight through-cuts' : 'Cut free on the machine'} · dashed lines on the layout
                </span>
              </div>
              <ul className="rounded border border-border print:border-gray-300 divide-y divide-border/60 print:divide-gray-200 font-mono text-[11px]">
                {remnantPieces.map((piece, i) => (
                  <li key={i} className="flex items-center justify-between py-1.5 px-3">
                    <span className="font-semibold">R-{i + 1}: {Math.round(piece.width)} × {Math.round(piece.height)} mm</span>
                    <span className="text-muted-foreground print:text-gray-600">
                      {(piece.areaMM2 / 1_000_000).toFixed(2)} m² · lower-left corner at x {Math.round(piece.x)}, y {Math.round(piece.y)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Part Manifest Table */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold uppercase font-mono tracking-wider text-muted-foreground print:text-gray-600 text-[11px]">
                Part Production Manifest
              </span>
              <span className="text-muted-foreground print:text-gray-500 font-mono text-[11px]">
                {parts.length} unique items
              </span>
            </div>
            <div className="overflow-x-auto rounded border border-border print:border-gray-300">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-border bg-secondary/30 text-[10px] uppercase font-mono text-muted-foreground print:bg-gray-100 print:text-gray-700">
                    <th className="py-2 px-3">Item #</th>
                    <th className="py-2 px-3">Part Name</th>
                    <th className="py-2 px-3">Dimensions</th>
                    <th className="py-2 px-3 text-center">Req Qty</th>
                    <th className="py-2 px-3 text-center">This Sheet</th>
                    <th className="py-2 px-3 text-center">Total Placed</th>
                    <th className="py-2 px-3 text-center">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60 font-mono text-[11px] print:divide-gray-200">
                  {fullParts.map((part, idx) => {
                    const st = partStats.get(part.id) ?? { placedCurrent: 0, placedTotal: 0 };
                    const isFullyPlaced = st.placedTotal >= part.quantity;

                    return (
                      <tr key={part.id} className="hover:bg-secondary/10">
                        <td className="py-1.5 px-3 font-semibold text-muted-foreground">P-{idx + 1}</td>
                        <td className="py-1.5 px-3 truncate max-w-[200px]" title={part.sourceFileName}>
                          {part.sourceFileName}
                        </td>
                        <td className="py-1.5 px-3 text-muted-foreground">
                          {part.bbox.width.toFixed(1)} × {part.bbox.height.toFixed(1)} mm
                        </td>
                        <td className="py-1.5 px-3 text-center font-bold">{part.quantity}</td>
                        <td className="py-1.5 px-3 text-center font-bold text-primary print:text-black">
                          {st.placedCurrent}
                        </td>
                        <td className="py-1.5 px-3 text-center font-bold">{st.placedTotal}</td>
                        <td className="py-1.5 px-3 text-center">
                          {isFullyPlaced ? (
                            <span className="inline-flex items-center gap-1 text-[10px] text-emerald-600 print:text-black">
                              <CheckCircle2 className="w-3 h-3" /> Complete
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[10px] text-amber-600 print:text-gray-700">
                              <AlertTriangle className="w-3 h-3" /> Short ({part.quantity - st.placedTotal})
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Machine Operator Sign-Off Section */}
          <div className="grid grid-cols-3 gap-4 pt-4 border-t border-border/80 text-xs">
            <div className="border border-border/70 rounded p-2.5 print:border-gray-300">
              <span className="text-[10px] uppercase font-mono text-muted-foreground print:text-gray-500 block mb-3">
                Operator Sign-off
              </span>
              <div className="border-b border-border/60 h-6 print:border-gray-400"></div>
              <span className="text-[10px] text-muted-foreground mt-1 block">Name & Badge #</span>
            </div>
            <div className="border border-border/70 rounded p-2.5 print:border-gray-300">
              <span className="text-[10px] uppercase font-mono text-muted-foreground print:text-gray-500 block mb-3">
                Machine / Controller ID
              </span>
              <div className="border-b border-border/60 h-6 print:border-gray-400"></div>
              <span className="text-[10px] text-muted-foreground mt-1 block">Assigned Cutter ID</span>
            </div>
            <div className="border border-border/70 rounded p-2.5 print:border-gray-300">
              <span className="text-[10px] uppercase font-mono text-muted-foreground print:text-gray-500 block mb-3">
                QC Verification
              </span>
              <div className="border-b border-border/60 h-6 print:border-gray-400"></div>
              <span className="text-[10px] text-muted-foreground mt-1 block">Inspector Stamp / Date</span>
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
