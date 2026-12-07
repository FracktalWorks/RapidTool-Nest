import type { PartMeta } from '../stores/nestStore';
import { nestUnits } from './nestUnits';

/**
 * Above this many requested instances, `nestNFP` is no longer auto-routed to
 * by default. Its search is time-budgeted, but its first pass always runs to
 * the end, so the limit is where that first layout gets too slow to wait for.
 *
 * Measured 2026-12-07 on 1219 × 2438 sheets (spacing 3, border 5, the 72 s
 * budget in CPU time, PROGRESS.md): `nestNFP` beats `nestBLF` at every size
 * tried — 71–74% yield against 55–58%, one to seven fewer sheets. Its first
 * layout arrives in 4–31 s up to 640 instances, but 60–102 s at ~1,200,
 * past the budget itself. `nestBLF` saves no time there either (up to
 * 101 s), so above this limit the real fix is a faster first pass.
 */
export const NFP_AUTO_ROUTE_MAX_INSTANCES = 700;

/** Counted in nesting units — a nest-sheet export is one rigid block to the engine (src/utils/rigidGroups.ts), not its dozens of member parts. */
export function requestedInstances(parts: PartMeta[]): number {
  return nestUnits(parts).reduce((sum, p) => sum + Math.max(0, p.quantity), 0);
}

/** Upper bound on parallel `nestNFP` searches. */
const MAX_NFP_SEARCHES = 4;

/**
 * Above this many instances `nestNFP` runs one search, not several. Parallel
 * searches pay off through seed-to-seed variation, which large jobs don't
 * have: on 1219 × 2438 sheets (2026-12-07, PROGRESS.md) four seeds spread
 * 3.30–3.45 sheets at 153 instances, 6.60–6.65 at 306 and 13.55–13.56 at
 * 612. Past this, extra searches only cost CPU and battery.
 */
export const NFP_PARALLEL_SEARCH_MAX_INSTANCES = 300;

/**
 * How many seeded `nestNFP` searches to run side by side: one per physical
 * core (`logicalCores` counts two per physical core, and two searches sharing
 * one each end measurably worse, PROGRESS.md 2026-12-02), capped, and one
 * for a large job.
 */
export function nfpSearchCount(requested: number, logicalCores: number): number {
  if (requested > NFP_PARALLEL_SEARCH_MAX_INSTANCES) return 1;
  return Math.max(1, Math.min(MAX_NFP_SEARCHES, Math.floor(logicalCores / 2)));
}

/** The one engine choice every full nest run makes, whichever button started it. */
export function resolveNestAlgorithm(parts: PartMeta[], fastNest: boolean): 'blf' | 'nfp' {
  if (fastNest) return 'blf';
  const requested = requestedInstances(parts);
  return requested > 0 && requested <= NFP_AUTO_ROUTE_MAX_INSTANCES ? 'nfp' : 'blf';
}
