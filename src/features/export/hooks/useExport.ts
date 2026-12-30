import { useCallback, useMemo, useState } from 'react';
import JSZip from 'jszip';
import {
  writeDXF,
  writeSVG,
  writeRemnantDXF,
  calculateSheetRemnant,
  DEFAULT_TAB_COUNT,
  DEFAULT_TAB_WIDTH_MM,
} from '@rapidtool/nest-core';
import type { TabConfig, SheetConfig, RemnantRect, SheetRemnant } from '@rapidtool/nest-core';
import { downloadFile } from '@rapidtool/cad-core';
import { useNestStore } from '@/stores/nestStore';
import { useSheetStore } from '@/stores/sheetStore';
import { useStockSheet } from '@/hooks/useStockSheet';
import { useRemnantStore } from '@/stores/remnantStore';
import { useProjectStore } from '@/stores/projectStore';
import { fileNameStem } from '@/utils/fileNameStem';
import { geometryCache } from '@/stores/geometryCache';
import { buildFullParts } from '@/stores/buildFullParts';
import { calculateSheetMetrics, isMostlyRemnantSheet } from '@/utils/nestMetrics';

type Status = 'idle' | 'exporting' | 'error';
export type ExportFormat = 'dxf' | 'svg';

/** Every reusable piece a sheet's remnant cuts free — a stepped cut frees two. */
function remnantPieces(remnant: SheetRemnant | null): RemnantRect[] {
  return [remnant?.primaryRemnant, remnant?.secondaryRemnant].filter((piece): piece is RemnantRect => !!piece);
}

/** `prefix` is the project name's file-name stem and a hyphen, or '' for a project with no name. */
function remnantFileName(prefix: string, sheetIndex: number, piece: RemnantRect, pieceIndex: number): string {
  return `${prefix}sheet-${sheetIndex + 1}-remnant-${pieceIndex + 1}-${Math.round(piece.width)}x${Math.round(piece.height)}mm.dxf`;
}

