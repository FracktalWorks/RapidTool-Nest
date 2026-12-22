/**
 * NFP (no-fit-polygon) based nesting — the precision-over-speed alternative
 * to `nestBLF.ts`'s shelf packing (docs/PRD.md's v1.1 upgrade). Same
 * `NestResult` contract and rotation convention as `nestBLF`, but
 * genuinely different placement mechanics: every candidate's exact
 * reference-point feasible region is computed directly, by subtracting the
 * union of every already-placed instance's forbidden region (that
 * instance's NFP against the candidate, translated to its own placed
 * position) from the sheet-boundary rectangle. This is what lets a
 * candidate thread into a previously-placed part's own concave notch — the
 * one thing `nestBLF`'s hull-based collision structurally cannot do.
 *
 * No plug-in point exists in `nestBLF.ts` for an alternate placement
 * strategy (its shelf/column state and `runWithInstances` are tightly
 * coupled), so this is a wholly independent top-level function, not a
 * strategy swapped into that file. Both engines are meant to coexist,
 * selected by a user-facing choice — `nestBLF` stays the default.
 *
 * Hole-rescue (instances the main search couldn't place anywhere, tried
 * against the interior holes of instances it DID place) is wired in via
 * the same `holeSubNest.ts` module `nestBLF.ts` uses, unmodified — that
 * module's own placement search already works on exact, real outlines with
 * no simplification involved, so it needs no extra verification layer the
 * way the main NFP search does. Hole BACKFILL (relocating already-placed
 * *regular* instances into Sheet 1's holes even when nothing failed to
 * place — the common case rescue structurally can't help with, since a
 * sheet where everything placed fine never reaches rescue's own
 * empty-pool early-return) is also wired in, as `backfillTopIntoHoles`
 * below — applied once, to the final winning pass only, not per ordering
 * attempt (unlike `nestBLF.ts`'s own equivalent, which runs inside every
 * ordering attempt; not worth the extra cost against this engine's
 * already-tight wall-clock budget, since backfill can only ever improve
 * whatever pass already won the placedCount/sheetCount/usedHeight
 * comparison, never change which pass that is). Shelf-floor-sliver rescue
 * is NOT included — a shelf/column concept with no NFP equivalent. Also
 * not included: `compactSheetPlacementsDownward`
 * — an NFP placement is already touching-tight by construction at the
 * moment it's placed, so a post-hoc "slide down" pass has nothing
 * legitimate left to close, and risks reintroducing float-edge
 * disagreements between two different placement mechanisms.
 *
 * Multi-start (Phase 2): unlike `nestBLF`, where each ordering is cheap
 * enough alone that multi-start is a flat 3x cost, every ordering pass here
 * shares ONE `NfpCache` — since every pass explores the same fixed universe
 * of `(partId, rotation)` pairs regardless of sequence, an NFP computed by
 * an earlier pass is simply reused by every later one, making the anchor
 * pass plus a whole Time-Budgeted LAHC sequence search (see `optimizeSequence`)
 * cost far less than re-deriving every NFP from scratch each iteration.
 * Bounded by a wall-clock time budget (`NestNFPOptions.timeBudgetMs`,
 * default adaptive by instance count — see `defaultTimeBudgetMs`), not an
 * instance-count cutoff: the budget itself is the safety valve against a
 * pathologically large job.
 *
 * Concavity & contact scoring (Phase 3, `findBestFit`): the old rule —
 * lowest-(y, then x) wins, verified in that order, first safe one kept —
 * can't tell a `0°` placement sitting on the floor apart from a `180°` one
 * that tucks deep into a side-facing U-cavity at the same floor Y; nothing
 * in "lowest Y" rewards horizontal compaction or pocket intrusion. Score-
 * First, Verify-Lazy fixes this without paying for it: every rotation's own
 * feasible-region vertices within a cheap band ALONG THE PRIMARY AXIS
 * (`globalMinFeasiblePrimary` .. `+ maxRotationPrimaryExtent`, widened to
 * the largest such extent across every candidate rotation, not just the
 * one being collected — see `maxRotationPrimaryExtent`'s own comment for
 * the real regression this fixed) are collected and scored (bbox-overlap
 * "intrusion" against already-placed neighbors, contact count, primary/
 * secondary extents — all O(k) arithmetic, no polygon collision calls),
 * sorted with `usedPrimaryAfter`/`primaryMax` as the PRIMARY key in every
 * mode (see Phase C's own comment), and only THEN is
 * `verifyNoRealCollision` — the one genuinely expensive, unconditional
 * safety check — run, in that order, stopping at the first safe one. The
 * expensive call still only runs until the first success, same as before;
 * everything scoring adds is cheap bbox math on a candidate pool that's a
 * strict superset of what the old "lowest Y only" rule ever looked at (that
 * rule's own winner is always still in the pool, guaranteed by construction
 * — see `globalMinFeasiblePrimary`'s definition). "PRIMARY" is Y (portrait)
 * or X (landscape) per `sheet.width > sheet.height` — see `findBestFit`'s
 * own `primaryOf` comment for why this is a native in-coordinate-frame
 * flag, never a transform. If
 * every in-band candidate somehow fails verification (the same rare ray-
 * casting-ambiguity edge case `verifyNoRealCollision`'s own comment
 * describes), a fallback exhaustively walks every rotation's full vertex
 * list the old way — completeness (parts placed) must never regress for a
 * quality improvement, even in that edge case.
 */
