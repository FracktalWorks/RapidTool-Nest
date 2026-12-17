/**
 * useNest — the compute-hook for Step 4 (src/features/CLAUDE.md's
 * "Compute-hook pattern"). Runs `nestNFP` or `nestBLF` (chosen by
 * src/utils/nestRouting.ts) inside a Web Worker
 * (`../worker/runNestInWorker`) rather than synchronously on the main
 * thread — root CLAUDE.md's "Compute architecture", and the
 * fix for a large job otherwise freezing the whole UI with no way out.
 */
import { useCallback, useRef, useState } from 'react';
import type { PartMeta } from '@/stores/nestStore';
import { useNestStore, registerActiveNestCancel, cancelActiveNestRun } from '@/stores/nestStore';
import { useSheetStore } from '@/stores/sheetStore';
import { buildFullParts } from '@/stores/buildFullParts';
import { largestByMaxDimension, partTooBigForSheet } from '@/utils/sheetFit';
import { nestUnits } from '@/utils/nestUnits';
import { resolveNestAlgorithm } from '@/utils/nestRouting';
import { nestSheetConfig, usableStockArea } from '@/utils/stock';
import { runNestInWorker } from '../worker/runNestInWorker';

type Status = 'idle' | 'running' | 'success' | 'error' | 'cancelled';

function plateTooSmallMessage(largest: PartMeta, usableWidth: number, usableHeight: number): string {
  if (!Number.isFinite(usableWidth)) {
    return `Strip too narrow for ${largest.sourceFileName} (${largest.bbox.width}×${largest.bbox.height} mm) in any allowed rotation, usable coil width is ${usableHeight} mm.`;
  }
  return `Plate too small, need at least ${largest.bbox.width}×${largest.bbox.height} mm of usable area (inside the sheet border gap), current usable area is ${usableWidth}×${usableHeight} mm.`;
}

