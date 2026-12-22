/**
 * Nest step's Web Worker adapter — the thin, worker-global-using wrapper
 * around nest-core's pure `nestBLF` (packages/nest-core/CLAUDE.md's
 * isomorphism rule: no `self`/`postMessage` inside the algorithm itself,
 * only in adapters like this one). Moves the actual computation off the
 * main thread — `useNest` previously called `nestBLF` synchronously inline,
 * which meant a large job froze the whole UI with no way to cancel it.
 *
 * `self` is typed via a narrow local interface rather than pulling in the
 * `webworker` lib project-wide: this repo's shared tsconfig already
 * includes `DOM` (for the rest of the app), and `DOM`+`webworker` declare
 * incompatible global `self` types when combined in one TS project — not
 * worth a second tsconfig just for this one file.
 */
import { nestBLF, nestBLFAlong, nestNFP, nestResultCost } from '@rapidtool/nest-core';
import type { NestResult, NestStopReason } from '@rapidtool/nest-core';
import { unpackParts, type NestRequest, type NestWorkerResponse } from './protocol';

interface DedicatedWorkerScope {
  onmessage: ((event: MessageEvent<NestRequest>) => void) | null;
  postMessage: (message: NestWorkerResponse) => void;
}

const ctx = self as unknown as DedicatedWorkerScope;

ctx.onmessage = async (event) => {
  try {
    // `nestNFP` is async (its own `clipper2-wasm` module load), `nestBLF`
    // isn't — `await` on a plain, already-resolved value is a no-op, so this
    // handles both without branching on which path was taken.
    const { sheet, algorithm, seed, squeezeAxis, firstPassProgress } = event.data;
    const parts = unpackParts(event.data.parts);
    let stopReason: NestStopReason = 'converged';
    const onFirstPassProgress = firstPassProgress
      ? (partial: NestResult) => ctx.postMessage({ type: 'progress', result: partial, cost: nestResultCost(partial, parts, sheet), unfinished: partial.placed < partial.requested })
      : undefined;
    const result = algorithm === 'nfp'
      ? await nestNFP(parts, sheet, {
        seed,
        squeezeAxis,
        onFinish: (reason) => {
          stopReason = reason;
        },
        onImprovement: (progress) => ctx.postMessage({ type: 'progress', result: progress, cost: nestResultCost(progress, parts, sheet), unfinished: false }),
        onFirstPassProgress,
      })
      : squeezeAxis ? nestBLFAlong(squeezeAxis, parts, sheet, { onFirstPassProgress }) : nestBLF(parts, sheet, { onFirstPassProgress });
    ctx.postMessage({ type: 'success', result, cost: nestResultCost(result, parts, sheet), stopReason });
  } catch (err) {
    ctx.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