import type { NestResult, NestSheet, NestStopReason, Part, Polygon, SheetConfig, SqueezeAxis } from '../types';
import { longerSideAxis } from '../algorithms/squeezeAxis';
import { buildInstanceOrderings, usableSheetConfig, expandInstancesRaw, FIRST_PASS_PROGRESS_INTERVAL_MS, ORDERING_STRATEGIES, type Instance } from '../algorithms/placementUtils';
import { nfpEpsilonForSpacing } from './safeSimplify';
import { NfpCache } from './nfpConstruct';
import { ensureClipper2ModuleLoaded } from './clipper2Interop';
import type { NfpPassResult, NfpSheetState } from './nfpCommon';
import { partFitsSheetInSomeRotation } from './placement';
import { backfillTopIntoHoles, computeHoleStatsByPart } from './holes';
import { runOneNfpPass } from './nfpPass';
import { compactSkylinePeaks, END_PASS_GRACE_MS, fillHolesAndPockets, settleLastSheet } from './endPasses';
import { compactEarlierSheets, compactSheet, EARLIER_SHEETS_COMPACTION_SHARE } from './compaction';
import { buildConcaveHostSeeds, optimizeSequence } from './sequenceSearch';
import { compareNestResultCosts, nestResultCost, type NestResultCost } from '../algorithms/resultCost';

/**
 * Default wall-clock budget scales with job size instead of a flat constant
 * — found directly, not assumed: a flat 15s budget (right for a real
 * 31-part job, where the LAHC loop against a warm `NfpCache` genuinely
 * needs that room) made a trivial 2-5 instance auto-routed job wait the
 * full 15s too, even though its whole search space is explored in a tiny
 * fraction of that. Thresholds are starting points, not derived optima,
 * same spirit as this file's other tuned constants. Configurable via
 * `NestNFPOptions.timeBudgetMs` so a caller (or a test) can always override
 * this regardless of job size.
 *
 * Above 15 instances the budget is a ceiling, not a target: the sequence
 * search ends itself once it stalls (`lahcStagnationLimit`), and compaction
 * once its gains get small (`COMPACTION_STALL`). It must be long enough for
 * that to happen — each layout is a full re-placement (seconds cold, under a
 * second warm), and a budget that only fits a handful of them returns
 * whatever luck gave. Measurements: PROGRESS.md, session 42.
 *
 * 72 s: enough for a real 34-part job's search to level off, now that
 * quarter-turn NFP reuse (`NfpCache`) makes each layout cheaper; measured
 * against the earlier budgets in PROGRESS.md (2026-12-03, 2026-12-04).
 * Callers stream progress (`onImprovement`), so the wait shows improving
 * layouts and can be stopped with the best kept.
 */
function defaultTimeBudgetMs(requested: number): number {
  if (requested <= 6) return 1500;
  if (requested <= 15) return 5000;
  return 72000;
}

/** Share of the post-anchor budget the sequence search gets; `compactSheet` gets whatever it leaves (it stops early on a stall). */
const SEQUENCE_SEARCH_BUDGET_SHARE = 0.3;

export interface NestNFPPassTelemetry {
  label: string;
  elapsedMs: number;
  cacheHits: number;
  cacheMisses: number;
  placed: number;
  requested: number;
  sheets: number;
}

