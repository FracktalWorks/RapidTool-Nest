/**
 * useExport — Step 6's compute-hook. Single sheet downloads directly as a
 * `.dxf`; multiple sheets get zipped (JSZip — the one place this app needs
 * archive creation, so it isn't worth a shared package yet).
 */
import { useCallback, useState } from 'react';
import JSZip from 'jszip';
import { writeDXF, DEFAULT_TAB_COUNT, DEFAULT_TAB_WIDTH_MM } from '@rapidtool/nest-core';
import type { TabConfig } from '@rapidtool/nest-core';
import { downloadFile } from '@rapidtool/cad-core';
import { useNestStore } from '@/stores/nestStore';
import { geometryCache } from '@/stores/geometryCache';
import { holesCache } from '@/stores/holesCache';
import { bendLinesCache } from '@/stores/bendLinesCache';

type Status = 'idle' | 'exporting' | 'error';

export function useExport() {
  const [status, setStatus] = useState<Status>('idle');
  const [error, setError] = useState<string | null>(null);
  // Export-time only — tabs don't affect nesting/placement, so this is
  // deliberately local state rather than a persisted store field (see
  // packages/nest-core's writer.ts header comment).
  const [tabsEnabled, setTabsEnabled] = useState(false);
  const [tabCount, setTabCount] = useState(DEFAULT_TAB_COUNT);
  const [tabWidthMM, setTabWidthMM] = useState(DEFAULT_TAB_WIDTH_MM);
  const result = useNestStore((s) => s.result);
  const parts = useNestStore((s) => s.parts);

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

      if (result.sheets.length === 1) {
        const dxf = writeDXF(result, fullParts, 0, tabConfig);
        downloadFile(dxf, 'nest-sheet.dxf', 'application/dxf');
      } else {
        const zip = new JSZip();
        result.sheets.forEach((_, i) => {
          zip.file(`nest-sheet-${i + 1}.dxf`, writeDXF(result, fullParts, i, tabConfig));
        });
        const archive = await zip.generateAsync({ type: 'arraybuffer' });
        downloadFile(archive, 'nest-sheets.zip', 'application/zip');
      }
      setStatus('idle');
    } catch (err) {
      setStatus('error');
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [result, parts, tabsEnabled, tabCount, tabWidthMM]);

  return {
    status,
    error,
    canExport,
    exportFiles,
    tabsEnabled,
    setTabsEnabled,
    tabCount,
    setTabCount,
    tabWidthMM,
    setTabWidthMM,
  };
}
