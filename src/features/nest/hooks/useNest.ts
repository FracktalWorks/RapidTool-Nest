/**
 * useNest — the compute-hook for Step 4 (src/features/CLAUDE.md's
 * "Compute-hook pattern"). `nestBLF` is real now (Phase 1 algorithm spike);
 * the client-worker / backend-job path split (root CLAUDE.md "Compute
 * architecture") doesn't exist yet — this stays a synchronous call until
 * that split lands.
 */
import { useCallback, useState } from 'react';
import type { PartMeta } from '@/stores/nestStore';
import { nestBLF } from '@rapidtool/nest-core';
import { useNestStore } from '@/stores/nestStore';
import { useSheetStore } from '@/stores/sheetStore';
import { geometryCache } from '@/stores/geometryCache';

type Status = 'idle' | 'running' | 'success' | 'error';

function plateTooSmallMessage(largest: PartMeta, sheetWidth: number, sheetHeight: number): string {
  return `Plate too small, need at least ${largest.bbox.width}×${largest.bbox.height} mm, current is ${sheetWidth}×${sheetHeight} mm.`;
}

export function useNest() {
  const [status, setStatus] = useState<Status>('idle');
  const [error, setError] = useState<string | null>(null);
  const parts = useNestStore((s) => s.parts);
  const setResult = useNestStore((s) => s.setResult);
  const sheet = useSheetStore((s) => ({
    width: s.width,
    height: s.height,
    spacing: s.spacing,
    sheetCount: s.sheetCount,
  }));

  const generate = useCallback(() => {
    if (parts.length === 0) {
      setStatus('error');
      setError('No parts imported.');
      return;
    }
    const requestedParts = parts.filter((p) => p.quantity > 0);
    if (requestedParts.length === 0) {
      setStatus('error');
      setError('All quantities are zero.');
      return;
    }

    // Belt-and-suspenders re-check of the step-3 gate (src/features/CLAUDE.md
    // compute-hook pattern, item 3) — bbox-only, same approximation nestBLF
    // itself uses for axis-aligned rotation, so it can short-circuit before
    // running the algorithm at all.
    const largest = requestedParts.reduce((a, b) =>
      Math.max(a.bbox.width, a.bbox.height) >= Math.max(b.bbox.width, b.bbox.height) ? a : b,
    );
    const fitsUnrotated = largest.bbox.width <= sheet.width && largest.bbox.height <= sheet.height;
    const fitsRotated = largest.bbox.height <= sheet.width && largest.bbox.width <= sheet.height;
    if (!fitsUnrotated && !fitsRotated) {
      setStatus('error');
      setError(plateTooSmallMessage(largest, sheet.width, sheet.height));
      return;
    }

    setStatus('running');
    setError(null);
    try {
      const fullParts = parts.map((meta) => ({
        ...meta,
        outline: geometryCache.get(meta.id) ?? [],
      }));
      const result = nestBLF(fullParts, sheet);
      setResult(result);

      if (result.failureReason === 'plate_too_small') {
        setStatus('error');
        setError(plateTooSmallMessage(largest, sheet.width, sheet.height));
        return;
      }
      if (result.failureReason === 'no_solution') {
        setStatus('error');
        setError(`No solution found, ${result.placed} of ${result.requested} parts placed.`);
        return;
      }
      setStatus('success');
    } catch (err) {
      setStatus('error');
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [parts, sheet, setResult]);

  return { status, error, generate };
}