export function useExport() {
  const [status, setStatus] = useState<Status>('idle');
  const [error, setError] = useState<string | null>(null);
  const [exportFormat, setExportFormat] = useState<ExportFormat>('dxf');
  const [isTicketOpen, setIsTicketOpen] = useState(false);

  // Holding tabs (micro-joints) configuration
  const [tabsEnabled, setTabsEnabled] = useState(false);
  const [tabCount, setTabCount] = useState(DEFAULT_TAB_COUNT);
  const [tabWidthMM, setTabWidthMM] = useState(DEFAULT_TAB_WIDTH_MM);

  // Common-line cutting (shared edges) configuration
  const [commonLineCutting, setCommonLineCutting] = useState(false);

  const result = useNestStore((s) => s.result);
  const parts = useNestStore((s) => s.parts);
  const isStrip = useSheetStore((s) => s.stockMode === 'strip');
  // A strip exports cut off at its used length (src/utils/stock.ts).
  const stockSheet = useStockSheet(isStrip ? (result?.sheets[0]?.placements ?? null) : null);
  const saveRemnantItem = useRemnantStore((s) => s.saveRemnantItem);
  const remnantsOnShear = useRemnantStore((s) => s.remnantsOnShear);
  // Exported files start with the project's name, or `nest-` while it has none.
  const stem = fileNameStem(useProjectStore((s) => s.name));
  const base = stem || 'nest';
  const prefix = stem ? `${stem}-` : '';

  const canExport = result !== null && result.placed > 0;

  const currentSheetConfig = useMemo<SheetConfig>(
    () => ({ ...stockSheet, sheetCount: result?.sheets.length ?? 1 }),
    [stockSheet, result?.sheets.length],
  );

  const getRemnantsForSheets = useCallback(() => {
    if (!result) return [];
    return result.sheets
      .map((sheet, i) => {
        const rem = calculateSheetRemnant(
          sheet,
          i,
          currentSheetConfig,
          (id) => geometryCache.get(id),
          0,
          remnantsOnShear,
        );
        return { sheetIndex: i, remnant: rem };
      })
      .filter((entry) => entry.remnant?.isUsable && entry.remnant.primaryRemnant);
  }, [result, currentSheetConfig, remnantsOnShear]);

  // `getRemnantsForSheets` is itself a stable useCallback reference, but
  // calling it directly here re-runs its real work (a calculateSheetRemnant
  // pass per sheet) on every render of this hook's consumer, not just when
  // result/currentSheetConfig actually change — memoize the call, not just
  // the function.
  const hasRemnants = useMemo(() => getRemnantsForSheets().length > 0, [getRemnantsForSheets]);

  const exportFiles = useCallback(async () => {
    if (!result || result.placed === 0) {
      setStatus('error');
      setError('No nest result to export — run Nest first.');
      return;
    }

    setStatus('exporting');
    setError(null);
    try {
      const fullParts = buildFullParts(parts);
      const tabConfig: TabConfig = { enabled: tabsEnabled, tabCount, tabWidthMM };
      // Embeds the RTK_SHEET_BOUNDARY round-trip layers so re-importing this
      // export restores Sheet Setup automatically.
      const dxfOptions = {
        tabConfig,
        commonLineCutting,
        sheetWidth: currentSheetConfig.width,
        sheetHeight: currentSheetConfig.height,
        physicalSheetWidth: currentSheetConfig.width,
        physicalSheetHeight: currentSheetConfig.height,
      };
      const remnants = getRemnantsForSheets();
      // A sheet that's mostly leftover stock (few overflow parts, not a real
      // cutting job) gets flagged in its own filename — same threshold the
      // Viewport2D pager and CutTicketModal tab strip already use, so an
      // operator unzipping the bundle sees it before opening the file.
      const sheetFileSuffix = (i: number) =>
        isMostlyRemnantSheet(calculateSheetMetrics(result.sheets[i], i, currentSheetConfig, undefined, remnantsOnShear).grossYieldPct) ? '-remnant' : '';
      const sheetDxfOptions = (i: number) => ({ ...dxfOptions, remnantCuts: remnants.find((r) => r.sheetIndex === i)?.remnant?.cuts });

      if (exportFormat === 'dxf') {
        if (result.sheets.length === 1) {
          const dxf = writeDXF(result, fullParts, 0, sheetDxfOptions(0));
          downloadFile(dxf, `${base}-sheet.dxf`, 'application/dxf');
        } else {
          const zip = new JSZip();
          result.sheets.forEach((_, i) => {
            zip.file(`${base}-sheet-${i + 1}${sheetFileSuffix(i)}.dxf`, writeDXF(result, fullParts, i, sheetDxfOptions(i)));
          });
          // Also bundle reusable remnants into zip if present
          remnants.forEach(({ sheetIndex, remnant }) => {
            remnantPieces(remnant).forEach((piece, i) => {
              zip.file(`remnants/${remnantFileName(prefix, sheetIndex, piece, i)}`, writeRemnantDXF(piece, currentSheetConfig, sheetIndex));
              saveRemnantItem(piece, currentSheetConfig, sheetIndex);
            });
          });
          const archive = await zip.generateAsync({ type: 'arraybuffer' });
          downloadFile(archive, `${base}-sheets-dxf.zip`, 'application/zip');
        }
      } else {
        // SVG format
        const svgOptions = {
          sheetWidth: currentSheetConfig.width,
          sheetHeight: currentSheetConfig.height,
          borderGap: currentSheetConfig.borderGap,
          tabConfig,
          commonLineCutting,
        };
        const sheetSvgOptions = (i: number) => ({ ...svgOptions, remnantCuts: remnants.find((r) => r.sheetIndex === i)?.remnant?.cuts });

        if (result.sheets.length === 1) {
          const svg = writeSVG(result, fullParts, 0, sheetSvgOptions(0));
          downloadFile(svg, `${base}-sheet.svg`, 'image/svg+xml');
        } else {
          const zip = new JSZip();
          result.sheets.forEach((_, i) => {
            zip.file(`${base}-sheet-${i + 1}${sheetFileSuffix(i)}.svg`, writeSVG(result, fullParts, i, sheetSvgOptions(i)));
          });
          // Also bundle remnants as DXF in remnants folder
          remnants.forEach(({ sheetIndex, remnant }) => {
            remnantPieces(remnant).forEach((piece, i) => {
              zip.file(`remnants/${remnantFileName(prefix, sheetIndex, piece, i)}`, writeRemnantDXF(piece, currentSheetConfig, sheetIndex));
              saveRemnantItem(piece, currentSheetConfig, sheetIndex);
            });
          });
          const archive = await zip.generateAsync({ type: 'arraybuffer' });
          downloadFile(archive, `${base}-sheets-svg.zip`, 'application/zip');
        }
      }

      setStatus('idle');
    } catch (err) {
      setStatus('error');
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [result, parts, exportFormat, tabsEnabled, tabCount, tabWidthMM, commonLineCutting, getRemnantsForSheets, currentSheetConfig, saveRemnantItem, remnantsOnShear, base, prefix]);

  const exportRemnantsOnly = useCallback(async () => {
    const remnants = getRemnantsForSheets();
    if (remnants.length === 0) return;

    const pieces = remnants.flatMap(({ sheetIndex, remnant }) => remnantPieces(remnant).map((piece, i) => ({ sheetIndex, piece, i })));
    if (pieces.length === 1) {
      const { sheetIndex, piece } = pieces[0];
      downloadFile(writeRemnantDXF(piece, currentSheetConfig, sheetIndex), remnantFileName(prefix, sheetIndex, piece, 0), 'application/dxf');
      saveRemnantItem(piece, currentSheetConfig, sheetIndex);
    } else {
      const zip = new JSZip();
      pieces.forEach(({ sheetIndex, piece, i }) => {
        zip.file(remnantFileName(prefix, sheetIndex, piece, i), writeRemnantDXF(piece, currentSheetConfig, sheetIndex));
        saveRemnantItem(piece, currentSheetConfig, sheetIndex);
      });
      const archive = await zip.generateAsync({ type: 'arraybuffer' });
      downloadFile(archive, `${prefix}salvaged-remnants.zip`, 'application/zip');
    }
  }, [getRemnantsForSheets, currentSheetConfig, saveRemnantItem, prefix]);

  return {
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
    sheetSpacing: stockSheet.spacing,
    isTicketOpen,
    setIsTicketOpen,
  };
}

