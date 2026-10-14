/**
 * useExport — Step 6's compute-hook. Supports both DXF (CAM/CNC standard)
 * and SVG (laser cutter / web / vector) formats. Single sheet downloads directly;
 * multiple sheets get zipped. Also manages the Shop Floor Cut Ticket modal state.
 */
import { useCallback, useState } from 'react';
import JSZip from 'jszip';
import {
  writeDXF,
  writeSVG,
  DEFAULT_TAB_COUNT,
  DEFAULT_TAB_WIDTH_MM,
} from '@rapidtool/nest-core';
import type { TabConfig } from '@rapidtool/nest-core';
import { downloadFile } from '@rapidtool/cad-core';
import { useNestStore } from '@/stores/nestStore';
import { useSheetStore } from '@/stores/sheetStore';
import { geometryCache } from '@/stores/geometryCache';
import { holesCache } from '@/stores/holesCache';
import { bendLinesCache } from '@/stores/bendLinesCache';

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

  const result = useNestStore((s) => s.result);
  const parts = useNestStore((s) => s.parts);
  const sheetWidth = useSheetStore((s) => s.width);
  const sheetHeight = useSheetStore((s) => s.height);
  const sheetBorderGap = useSheetStore((s) => s.borderGap);

  const canExport = result !== null && result.placed > 0;

  const exportFiles = useCallback(async () => {
    if (!result || result.placed === 0) {
      setStatus('error');
      setError('No nest result to export — run Nest first.');
      return;
    }

    setStatus('exporting');
    setError(null);
    try {
      const fullParts = parts.map((meta) => ({
        ...meta,
        outline: geometryCache.get(meta.id) ?? [],
        holes: holesCache.get(meta.id),
        bendLines: bendLinesCache.get(meta.id),
      }));
      const tabConfig: TabConfig = { enabled: tabsEnabled, tabCount, tabWidthMM };

      if (exportFormat === 'dxf') {
        if (result.sheets.length === 1) {
          const dxf = writeDXF(result, fullParts, 0, tabConfig);
          downloadFile(dxf, 'nest-sheet.dxf', 'application/dxf');
        } else {
          const zip = new JSZip();
          result.sheets.forEach((_, i) => {
            zip.file(`nest-sheet-${i + 1}.dxf`, writeDXF(result, fullParts, i, tabConfig));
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
        };

        if (result.sheets.length === 1) {
          const svg = writeSVG(result, fullParts, 0, svgOptions);
          downloadFile(svg, 'nest-sheet.svg', 'image/svg+xml');
        } else {
          const zip = new JSZip();
          result.sheets.forEach((_, i) => {
            zip.file(`nest-sheet-${i + 1}.svg`, writeSVG(result, fullParts, i, svgOptions));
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
  }, [result, parts, sheetWidth, sheetHeight, sheetBorderGap, exportFormat, tabsEnabled, tabCount, tabWidthMM]);

  return {
    status,
    error,
    canExport,
    exportFiles,
    exportFormat,
    setExportFormat,
    tabsEnabled,
    setTabsEnabled,
    tabCount,
    setTabCount,
    tabWidthMM,
    setTabWidthMM,
    isTicketOpen,
    setIsTicketOpen,
  };
}