export interface NestNFPOptions {
  /** Wall-clock budget, in ms, for the whole multi-start search — see `defaultTimeBudgetMs` for the adaptive-by-job-size default used when this is omitted. Pass #1 always runs regardless of this value (there must always be a real result); every later pass checks the deadline before starting, never mid-pass. */
  timeBudgetMs?: number;
  /** Fires once per ordering/perturbation pass actually run — purely an observability hook (benchmarking, debugging cache amortization), never consulted by `nestNFP` itself. Omit it in production call sites; every existing caller already does. */
  onPassComplete?: (telemetry: NestNFPPassTelemetry) => void;
  /** Time source for the budget, in ms; defaults to `Date.now`. Benchmarks freeze it (`() => 0`) and bound the search with `workLimits` instead. */
  clock?: () => number;
  /** Packs along this axis; omitted, along the sheet's longer side (`height` on a square sheet). */
  squeezeAxis?: SqueezeAxis;
  /**
   * Caps on search work, for reproducible benchmarks: with a frozen `clock`
   * (e.g. `() => 0`) and a fixed `seed`, the same job gives the same layout
   * on any machine. A wall-clock budget can't: the search is chaotic, and
   * one more or one fewer iteration sends it down a different path.
   */
  workLimits?: { layouts?: number; compactionAttempts?: number };
  /**
   * Called with each better layout found while the search runs (the first
   * pass, a better order, a verified compaction) — better by
   * `compareNestResultCosts`, the order a caller ranks layouts by across
   * searches, not the search's own band — so a UI can show progress
   * and keep the best so far if the run is stopped. Every reported layout has
   * passed the true-outline check; the returned result is still final. It
   * skips the hole backfill and peak relocation that only the final result
   * gets, so the returned result can be slightly better than the last report.
   */
  onImprovement?: (result: NestResult) => void;
  /** Seeds the sequence search and compaction. Omitted gives the fixed default streams, so the same job and budget reproduce the same layout; different seeds give independent searches whose best result can be kept. */
  seed?: number;
  /** Called once, just before the result is returned, with why the run ended — see `NestStopReason`. */
  onFinish?: (reason: NestStopReason) => void;
  /**
   * Called while the first pass runs, with its layout so far — a large job's
   * first pass takes minutes on a slow computer, and nothing else reports
   * before it ends. `placed` counts the parts placed so far: the rest aren't
   * placed yet, and may still fit — the pass hasn't ended. Never with every
   * part placed: that layout isn't the result yet. At most once per
   * `firstPassProgressIntervalMs`, and never when the pass ends sooner. Timed
   * by `performance.now`, not `clock`, and only reads the pass, so the search
   * and its result are the same with or without it.
   */
  onFirstPassProgress?: (partial: NestResult) => void;
  /** Least time between `onFirstPassProgress` calls, in ms. Default `FIRST_PASS_PROGRESS_INTERVAL_MS`. */
  firstPassProgressIntervalMs?: number;
}

/**
 * Async — unlike `nestBLF` — because `nfpConstruct.ts`'s Minkowski-sum/
 * offset calls now run through `clipper2-wasm` (`clipper2Interop.ts`),
 * whose WASM module loads asynchronously. Awaited once, here, before any of
 * this function's own (synchronous) placement logic runs; every embind
 * call made after that point is a plain, synchronous function call, so
 * nothing downstream of this await needed to change shape.
 */
