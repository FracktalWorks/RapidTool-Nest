/**
 * Message shapes between the main thread and nest.worker.ts. Kept separate
 * from the worker/client files themselves so both sides import the same
 * types without importing each other.
 */
import type { NestResult, NestResultCost, Part, SheetConfig } from '@rapidtool/nest-core';

export interface NestRequest {
  parts: Part[];
  sheet: SheetConfig;
  /** `'blf'` (omitted) runs `nestBLF`'s shelf packing; `'nfp'` runs the precision-over-speed `nestNFP` engine — chosen by `resolveNestAlgorithm` (src/utils/nestRouting.ts) for every full run. */
  algorithm?: 'blf' | 'nfp';
  /** `nestNFP` only — see `NestNFPOptions.seed`. Omitted keeps the default search streams. */
  seed?: number;
}

export type NestWorkerResponse =
  | { type: 'success'; result: NestResult; cost: NestResultCost }
  /** A better layout found mid-search (`nestNFP` only); more messages follow, ending in `success` or `error`. */
  | { type: 'progress'; result: NestResult; cost: NestResultCost }
  | { type: 'error'; message: string };
