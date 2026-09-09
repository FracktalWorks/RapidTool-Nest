/**
 * Message shapes between the main thread and nest.worker.ts. Kept separate
 * from the worker/client files themselves so both sides import the same
 * types without importing each other.
 */
import type { NestResult, Part, SheetConfig } from '@rapidtool/nest-core';

export interface NestRequest {
  parts: Part[];
  sheet: SheetConfig;
}

export type NestWorkerResponse = { type: 'success'; result: NestResult } | { type: 'error'; message: string };
