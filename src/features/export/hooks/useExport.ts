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
import type { TabConfig, SheetConfig } from '@rapidtool/nest-core';
import { downloadFile } from '@rapidtool/cad-core';
import { useNestStore } from '@/stores/nestStore';
import { useSheetStore } from '@/stores/sheetStore';
import { useRemnantStore } from '@/stores/remnantStore';
import { geometryCache } from '@/stores/geometryCache';
import { buildFullParts } from '@/stores/buildFullParts';
import { calculateSheetMetrics, isMostlyRemnantSheet } from '@/utils/nestMetrics';

type Status = 'idle' | 'exporting' | 'error';
export type ExportFormat = 'dxf' | 'svg';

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
  const sheetWidth = useSheetStore((s) => s.width);
  const sheetHeight = useSheetStore((s) => s.height);
  const sheetBorderGap = useSheetStore((s) => s.borderGap);
  const sheetSpacing = useSheetStore((s) => s.spacing);
  const saveRemnantItem = useRemnantStore((s) => s.saveRemnantItem);

  const canExport = result !== null && result.placed > 0;

  const currentSheetConfig = useMemo<SheetConfig>(
    () => ({
      width: sheetWidth,
      height: sheetHeight,
      borderGap: sheetBorderGap,
      spacing: sheetSpacing,
      sheetCount: result?.sheets.length ?? 1,
    }),
    [sheetWidth, sheetHeight, sheetBorderGap, sheetSpacing, result?.sheets.length],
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
        );
        return { sheetIndex: i, remnant: rem };
      })
      .filter((entry) => entry.remnant?.isUsable && entry.remnant.primaryRemnant);
  }, [result, currentSheetConfig]);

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
        isMostlyRemnantSheet(calculateSheetMetrics(result.sheets[i], i, currentSheetConfig).grossYieldPct) ? '-remnant' : '';

      if (exportFormat === 'dxf') {
        if (result.sheets.length === 1) {
          const dxf = writeDXF(result, fullParts, 0, dxfOptions);
          downloadFile(dxf, 'nest-sheet.dxf', 'application/dxf');
        } else {
          const zip = new JSZip();
          result.sheets.forEach((_, i) => {
            zip.file(`nest-sheet-${i + 1}${sheetFileSuffix(i)}.dxf`, writeDXF(result, fullParts, i, dxfOptions));
          });
          // Also bundle reusable remnants into zip if present
          remnants.forEach(({ sheetIndex, remnant }) => {
            if (remnant?.primaryRemnant) {
              const remDxf = writeRemnantDXF(remnant.primaryRemnant, currentSheetConfig, sheetIndex);
              zip.file(`remnants/sheet-${sheetIndex + 1}-remnant-${Math.round(remnant.primaryRemnant.width)}x${Math.round(remnant.primaryRemnant.height)}mm.dxf`, remDxf);
              saveRemnantItem(remnant.primaryRemnant, currentSheetConfig, sheetIndex);
            }
          });
          const archive = await zip.generateAsync({ type: 'arraybuffer' });
          downloadFile(archive, 'nest-sheets-dxf.zip', 'application/zip');
        }
      } else {
        // SVG format
        const svgOptions = {
          sheetWidth,
          sheetHeight,
          borderGap: sheetBorderGap,
          tabConfig,
          commonLineCutting,
        };

        if (result.sheets.length === 1) {
          const svg = writeSVG(result, fullParts, 0, svgOptions);
          downloadFile(svg, 'nest-sheet.svg', 'image/svg+xml');
        } else {
          const zip = new JSZip();
          result.sheets.forEach((_, i) => {
            zip.file(`nest-sheet-${i + 1}${sheetFileSuffix(i)}.svg`, writeSVG(result, fullParts, i, svgOptions));
          });
          // Also bundle remnants as DXF in remnants folder
          remnants.forEach(({ sheetIndex, remnant }) => {
            if (remnant?.primaryRemnant) {
              const remDxf = writeRemnantDXF(remnant.primaryRemnant, currentSheetConfig, sheetIndex);
              zip.file(`remnants/sheet-${sheetIndex + 1}-remnant.dxf`, remDxf);
              saveRemnantItem(remnant.primaryRemnant, currentSheetConfig, sheetIndex);
            }
          });
          const archive = await zip.generateAsync({ type: 'arraybuffer' });
          downloadFile(archive, 'nest-sheets-svg.zip', 'application/zip');
        }
      }

      setStatus('idle');
    } catch (err) {
      setStatus('error');
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [result, parts, sheetWidth, sheetHeight, sheetBorderGap, exportFormat, tabsEnabled, tabCount, tabWidthMM, commonLineCutting, getRemnantsForSheets, currentSheetConfig, saveRemnantItem]);

  const exportRemnantsOnly = useCallback(async () => {
    const remnants = getRemnantsForSheets();
    if (remnants.length === 0) return;

    if (remnants.length === 1) {
      const { sheetIndex, remnant } = remnants[0];
      if (remnant?.primaryRemnant) {
        const dxf = writeRemnantDXF(remnant.primaryRemnant, currentSheetConfig, sheetIndex);
        downloadFile(
          dxf,
          `sheet-${sheetIndex + 1}-remnant-${Math.round(remnant.primaryRemnant.width)}x${Math.round(remnant.primaryRemnant.height)}mm.dxf`,
          'application/dxf',
        );
        saveRemnantItem(remnant.primaryRemnant, currentSheetConfig, sheetIndex);
      }
    } else {
      const zip = new JSZip();
      remnants.forEach(({ sheetIndex, remnant }) => {
        if (remnant?.primaryRemnant) {
          const dxf = writeRemnantDXF(remnant.primaryRemnant, currentSheetConfig, sheetIndex);
          zip.file(`sheet-${sheetIndex + 1}-remnant-${Math.round(remnant.primaryRemnant.width)}x${Math.round(remnant.primaryRemnant.height)}mm.dxf`, dxf);
          saveRemnantItem(remnant.primaryRemnant, currentSheetConfig, sheetIndex);
        }
      });
      const archive = await zip.generateAsync({ type: 'arraybuffer' });
      downloadFile(archive, 'salvaged-remnants.zip', 'application/zip');
    }
  }, [getRemnantsForSheets, currentSheetConfig, saveRemnantItem]);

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
    sheetSpacing,
    isTicketOpen,
    setIsTicketOpen,
  };
}

