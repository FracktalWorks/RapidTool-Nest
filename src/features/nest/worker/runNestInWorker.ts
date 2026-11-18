/**
 * Promise-based client wrapper around nest.worker.ts — the Nest step's
 * client-worker compute path (root CLAUDE.md's "Compute architecture":
 * default path, before any RapidTool-Backend overflow). A fresh worker is
 * spawned per nest run and terminated once it responds — nesting is a
 * user-initiated, one-shot action (click "Nest"), not a hot path, so the
 * small per-run spawn cost isn't worth a persistent worker's added
 * lifecycle/cleanup complexity.
 *
 * Returns a `cancel()` alongside the promise — a bare Promise can't be
 * aborted from outside, and running in a real worker (rather than
 * synchronously inline) is what makes cancelling a stuck/huge job possible
 * at all: `cancel()` just terminates the worker outright, something a
 * blocked main thread could never offer.
 */
import type { NestResult, Part, SheetConfig } from '@rapidtool/nest-core';
import type { NestRequest, NestWorkerResponse } from './protocol';

export interface NestRun {
  promise: Promise<NestResult>;
  cancel: () => void;
}

export function runNestInWorker(parts: Part[], sheet: SheetConfig, algorithm?: 'blf' | 'nfp'): NestRun {
  const worker = new Worker(new URL('./nest.worker.ts', import.meta.url), { type: 'module' });
  let settled = false;

  const promise = new Promise<NestResult>((resolve, reject) => {
    worker.onmessage = (event: MessageEvent<NestWorkerResponse>) => {
      if (settled) return;
      settled = true;
      worker.terminate();
      if (event.data.type === 'success') resolve(event.data.result);
      else reject(new Error(event.data.message));
    };
    worker.onerror = (event) => {
      if (settled) return;
      settled = true;
      worker.terminate();
      reject(new Error(event.message || 'Nest worker failed unexpectedly.'));
    };

    const cleanSheet: SheetConfig = {
      width: sheet.width,
      height: sheet.height,
      spacing: sheet.spacing,
      borderGap: sheet.borderGap,
      sheetCount: sheet.sheetCount,
      bendClearance: sheet.bendClearance,
    };
    const request: NestRequest = { parts, sheet: cleanSheet, algorithm };
    worker.postMessage(request);
  });

  const cancel = () => {
    if (settled) return;
    settled = true;
    worker.terminate();
  };

  return { promise, cancel };
}