export async function nestNFP(parts: Part[], sheet: SheetConfig, options?: NestNFPOptions): Promise<NestResult> {
  await ensureClipper2ModuleLoaded();
  const requested = parts.reduce((sum, p) => sum + Math.max(0, p.quantity), 0);
  if (requested === 0) {
    options?.onFinish?.('converged');
    return { sheets: [], requested: 0, placed: 0, failureReason: 'no_solution' };
  }

  const borderGap = Math.max(0, sheet.borderGap);
  const usableSheet = usableSheetConfig(sheet);
  const maxSheets = Math.max(1, sheet.sheetCount);
  const epsilon = nfpEpsilonForSpacing(sheet.spacing);
  const now = options?.clock ?? Date.now;
  const deadline = now() + (options?.timeBudgetMs ?? defaultTimeBudgetMs(requested));
  // Native axis-aware packing, computed once from the job's own sheet
  // dimensions — a landscape sheet (`width > height`, e.g. a 2500x1250
  // strip-feed job) packs along its own long (X) axis instead of its short
  // (Y) one; a portrait or square sheet keeps the original Y-primary
  // behavior. No coordinate transform and no touching of any part's own
  // `rotationDeg` anywhere — see `findBestFit`'s own `primaryOf` comment
  // for why every Y-primary decision in this file is threaded through this
  // single flag instead.
  const squeezeAxis = options?.squeezeAxis ?? longerSideAxis(sheet);
  const axisIsWidth = squeezeAxis === 'width';

  const partsById = new Map(parts.map((p) => [p.id, p]));
  const holeStatsByPart = computeHoleStatsByPart(parts);
  const baseSimplifiedCache = new Map<string, Polygon>();
  // Shared across every ordering/perturbation pass below — the whole point
  // of multi-start here (unlike `nestBLF`'s, where each ordering is cheap
  // enough alone not to need this): every pass explores the same fixed
  // universe of `(partId, rotation)` pairs, so an NFP computed by an
  // earlier pass is reused by every later one instead of recomputed.
  const nfpCache = new NfpCache();
  // Inner-fit regions of hosts' holes: fixed geometry per shape, rotation and gap, so every pass reuses them.
  const holeInnerFitCache = new Map<string, Polygon[]>();

  // `ORDERING_STRATEGIES[0]` is area-descending, shared with `nestBLF` — the
  // LAHC loop below mutates away from this starting sequence, it doesn't
  // need alternate starting orderings the old design tried separately.
  const areaDescOrdering = expandInstancesRaw(parts).sort(ORDERING_STRATEGIES[0]);
  // Set when a deadline or work limit, not a stage's own stopping rule, ended a stage.
  let limited = false;
  const onLimit = () => {
    limited = true;
  };

  const toNestSheets = (sheetsState: readonly NfpSheetState[]): NestSheet[] =>
    sheetsState
      .filter((state) => state.placements.length > 0)
      .map((state) => ({ placements: state.placements.map((p) => ({ ...p, x: p.x + borderGap, y: p.y + borderGap })) }));

  function runPass(label: string, instances: Instance[], usePocketScoring: boolean, onPlaced?: (sheetsState: readonly NfpSheetState[], placedCount: number) => void): NfpPassResult {
    const t0 = performance.now();
    const before = nfpCache.stats;
    const result = runOneNfpPass(instances, parts, partsById, usableSheet, epsilon, baseSimplifiedCache, nfpCache, maxSheets, usePocketScoring, axisIsWidth, holeStatsByPart, holeInnerFitCache, onPlaced);
    const after = nfpCache.stats;
    options?.onPassComplete?.({
      label,
      elapsedMs: performance.now() - t0,
      cacheHits: after.hits - before.hits,
      cacheMisses: after.misses - before.misses,
      placed: result.placedCount,
      requested,
      sheets: result.sheetsState.length,
    });
    return result;
  }

  // Pass #1 is always area-descending in PURE-BLF mode — the exact
  // pre-Phase-3 (Phase 2) algorithm, unconditionally, regardless of the time
  // budget. This is the non-regression guarantee's anchor: `optimizeSequence`
  // below tracks its own `best` starting from this result, so the final
  // output can never be worse than what this single pass alone would have
  // produced.
  const onFirstPassProgress = options?.onFirstPassProgress;
  const progressInterval = options?.firstPassProgressIntervalMs ?? FIRST_PASS_PROGRESS_INTERVAL_MS;
  let lastProgressAt = performance.now();
  const anchorPass = runPass('area-desc/pure-blf', areaDescOrdering, false, onFirstPassProgress && ((sheetsState, placedCount) => {
    // With every part placed a report would read as finished, but the pass
    // and the end passes still change the layout; `onImprovement` reports it.
    if (placedCount === requested) return;
    const at = performance.now();
    if (at - lastProgressAt < progressInterval) return;
    lastProgressAt = at;
    onFirstPassProgress({ sheets: toNestSheets(sheetsState), requested, placed: placedCount, failureReason: null, squeezeAxis });
  }));
  // Compaction hands over every layout it keeps, and those can rank below
  // what the sequence search already reported, so only a better one is passed
  // on. Ranked as callers rank layouts: the search's 1 mm band can call a
  // layout better that `compareNestResultCosts`'s buckets put behind.
  let reportedCost: NestResultCost | null = null;
  const report = (pass: NfpPassResult) => {
    if (!options?.onImprovement || pass.placedCount === 0) return;
    const layout: NestResult = { sheets: toNestSheets(pass.sheetsState), requested, placed: pass.placedCount, failureReason: null, squeezeAxis };
    const cost = nestResultCost(layout, parts, sheet);
    if (reportedCost && compareNestResultCosts(cost, reportedCost) >= 0) return;
    reportedCost = cost;
    options.onImprovement(layout);
  };
  report(anchorPass);

  // Everything after the anchor pass is pocket-scored — LAHC mutates the
  // SEQUENCE, Phase 3's scoring still decides placement quality within each
  // sequence it tries.
  let best = anchorPass;
  const compactionSeed = options?.seed === undefined ? 1439 : options.seed ^ 0x5bd1e995;
  const onCompacted = options?.onImprovement ? report : undefined;
  if (now() >= deadline) limited = true;
  if (now() < deadline) {
    const concaveHostSeeds = buildConcaveHostSeeds(areaDescOrdering);
    const searchStart = now();
    const sequenceDeadline = searchStart + (deadline - searchStart) * SEQUENCE_SEARCH_BUDGET_SHARE;
    best = optimizeSequence(areaDescOrdering, anchorPass, requested, sequenceDeadline, (label, instances) => runPass(label, instances, true), axisIsWidth, sheet, concaveHostSeeds, options?.seed === undefined ? 42 : options.seed, now, options?.workLimits?.layouts, report, onLimit);
    if (best.sheetsState.length > 1) {
      const compactionStart = now();
      const earlierDeadline = compactionStart + (deadline - compactionStart) * EARLIER_SHEETS_COMPACTION_SHARE;
      best = compactEarlierSheets(best, partsById, parts, usableSheet, epsilon, baseSimplifiedCache, nfpCache, axisIsWidth, earlierDeadline, compactionSeed, now, options?.workLimits?.compactionAttempts, onCompacted, onLimit);
      best = { ...best, sheetsState: best.sheetsState.filter((state) => state.placements.length > 0) };
    }
  }
  // Runs even when the budget is spent (up to END_PASS_GRACE_MS past it): it runs once and can only help.
  fillHolesAndPockets(best, parts, partsById, usableSheet, epsilon, baseSimplifiedCache, nfpCache, axisIsWidth, now, deadline);
  best = { ...best, sheetsState: best.sheetsState.filter((state) => state.placements.length > 0) };
  report(best);
  if (now() < deadline) {
    best = compactSheet(best, best.sheetsState.length - 1, partsById, usableSheet, epsilon, baseSimplifiedCache, nfpCache, axisIsWidth, deadline, compactionSeed, now, options?.workLimits?.compactionAttempts, onCompacted, sheet, onLimit);
  } else {
    limited = true;
  }

  // Applied once, to the final winning pass only — see
  // `backfillTopIntoHoles`'s own comment for why this is deliberately NOT
  // run inside every ordering attempt the way `nestBLF.ts`'s equivalent is.
  backfillTopIntoHoles(best.sheetsState, best.hostsAlreadyTouched, parts, usableSheet, epsilon, baseSimplifiedCache, axisIsWidth);
  const nonEmptySheets = best.sheetsState.filter((state) => state.placements.length > 0);
  // Runs on the FINAL, post-backfill skyline — a backfilled hole can shift
  // which placement is actually the tallest, so this must see the up-to-date
  // picture, not a stale pre-backfill one.
  compactSkylinePeaks(nonEmptySheets, parts, usableSheet, epsilon, baseSimplifiedCache, nfpCache, axisIsWidth);
  if (nonEmptySheets.length > 0) {
    settleLastSheet(nonEmptySheets[nonEmptySheets.length - 1], partsById, usableSheet, sheet, epsilon, baseSimplifiedCache, nfpCache, axisIsWidth, now, Math.max(deadline, now() + END_PASS_GRACE_MS));
  }

  const sheets: NestSheet[] = nonEmptySheets.map((state) => ({
    placements: state.placements.map((p) => ({ ...p, x: p.x + borderGap, y: p.y + borderGap })),
  }));
  const placedCount = best.placedCount;

  let failureReason: NestResult['failureReason'] = null;
  if (placedCount === 0) {
    const anyPartFits = parts.some((p) => {
      if (p.quantity <= 0) return false;
      const instance = buildInstanceOrderings([p])[0]?.[0];
      return instance ? partFitsSheetInSomeRotation(p, instance, usableSheet, epsilon, baseSimplifiedCache) : false;
    });
    failureReason = anyPartFits ? 'no_solution' : 'plate_too_small';
  }

  options?.onFinish?.(limited ? 'time_limit' : 'converged');
  return { sheets, requested, placed: placedCount, failureReason, squeezeAxis };
}
