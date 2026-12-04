import type { PartMeta } from '../stores/nestStore';
import { nestUnits } from './nestUnits';

/**
 * Above this many requested instances, `nestNFP` is no longer auto-routed to
 * by default. Its search is time-budgeted, so only its first pass has to
 * finish regardless of size. Measured on a real 31-file job at quantity ×1–×4
 * (PROGRESS.md, 2026-12-03): 34 instances → 5.9 s, 68 → 8.2 s, 102 → 9.8 s,
 * 136 → 10.9 s — each sheet holds a bounded number of parts, so the cost
 * grows slowly. The old limit of 40 sent a real 47-part job to `nestBLF`,
 * which used 4 sheets (one holding a single part) where `nestNFP` used 3.
 */
export const NFP_AUTO_ROUTE_MAX_INSTANCES = 150;

/** Counted in nesting units — a nest-sheet export is one rigid block to the engine (src/utils/rigidGroups.ts), not its dozens of member parts. */
export function requestedInstances(parts: PartMeta[]): number {
  return nestUnits(parts).reduce((sum, p) => sum + Math.max(0, p.quantity), 0);
}

/** The one engine choice every full nest run makes, whichever button started it. */
export function resolveNestAlgorithm(parts: PartMeta[], fastNest: boolean): 'blf' | 'nfp' {
  if (fastNest) return 'blf';
  const requested = requestedInstances(parts);
  return requested > 0 && requested <= NFP_AUTO_ROUTE_MAX_INSTANCES ? 'nfp' : 'blf';
}
