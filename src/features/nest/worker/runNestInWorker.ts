/**
 * Promise-based client wrapper around nest.worker.ts — the Nest step's
 * client-worker compute path (root CLAUDE.md's "Compute architecture":
 * default path, before any RapidTool-Backend overflow). Workers are spawned
 * per nest run and terminated once they respond — nesting is a
 * user-initiated, one-shot action (click "Nest"), not a hot path, so the
 * small per-run spawn cost isn't worth a persistent worker's added
 * lifecycle/cleanup complexity.
 *
 * A `nestNFP` run fans out to several workers, each searching with its own
 * seed for the same time budget, and resolves to the best layout among
 * them. The search's result varies with its random choices and settles well
 * before its deadline, so more independent searches beat more time for one,
 * at no extra waiting.
 * The first worker uses the default seed, so a one-worker run is the same
 * layout a single run always gave.
 *
 * Returns a `cancel()` alongside the promise — a bare Promise can't be
 * aborted from outside, and running in real workers (rather than
 * synchronously inline) is what makes cancelling a stuck/huge job possible
 * at all: `cancel()` terminates every worker outright.
 */
import { compareNestResultCosts, type NestResult, type NestResultCost, type SheetConfig } from '@rapidtool/nest-core';
import { collapseRigidGroups, type NestablePart } from '@/utils/rigidGroups';
import type { NestRequest, NestWorkerResponse } from './protocol';

export interface NestRun {
  promise: Promise<NestResult>;
  cancel: () => void;
}

/** Upper bound on parallel `nestNFP` searches. */
const MAX_NFP_WORKERS = 4;

/**
 * One search per physical core. `hardwareConcurrency` counts logical cores,
 * typically two per physical core; two searches sharing a physical core
 * each end measurably worse (PROGRESS.md, 2026-12-02).
 */
function nfpWorkerCount(): number {
  const logical = typeof navigator !== 'undefined' && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : 2;
  return Math.max(1, Math.min(MAX_NFP_WORKERS, Math.floor(logical / 2)));
}

export function runNestInWorker(parts: NestablePart[], sheet: SheetConfig, algorithm?: 'blf' | 'nfp'): NestRun {
  // A nest-sheet export nests as one rigid block (src/utils/rigidGroups.ts) —
  // the engine only ever sees its proxy, and every caller only its members.
  const { nestParts, expand } = collapseRigidGroups(parts);
  const cleanSheet: SheetConfig = {
    width: sheet.width,
    height: sheet.height,
    spacing: sheet.spacing,
    borderGap: sheet.borderGap,
    sheetCount: sheet.sheetCount,
    bendClearance: sheet.bendClearance,
  };
  const count = algorithm === 'nfp' ? nfpWorkerCount() : 1;
  const workers: Worker[] = [];
  let settled = false;
  const terminateAll = () => {
    for (const w of workers) w.terminate();
  };
  try {
    for (let i = 0; i < count; i++) workers.push(new Worker(new URL('./nest.worker.ts', import.meta.url), { type: 'module' }));
  } catch (err) {
    terminateAll();
    throw err;
  }

  const promise = new Promise<NestResult>((resolve, reject) => {
    let pending = count;
    let best: { result: NestResult; cost: NestResultCost; index: number } | null = null;
    let firstError: string | null = null;

    // Resolves once every worker has answered: the best success wins, and an
    // error only rejects the run when no worker succeeded.
    const finishOne = () => {
      pending--;
      if (pending > 0 || settled) return;
      settled = true;
      terminateAll();
      if (best) resolve(expand(best.result));
      else reject(new Error(firstError ?? 'Nest worker failed unexpectedly.'));
    };

    workers.forEach((worker, i) => {
      let answered = false;
      worker.onmessage = (event: MessageEvent<NestWorkerResponse>) => {
        if (answered || settled) return;
        answered = true;
        worker.terminate();
        const data = event.data;
        if (data.type === 'success') {
          // Equal costs go to the lower worker index, so the pick doesn't depend on arrival order.
          const order = best ? compareNestResultCosts(data.cost, best.cost) || i - best.index : -1;
          if (order < 0) best = { result: data.result, cost: data.cost, index: i };
        } else {
          firstError ??= data.message;
        }
        finishOne();
      };
      worker.onerror = (event) => {
        if (answered || settled) return;
        answered = true;
        worker.terminate();
        firstError ??= event.message || 'Nest worker failed unexpectedly.';
        finishOne();
      };
      const request: NestRequest = { parts: nestParts, sheet: cleanSheet, algorithm, seed: i === 0 ? undefined : i };
      worker.postMessage(request);
    });
  });

  const cancel = () => {
    if (settled) return;
    settled = true;
    terminateAll();
  };

  return { promise, cancel };
}