export function useNest() {
  const [status, setStatus] = useState<Status>('idle');
  const [error, setError] = useState<string | null>(null);
  // Whether THIS instance's current/last run has put a layout of its own in
  // the store (a progress layout, or the best kept on Stop) — `result` alone
  // can still be the previous run's layout.
  const [hasRunLayout, setHasRunLayout] = useState(false);
  const setResult = useNestStore((s) => s.setResult);

  // `isRunningRef` alone can't see a run owned by a DIFFERENT `useNest()`
  // instance (Nest step, Review step, and Viewport2D's own banner each run
  // their own) — the store-global `isNesting` check below closes that gap.
  const isRunningRef = useRef(false);

  // Returns whether THIS call's own run landed a fully-placed result still
  // valid for the sheet config it was computed against — a caller that wants
  // to chain a follow-up action onto a genuine success must check this rather
  // than assume every call that didn't throw produced a fresh, complete result.
  const generate = useCallback(async (sheetCountOverride?: number): Promise<boolean> => {
    if (isRunningRef.current || useNestStore.getState().isNesting) return false;

    const currentSheet = useSheetStore.getState();
    // Read fresh at call time, not from a render-time closure — a store
    // change that lands just before React re-renders (e.g. an undo/redo in
    // the same tick as this click) would otherwise make `generate()` build
    // the request from already-stale parts and then immediately discard its
    // own result as "stale" below, for no real race at all.
    const partsAtStart = useNestStore.getState().parts;

    if (partsAtStart.length === 0) {
      setStatus('error');
      setError('No parts imported.');
      return false;
    }
    const requestedParts = partsAtStart.filter((p) => p.quantity > 0);
    if (requestedParts.length === 0) {
      setStatus('error');
      setError('All quantities are zero.');
      return false;
    }

    // Belt-and-suspenders re-check of the step-3 gate (src/features/CLAUDE.md
    // compute-hook pattern, item 3), sharing the exact bbox check the gate
    // itself uses (src/utils/sheetFit.ts) so the two can't disagree. Checked
    // against the *usable* area (inside the border gap), matching what
    // nestBLF itself actually places into.
    const largest = largestByMaxDimension(nestUnits(requestedParts))!;
    const { width: usableWidth, height: usableHeight } = usableStockArea(currentSheet);
    const tooBig = partTooBigForSheet(nestUnits(requestedParts), usableWidth, usableHeight);
    if (tooBig) {
      setStatus('error');
      setError(plateTooSmallMessage(tooBig, usableWidth, usableHeight));
      return false;
    }

    // Applied only now, after every validation guard above has passed — so a
    // rejected run (no parts, zero quantities, plate too small) can't bump
    // `sheetCount` and spuriously null `nestStore.result` via AppShell's
    // invalidation subscription with no run and no feedback to show for it.
    // A strip is one sheet whatever the count says.
    const effectiveSheetCount = sheetCountOverride && sheetCountOverride > 0 && currentSheet.stockMode === 'sheet' ? sheetCountOverride : currentSheet.sheetCount;
    if (effectiveSheetCount !== currentSheet.sheetCount) {
      useSheetStore.getState().updateSheet({ sheetCount: effectiveSheetCount });
    }

    isRunningRef.current = true;
    setStatus('running');
    setError(null);
    setHasRunLayout(false);
    // Store-global, not local React state (src/stores/nestStore.ts) — every
    // `useNest()` call site (Nest step, Review step's re-nest, this one)
    // runs its own independent instance, so `Viewport2D`'s preview pass
    // needs a shared flag to pause against, not this instance's own status.
    useNestStore.getState().setIsNesting(true);
    useNestStore.getState().setRunFinish(null);
    // A layout kept from a run stopped mid-pass would read as this run's
    // progress; this run rebuilds it within seconds, so Stop before then keeps nothing.
    if (useNestStore.getState().resultUnfinished) setResult(null);
    const startedAt = performance.now();
    try {
      // Resolved here, not by each caller — every button that starts a full
      // run (Nest step, Viewport2D's banners, Review's re-nest) goes through
      // this one call, so none can fall back to `nestBLF` by omission.
      const algorithm = resolveNestAlgorithm(partsAtStart, useNestStore.getState().fastNest);
      const fullParts = buildFullParts(partsAtStart);
      const strip = currentSheet.stockMode === 'strip';
      const sheetConfig = nestSheetConfig(currentSheet, effectiveSheetCount);
      // Either the sheet or the part set this run was computed against may
      // no longer be what the store holds by the time a layout arrives — a
      // sheet-setup edit, a quantity change, or another `generate()` call's
      // `sheetCountOverride` can all land while this run is still in flight
      // (the busy-guard above only blocks a *concurrent* run, not a store
      // mutation from elsewhere). Committing a layout computed for a stale
      // config would silently desync the displayed sheet/parts from the
      // placements actually shown, so discard rather than commit in that
      // case. `parts` reference inequality is a reliable staleness signal —
      // immer's `set()` always produces a new array for every ancestor path
      // up to a mutated leaf, so any real part/quantity edit changes it.
      const isStale = () => {
        const sheetNow = useSheetStore.getState();
        const configNow = nestSheetConfig(sheetNow);
        return (
          sheetNow.stockMode !== currentSheet.stockMode ||
          configNow.width !== sheetConfig.width ||
          configNow.height !== sheetConfig.height ||
          configNow.spacing !== sheetConfig.spacing ||
          configNow.borderGap !== sheetConfig.borderGap ||
          configNow.sheetCount !== sheetConfig.sheetCount ||
          configNow.bendClearance !== sheetConfig.bendClearance ||
          useNestStore.getState().parts !== partsAtStart
        );
      };
      // Each better layout found mid-search goes straight to the viewport, so a
      // long true-shape run shows its progress instead of a blank wait.
      const run = runNestInWorker(fullParts, sheetConfig, algorithm, (progress, unfinished) => {
        if (isStale()) return;
        setResult(progress, unfinished);
        setHasRunLayout(true);
      }, { strip });
      // Registered globally (src/stores/nestStore.ts), not just kept in a
      // local ref — lets ANY `useNest()` instance's Cancel control stop
      // THIS run, not only the one that started it. The closure below
      // captures THIS instance's own `setStatus`/`setError`, so whichever
      // instance actually calls it, the result still lands on the instance
      // that owns the run.
      registerActiveNestCancel(() => {
        // Keeps the best layout found so far — stopping a long search early
        // shouldn't throw away what it already found.
        const kept = run.cancel();
        if (kept && !isStale()) {
          setResult(kept.result, kept.unfinished);
          setHasRunLayout(true);
        }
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

      if (isStale()) {
        // Distinct from a real Cancel (which also uses 'cancelled' but with
        // no error text) — this run DID complete, it's just being discarded
        // because the sheet or parts moved on while it was in flight, so
        // the user needs to know to re-run, not think they clicked Cancel.
        setStatus('error');
        setError('Sheet or parts changed while nesting — click Nest again to apply the latest layout.');
        return false;
      }

      if (run.resolvedUnfinished()) {
        setResult(result, true);
        setHasRunLayout(true);
        setStatus('error');
        setError(`Nesting failed while placing parts — kept the ${result.placed} of ${result.requested} placed so far.`);
        return false;
      }
      setResult(result);

      if (result.failureReason === 'plate_too_small') {
        setStatus('error');
        setError(plateTooSmallMessage(largest, usableWidth, usableHeight));
        return false;
      }
      if (result.failureReason === 'no_solution') {
        setStatus('error');
        setError(`No solution found, ${result.placed} of ${result.requested} parts placed.`);
        return false;
      }
      const stopReason = run.stopReason();
      if (stopReason) useNestStore.getState().setRunFinish({ reason: stopReason, seconds: (performance.now() - startedAt) / 1000 });
      setStatus('success');
      return true;
    } catch (err) {
      registerActiveNestCancel(null);
      setStatus('error');
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      isRunningRef.current = false;
      useNestStore.getState().setIsNesting(false);
    }
  }, [setResult]);

  // Cancels whichever `useNest()` instance currently owns the active run —
  // not necessarily this one. Safe to call from an idle instance: a no-op
  // when nothing is running (src/stores/nestStore.ts).
  const cancel = useCallback(() => {
    cancelActiveNestRun();
  }, []);

  return { status, error, generate, cancel, hasRunLayout };
}
