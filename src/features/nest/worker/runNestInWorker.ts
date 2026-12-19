/**
 * Promise-based client wrapper around nest.worker.ts — the Nest step's
 * only compute path (root CLAUDE.md's "Compute architecture"). Workers are spawned
 * per nest run and terminated once they respond — nesting is a
 * user-initiated, one-shot action (click "Nest"), not a hot path, so the
 * small per-run spawn cost isn't worth a persistent worker's added
 * lifecycle/cleanup complexity.
 *
 * A `nestNFP` run fans out to several workers, each searching with its own
 * seed for the same time budget, and resolves to the best layout among
 * them. The search's result varies with its random choices and settles well
 * before its deadline, so more independent searches beat more time for one,
 * at no extra waiting. A large job doesn't vary by seed and runs one search
 * (`nfpSearchCount`, src/utils/nestRouting.ts).
 * Only the first worker reports its first pass as it grows: the first pass
 * doesn't depend on the seed, and a view flipping between two axes' partial
 * layouts would show nothing useful.
 * Every other search packs along the sheet's shorter side, so the run keeps
 * whichever axis leaves the larger offcut (`compareNestResultCosts`). Which
 * axis wins shows only in finished layouts — the first pass's offcut
 * doesn't predict it — so the axes split the searches rather than one search
 * choosing early. The first worker uses the default seed and the longer
 * side, so a one-worker run is the same layout a single run always gave.
 *
 * Returns a `cancel()` alongside the promise — a bare Promise can't be
 * aborted from outside, and running in real workers (rather than
 * synchronously inline) is what makes cancelling a stuck/huge job possible
 * at all: `cancel()` terminates every worker outright and hands back the best
 * layout any of them had reported so far, so stopping a long search early
 * still keeps its progress.
 */
import { compareNestResultCosts, longerSideAxis, stripLengthBound, type NestResult, type NestResultCost, type NestStopReason, type SheetConfig, type SqueezeAxis } from '@rapidtool/nest-core';
import { nfpSearchCount } from '@/utils/nestRouting';
import { collapseRigidGroups, type NestablePart } from '@/utils/rigidGroups';
import type { NestRequest, NestWorkerResponse } from './protocol';

export interface NestRun {
  promise: Promise<NestResult>;
  /** Stops every worker; returns the best layout reported so far, or `null` if none yet. `unfinished`: it is a first pass's layout so far — that pass hadn't ended, so the parts missing from it aren't known not to fit. */
  cancel: () => { result: NestResult; unfinished: boolean } | null;
  /**
   * Why the finished run ended: `time_limit` if any search was cut short by
   * its budget, `converged` if every one stopped improving on its own. `null`
   * until the promise resolves, after Stop, or when a search failed.
   */
  stopReason: () => NestStopReason | null;
  /** Whether the resolved layout is a first pass's layout so far — only when its search failed before that pass ended. */
  resolvedUnfinished: () => boolean;
}

/**
 * Least real time between two unfinished first-pass layouts handed to
 * `onProgress`. Drawing one blocks a slow computer's page for about 0.14 s
 * (docs/research/nfp-baseline.md); the newest is still kept for Stop.
 */
const UNFINISHED_PROGRESS_GAP_MS = 2500;

function logicalCores(): number {
  return typeof navigator !== 'undefined' && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : 2;
}

