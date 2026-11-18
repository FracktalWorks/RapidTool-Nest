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
import { useNestStore, registerActiveNestCancel, cancelActiveNestRun } from '@/stores/nestStore';
import { useSheetStore } from '@/stores/sheetStore';
import { buildFullParts } from '@/stores/buildFullParts';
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

  // `isRunningRef` alone can't see a run owned by a DIFFERENT `useNest()`
  // instance (Nest step, Review step, and Viewport2D's own banner each run
  // their own) — the store-global `isNesting` check below closes that gap.
  const isRunningRef = useRef(false);

  const generate = useCallback(async (sheetCountOverride?: number, algorithm?: 'blf' | 'nfp') => {
    if (isRunningRef.current || useNestStore.getState().isNesting) return;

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

    isRunningRef.current = true;
    setStatus('running');
    setError(null);
    // Store-global, not local React state (src/stores/nestStore.ts) — every
    // `useNest()` call site (Nest step, Review step's re-nest, this one)
    // runs its own independent instance, so `Viewport2D`'s preview pass
    // needs a shared flag to pause against, not this instance's own status.
    useNestStore.getState().setIsNesting(true);
    try {
      const fullParts = buildFullParts(parts);
      const sheetConfig = {
        width: currentSheet.width,
        height: currentSheet.height,
        spacing: currentSheet.spacing,
        borderGap: currentSheet.borderGap,
        sheetCount: currentSheet.sheetCount,
        bendClearance: currentSheet.bendClearance,
      };
      const run = runNestInWorker(fullParts, sheetConfig, algorithm);
      // Registered globally (src/stores/nestStore.ts), not just kept in a
      // local ref — lets ANY `useNest()` instance's Cancel control stop
      // THIS run, not only the one that started it. The closure below
      // captures THIS instance's own `setStatus`/`setError`, so whichever
      // instance actually calls it, the result still lands on the instance
      // that owns the run.
      registerActiveNestCancel(() => {
        run.cancel();
        // `generate()`'s own `await run.promise` below never resumes once
        // the worker is terminated (same contract `usePreviewNest` relies
        // on), so its `finally` never runs — both flags have to be cleared
        // here instead.
        isRunningRef.current = false;
        useNestStore.getState().setIsNesting(false);
        registerActiveNestCancel(null);
        setStatus('cancelled');
        setError(null);
      });
      const result = await run.promise;
      registerActiveNestCancel(null);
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
      registerActiveNestCancel(null);
      setStatus('error');
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      isRunningRef.current = false;
      useNestStore.getState().setIsNesting(false);
    }
  }, [parts, setResult]);

  // Cancels whichever `useNest()` instance currently owns the active run —
  // not necessarily this one. Safe to call from an idle instance: a no-op
  // when nothing is running (src/stores/nestStore.ts).
  const cancel = useCallback(() => {
    cancelActiveNestRun();
  }, []);

  return { status, error, generate, cancel };
}
