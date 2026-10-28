/**
 * useNest — the compute-hook for Step 4 (src/features/CLAUDE.md's
 * "Compute-hook pattern"). Runs `nestBLF` inside a Web Worker
 * (`../worker/runNestInWorker`) rather than synchronously on the main
 * thread — root CLAUDE.md's "Compute architecture" default path, and the
 * fix for a large job otherwise freezing the whole UI with no way out.
 * `RapidTool-Backend`'s job-queue overflow path (same section) still
 * doesn't exist — this is the client-worker half only.
 */
import { useCallback, useRef, useState } from 'react';
import type { PartMeta } from '@/stores/nestStore';
import { useNestStore } from '@/stores/nestStore';
import { useSheetStore } from '@/stores/sheetStore';
import { geometryCache } from '@/stores/geometryCache';
import { fitsSheetInSomeRotation, largestByMaxDimension } from '@/utils/sheetFit';
import { runNestInWorker } from '../worker/runNestInWorker';

type Status = 'idle' | 'running' | 'success' | 'error' | 'cancelled';

function plateTooSmallMessage(largest: PartMeta, usableWidth: number, usableHeight: number): string {
  return `Plate too small, need at least ${largest.bbox.width}×${largest.bbox.height} mm of usable area (inside the sheet border gap), current usable area is ${usableWidth}×${usableHeight} mm.`;
}

export function useNest() {
  const [status, setStatus] = useState<Status>('idle');
  const [error, setError] = useState<string | null>(null);
  const parts = useNestStore((s) => s.parts);
  const setResult = useNestStore((s) => s.setResult);

  // Assigned inside generate()'s async body, not during render — the
  // cancel() a running worker needs to expose to a later, separate click.
  const cancelRunRef = useRef<(() => void) | null>(null);

  const generate = useCallback(async (sheetCountOverride?: number) => {
    if (sheetCountOverride && sheetCountOverride > 0) {
      useSheetStore.getState().updateSheet({ sheetCount: sheetCountOverride });
    }
    const currentSheet = useSheetStore.getState();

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
    // compute-hook pattern, item 3), sharing the exact bbox check the gate
    // itself uses (src/utils/sheetFit.ts) so the two can't disagree. Checked
    // against the *usable* area (inside the border gap), matching what
    // nestBLF itself actually places into.
    const largest = largestByMaxDimension(requestedParts)!;
    const usableWidth = Math.max(0, currentSheet.width - 2 * currentSheet.borderGap);
    const usableHeight = Math.max(0, currentSheet.height - 2 * currentSheet.borderGap);
    if (!fitsSheetInSomeRotation(largest.bbox, usableWidth, usableHeight)) {
      setStatus('error');
      setError(plateTooSmallMessage(largest, usableWidth, usableHeight));
      return;
    }

    setStatus('running');
    setError(null);
    try {
      const fullParts = parts.map((meta) => ({
        ...meta,
        outline: geometryCache.get(meta.id) ?? [],
      }));
      const sheetConfig = {
        width: currentSheet.width,
        height: currentSheet.height,
        spacing: currentSheet.spacing,
        borderGap: currentSheet.borderGap,
        sheetCount: currentSheet.sheetCount,
        bendClearance: currentSheet.bendClearance,
      };
      const run = runNestInWorker(fullParts, sheetConfig);
      cancelRunRef.current = run.cancel;
      const result = await run.promise;
      cancelRunRef.current = null;
      setResult(result);

      if (result.failureReason === 'plate_too_small') {
        setStatus('error');
        setError(plateTooSmallMessage(largest, usableWidth, usableHeight));
        return;
      }
      if (result.failureReason === 'no_solution') {
        setStatus('error');
        setError(`No solution found, ${result.placed} of ${result.requested} parts placed.`);
        return;
      }
      setStatus('success');
    } catch (err) {
      cancelRunRef.current = null;
      setStatus('error');
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [parts, setResult]);

  const cancel = useCallback(() => {
    cancelRunRef.current?.();
    cancelRunRef.current = null;
    setStatus('cancelled');
    setError(null);
  }, []);

  return { status, error, generate, cancel };
}
