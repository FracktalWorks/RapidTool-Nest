/**
 * Message shapes between the main thread and nest.worker.ts. Kept separate
 * from the worker/client files themselves so both sides import the same
 * types without importing each other.
 */
import type { NestResult, NestResultCost, NestStopReason, Part, SheetConfig, SqueezeAxis } from '@rapidtool/nest-core';

export interface NestRequest {
  parts: Part[];
  sheet: SheetConfig;
  /** `'blf'` (omitted) runs `nestBLF`'s shelf packing; `'nfp'` runs the precision-over-speed `nestNFP` engine — chosen by `resolveNestAlgorithm` (src/utils/nestRouting.ts) for every full run. */
  algorithm?: 'blf' | 'nfp';
  /** `nestNFP` only — see `NestNFPOptions.seed`. Omitted keeps the default search streams. */
  seed?: number;
  /** The axis to pack along — see `NestNFPOptions.squeezeAxis`. Omitted, `nestNFP` packs along the longer side and `nestBLF` compares both axes itself. */
  squeezeAxis?: SqueezeAxis;
  /** Also report the first pass's layout as it grows (`NestNFPOptions.onFirstPassProgress`, `NestBLFOptions.onFirstPassProgress`). */
  firstPassProgress?: boolean;
}

export type NestWorkerResponse =
  /** `stopReason`: why the search ended (`nestBLF` always runs to completion: `converged`). */
  | { type: 'success'; result: NestResult; cost: NestResultCost; stopReason: NestStopReason }
  /**
   * A better layout found mid-search (`nestNFP` only), or a first pass's layout so far (either engine); more messages follow, ending in `success` or `error`.
   * `unfinished`: the first pass's layout so far — that pass hasn't ended, so parts not in it may still fit.
   */
  | { type: 'progress'; result: NestResult; cost: NestResultCost; unfinished: boolean }
  | { type: 'error'; message: string };
