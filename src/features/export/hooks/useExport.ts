/**
 * useExport — Step 6's compute-hook. Single sheet downloads directly as a
 * `.dxf`; multiple sheets get zipped (JSZip — the one place this app needs
 * archive creation, so it isn't worth a shared package yet).
 */
import { useCallback, useState } from 'react';
import JSZip from 'jszip';
import { writeDXF } from '@rapidtool/nest-core';
import { downloadFile } from '@rapidtool/cad-core';
import { useNestStore } from '@/stores/nestStore';
import { geometryCache } from '@/stores/geometryCache';
import { holesCache } from '@/stores/holesCache';
import { bendLinesCache } from '@/stores/bendLinesCache';

type Status = 'idle' | 'exporting' | 'error';

export function useExport() {
  const [status, setStatus] = useState<Status>('idle');
  const [error, setError] = useState<string | null>(null);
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

      if (result.sheets.length === 1) {
        const dxf = writeDXF(result, fullParts, 0);
        downloadFile(dxf, 'nest-sheet.dxf', 'application/dxf');
      } else {
        const zip = new JSZip();
        result.sheets.forEach((_, i) => {
          zip.file(`nest-sheet-${i + 1}.dxf`, writeDXF(result, fullParts, i));
        });
        const archive = await zip.generateAsync({ type: 'arraybuffer' });
        downloadFile(archive, 'nest-sheets.zip', 'application/zip');
      }
      setStatus('idle');
    } catch (err) {
      setStatus('error');
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [result, parts]);

  return { status, error, canExport, exportFiles };
}