export function runNestInWorker(
  parts: NestablePart[],
  sheet: SheetConfig,
  algorithm?: 'blf' | 'nfp',
  /** Called with each better layout found across all workers while the run continues, and with the first pass's layout so far (`unfinished`, as in `cancel`). */
  onProgress?: (result: NestResult, unfinished: boolean) => void,
  /**
   * Strip (coil) stock (src/utils/stock.ts): one sheet packed along its
   * length (x) only, and an open length (`width: Infinity`) sized to the
   * parts the engines see by `stripLengthBound`.
   */
  options: { strip?: boolean } = {},
): NestRun {
  // A nest-sheet export nests as one rigid block (src/utils/rigidGroups.ts) —
  // the engine only ever sees its proxy, and every caller only its members.
  const { nestParts, expand } = collapseRigidGroups(parts);
  const cleanSheet: SheetConfig = {
    width: options.strip && !Number.isFinite(sheet.width) ? stripLengthBound(nestParts, sheet) : sheet.width,
    height: sheet.height,
    spacing: sheet.spacing,
    borderGap: sheet.borderGap,
    sheetCount: sheet.sheetCount,
    bendClearance: sheet.bendClearance,
  };
  const requested = nestParts.reduce((sum, p) => sum + Math.max(0, p.quantity), 0);
  const count = algorithm === 'nfp' ? nfpSearchCount(requested, logicalCores()) : 1;
  const workers: Worker[] = [];
  let settled = false;
  let stopReason: NestStopReason | null = null;
  let resolved = false;
  let anyFailed = false;
  const longer = longerSideAxis(cleanSheet);
  const shorter: SqueezeAxis = longer === 'width' ? 'height' : 'width';
  const axisOf = (i: number): SqueezeAxis | undefined => {
    if (options.strip) return 'width';
    return algorithm !== 'nfp' ? undefined : i % 2 === 0 ? longer : shorter;
  };
  // Best layout seen from any worker, progress or final, kept per axis and
  // then compared across the two: one axis ranks by used length first, two
  // axes by offcut, and keeping them apart stops a layout along one axis from
  // replacing the other axis's best on a measure that axis isn't ranked by.
  // Equal costs go to the lower worker index, and from one worker a finished
  // layout replaces an unfinished one it ties with: the first pass's last
  // report and the finished pass can be the same layout. It replaces its own
  // unfinished one even when it ranks lower, since that one was never a result.
  type Entry = { result: NestResult; cost: NestResultCost; index: number; unfinished: boolean };
  const bestByAxis = new Map<SqueezeAxis, Entry>();
  let best: Entry | null = null;
  const order = (a: Entry, b: Entry) => compareNestResultCosts(a.cost, b.cost) || a.index - b.index;
  const offer = (result: NestResult, cost: NestResultCost, index: number, unfinished: boolean): boolean => {
    const entry = { result, cost, index, unfinished };
    const kept = bestByAxis.get(cost.squeezeAxis);
    if (kept) {
      const rank = order(entry, kept);
      const finishes = kept.unfinished && !unfinished;
      if (!(finishes && kept.index === index) && (rank > 0 || (rank === 0 && !finishes))) return false;
    }
    bestByAxis.set(cost.squeezeAxis, entry);
    const next = [...bestByAxis.values()].sort(order)[0];
    if (next === best) return false;
    best = next;
    return true;
  };
  let unfinishedShownAt = -Infinity;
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
    let firstError: string | null = null;

    // Resolves once every worker has answered with the best layout seen. An
    // error only rejects the run when no worker reported any layout at all —
    // every progress report already passed the engine's true-outline check.
    const finishOne = () => {
      pending--;
      if (pending > 0 || settled) return;
      settled = true;
      terminateAll();
      if (best) {
        resolved = true;
        resolve(expand(best.result));
      }
      else reject(new Error(firstError ?? 'Nest worker failed unexpectedly.'));
    };

    workers.forEach((worker, i) => {
      let answered = false;
      worker.onmessage = (event: MessageEvent<NestWorkerResponse>) => {
        if (answered || settled) return;
        const data = event.data;
        if (data.type === 'progress') {
          if (!offer(data.result, data.cost, i, data.unfinished)) return;
          if (data.unfinished) {
            const now = performance.now();
            if (now - unfinishedShownAt < UNFINISHED_PROGRESS_GAP_MS) return;
            unfinishedShownAt = now;
          }
          onProgress?.(expand(data.result), data.unfinished);
          return;
        }
        answered = true;
        worker.terminate();
        if (data.type === 'success') {
          offer(data.result, data.cost, i, false);
          stopReason = stopReason === 'time_limit' || data.stopReason === 'time_limit' ? 'time_limit' : 'converged';
        } else {
          firstError ??= data.message;
          anyFailed = true;
        }
        finishOne();
      };
      worker.onerror = (event) => {
        if (answered || settled) return;
        answered = true;
        worker.terminate();
        firstError ??= event.message || 'Nest worker failed unexpectedly.';
        anyFailed = true;
        finishOne();
      };
      const request: NestRequest = { parts: nestParts, sheet: cleanSheet, algorithm, seed: i < 2 ? undefined : i, squeezeAxis: axisOf(i), firstPassProgress: i === 0 };
      worker.postMessage(request);
    });
  });

  const cancel = (): { result: NestResult; unfinished: boolean } | null => {
    if (!settled) {
      settled = true;
      terminateAll();
    }
    const kept: Entry | null = best;
    return kept ? { result: expand(kept.result), unfinished: kept.unfinished } : null;
  };

  return {
    promise,
    cancel,
    stopReason: () => (resolved && !anyFailed ? stopReason : null),
    resolvedUnfinished: () => resolved && (best as Entry | null)?.unfinished === true,
  };
}
