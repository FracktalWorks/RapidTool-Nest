/**
 * Message shapes between the main thread and nest.worker.ts. Kept separate
 * from the worker/client files themselves so both sides import the same
 * types without importing each other.
 */
import type { NestResult, NestResultCost, Part, SheetConfig } from '@rapidtool/nest-core';

export interface NestRequest {
  parts: Part[];
  sheet: SheetConfig;
  /** `'blf'` (omitted) runs `nestBLF`'s shelf packing; `'nfp'` runs the precision-over-speed `nestNFP` engine — auto-routed in by `NestStepContent.tsx` for jobs at or under its own `NFP_AUTO_ROUTE_MAX_INSTANCES` threshold, with a manual "Fast Nest" checkbox to force `'blf'` regardless of job size. */
  algorithm?: 'blf' | 'nfp';
  /** `nestNFP` only — see `NestNFPOptions.seed`. Omitted keeps the default search streams. */
  seed?: number;
}

export type NestWorkerResponse =
  | { type: 'success'; result: NestResult; cost: NestResultCost }
  /** A better layout found mid-search (`nestNFP` only); more messages follow, ending in `success` or `error`. */
  | { type: 'progress'; result: NestResult; cost: NestResultCost }
  | { type: 'error'; message: string };
