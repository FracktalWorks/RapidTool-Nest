/**
 * Step 6 — Export. Downloads the NestResult as cut-ready DXF or SVG: single sheet
 * as one file, multiple sheets as a `.zip`.
 *
 * Phase B.5: Adds true-mm SVG export and printable CNC Shop Floor Cut Ticket / Traveller.
 * Micro-joints / holding tabs remain an export-time transform of the cut path.
 */
import { FileDown, FileText, Settings2, Scissors } from 'lucide-react';
import { Button, Card, NumberInput } from '@rapidtool/cad-ui';
import { useNestStore } from '@/stores/nestStore';
import { useExport } from '../hooks/useExport';
import { CutTicketModal } from './CutTicketModal';

export function ExportStepContent() {
  const result = useNestStore((s) => s.result);
  const {
    status,
    error,
    canExport,
    hasRemnants,
    exportFiles,
    exportRemnantsOnly,
    exportFormat,
    setExportFormat,
    tabsEnabled,
    setTabsEnabled,
    tabCount,
    setTabCount,
    tabWidthMM,
    setTabWidthMM,
    commonLineCutting,
    setCommonLineCutting,
    sheetSpacing,
    isTicketOpen,
    setIsTicketOpen,
  } = useExport();

  // findSheetCommonCuts' collinearity tolerance is 0.05mm (packages/nest-core/src/common-cut/commonCut.ts)
  // — below that, legitimately-separate parts risk being misdetected as sharing an edge.
  const commonLineCuttingTightSpacing = commonLineCutting && sheetSpacing < 0.1;

  return (
    <div className="p-4 space-y-3">
      {/* Export Format Selector */}
      <Card className="p-3 space-y-2.5">
        <div className="text-xs font-semibold flex items-center gap-1.5">
          <Settings2 className="w-3.5 h-3.5 text-primary" />
          <span>Output Format</span>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => setExportFormat('dxf')}
            className={`p-2 rounded-md border text-left transition-colors cursor-pointer ${
              exportFormat === 'dxf'
                ? 'border-primary bg-primary/10 text-primary'
                : 'border-border bg-card/50 hover:bg-secondary/40 text-muted-foreground'
            }`}
          >
            <div className="font-semibold text-xs">DXF (CAM Standard)</div>
            <div className="text-[10px] text-muted-foreground leading-tight mt-0.5">
              AutoCAD 2000 LWPOLYLINE, CNC laser & plasma
            </div>
          </button>
          <button
            type="button"
            onClick={() => setExportFormat('svg')}
            className={`p-2 rounded-md border text-left transition-colors cursor-pointer ${
              exportFormat === 'svg'
                ? 'border-primary bg-primary/10 text-primary'
                : 'border-border bg-card/50 hover:bg-secondary/40 text-muted-foreground'
            }`}
          >
            <div className="font-semibold text-xs">SVG (Laser / Vector)</div>
            <div className="text-[10px] text-muted-foreground leading-tight mt-0.5">
              True mm scale, LightBurn & Glowforge layers
            </div>
          </button>
        </div>
      </Card>

      {/* Holding Tabs (Micro-joints) */}
      <Card className="p-3 space-y-2.5">
        <label className="flex items-center gap-1.5 text-xs cursor-pointer font-medium">
          <input
            type="checkbox"
            checked={tabsEnabled}
            onChange={(e) => setTabsEnabled(e.target.checked)}
            className="accent-primary"
          />
          Leave holding tabs (micro-joints) on cut path
        </label>
        {tabsEnabled ? (
          <div className="space-y-2 pt-1 border-t border-border/60">
            <div className="grid grid-cols-2 gap-2">
              <NumberInput
                label="Tabs per part"
                value={tabCount}
                decimals={0}
                step={1}
                min={1}
                onChange={(v) => setTabCount(Math.max(1, Math.round(v)))}
              />
              <NumberInput
                label="Tab width"
                unit="mm"
                value={tabWidthMM}
                min={0.1}
                onChange={(v) => setTabWidthMM(Math.max(0.1, v))}
              />
            </div>
            <p className="text-[10px] text-muted-foreground leading-tight">
              Adds gaps along part boundary to prevent parts tipping into the machine scrap tray.
            </p>
            <p className="text-[10px] text-amber-600 dark:text-amber-400 leading-tight">
              Ready-to-cut only — the gaps are intentional, so this file can&apos;t be re-imported as editable parts. Export without tabs if you need a round-trippable copy.
            </p>
          </div>
        ) : (
          <p className="text-[10px] text-muted-foreground">
            Parts will be cut as continuous, fully closed loops.
          </p>
        )}
      </Card>

      {/* Common-Line Cutting (Shared Edges) */}
      <Card className="p-3 space-y-2">
        <label className="flex items-center gap-1.5 text-xs cursor-pointer font-medium">
          <input
            type="checkbox"
            checked={commonLineCutting}
            onChange={(e) => setCommonLineCutting(e.target.checked)}
            className="accent-primary"
          />
          Common-line cutting (shared edges)
        </label>
        <p className="text-[10px] text-muted-foreground leading-tight">
          Merges collinear touching edges between adjacent parts onto a single cut path (<span className="text-cyan-500 font-medium">COMMON_CUT</span> layer), eliminating duplicate laser burns and reducing machine cut cycle time.
        </p>
        {commonLineCuttingTightSpacing && (
          <p className="text-[10px] text-amber-500 leading-tight">
            Part gap is set below 0.1mm — common-line detection may mistake nearby-but-separate edges for a shared seam. Increase Part Gap in Sheet Setup if the exported file merges edges that shouldn't be merged.
          </p>
        )}
      </Card>

      {/* Primary Download Action */}
      <Button
        className="w-full flex items-center justify-center gap-2"
        disabled={!canExport || status === 'exporting'}
        onClick={exportFiles}
      >
        <FileDown className="w-4 h-4" />
        <span>
          {status === 'exporting'
            ? 'Generating files…'
            : result && result.sheets.length > 1
              ? `Download All ${exportFormat.toUpperCase()} (ZIP)`
              : `Download Sheet (${exportFormat.toUpperCase()})`}
        </span>
      </Button>

      {/* Shop Cut Ticket / Traveller Action */}
      <Button
        variant="outline"
        className="w-full flex items-center justify-center gap-2 text-xs"
        disabled={!canExport}
        onClick={() => setIsTicketOpen(true)}
      >
        <FileText className="w-3.5 h-3.5 text-primary" />
        <span>Print Shop Cut Ticket / Traveller</span>
      </Button>

      {/* Remnant Stock DXF Export */}
      {hasRemnants && (
        <Button
          variant="outline"
          className="w-full flex items-center justify-center gap-2 text-xs border-amber-500/40 text-amber-600 dark:text-amber-400 hover:bg-amber-500/10 cursor-pointer"
          disabled={!canExport || status === 'exporting'}
          onClick={exportRemnantsOnly}
        >
          <Scissors className="w-3.5 h-3.5" />
          <span>Download Salvaged Remnants (DXF)</span>
        </Button>
      )}

      {error && <p className="text-xs text-destructive">{error}</p>}
      {!canExport && !error && (
        <p className="text-xs text-muted-foreground">Run Nest and place at least one part before exporting.</p>
      )}

      {/* Printable Cut Ticket Modal */}
      <CutTicketModal isOpen={isTicketOpen} onClose={() => setIsTicketOpen(false)} />
    </div>
  );
}

