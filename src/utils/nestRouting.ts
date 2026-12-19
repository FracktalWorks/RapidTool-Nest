import type { PartMeta } from '../stores/nestStore';
import { nestUnits } from './nestUnits';

/**
 * Above this many requested instances, `nestNFP` is no longer auto-routed to
 * by default. Its search is time-budgeted, but its first pass always runs to
 * the end, so the limit is where the precise engine stops being the better
 * choice to wait for.
 *
 * Measured 2026-12-15 on 1219 × 2438 sheets (spacing 3, border 5, CPU time;
 * docs/research/nfp-baseline.md, #1485): at the 72 s budget `nestNFP`'s first
 * layout takes 18 s at 1,224 instances (fixtures ×72) and 12 s at 1,280
 * (ESICUP mix ×8). Up to the largest jobs measured (3,060 and 3,840
 * instances) it arrives no later than `nestBLF`'s whole run (110 s against
 * 521 s; 109 s against 156 s, both on a shared machine) and uses fewer sheets
 * (69 against 86; 19 against 22). The limit sits at the edge of those
 * measurements, not at a size where `nestBLF` was found to be better.
 *
 * Re-checked 2026-12-18 (#1528), after `nestBLF` stopped retrying full
 * sheets, and both engines show parts within seconds. On the 31-file job
 * (CPU on one core) `nestBLF` takes 44 / 82 / 139 s at 3,007 / 6,014 /
 * 10,013 instances against `nestNFP`'s first pass at 161 / 575 / 1,323 s.
 * Kept at 3,000 for the sheets: at 3,007 `nestNFP` uses 82 against 92, and
 * in the browser on the 4× slower stand-in its whole run on 2,976 ended in
 * 482 s (#1520). Past it, its first pass grows faster than the job: 40
 * minutes and more on that computer.
 */
export const NFP_AUTO_ROUTE_MAX_INSTANCES = 3000;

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
