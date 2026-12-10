/**
 * The sequence search: how a pass is costed and ranked, the seeded mutations of the placement order, and the late-acceptance hill climb over them.
 */
import type { SheetConfig } from '../types';
import { area, convexHull, FLOAT_EPSILON_MM } from '../geometry/polygon';
import type { Instance } from '../algorithms/placementUtils';
import { HEIGHT_TIE_EPSILON_MM, type NfpPassResult, type NfpSheetState, totalUsedExtent } from './nfpCommon';
import { compareOffcut, offcutCost, type OffcutCost } from './offcut';

/** `(unplacedCount, sheetsUsed, primaryExtent, secondaryExtent)` — all four lower-is-better, compared lexicographically. `unplacedCount` (not raw `placedCount`) so it reads the same direction as the other three ("less of this is better"), per the LAHC optimizer's own framing below. `secondaryExtent` is a tie-break UNDER `primaryExtent`, not a peer to it — the primary goal (matching a competitor's own reported metric, along whichever axis this job treats as primary) always comes first; the secondary extent only ever decides between two arrangements that already tie on everything ahead of it. */
export interface PassCost {
  unplaced: number;
  /** Sum of `areaValue` over every still-unplaced instance — found directly, not assumed: once `unplaced` itself plateaus at some positive constant across LAHC iterations (the common case once a job has 1-2 instances nothing can place anywhere), `compareCost` had NO gradient left at all for `optimizeSequence` to climb — every candidate tied on `unplaced` regardless of which specific unplaced instance the mutation tried moving. This term rewards shrinking the unplaced set by AREA even while its COUNT holds steady, giving the search something real to act on. */
  unplacedArea: number;
  sheets: number;
  primaryExtent: number;
  secondaryExtent: number;
  /** Area-weighted mean bbox-centre position along the primary axis, on the last sheet — see `searchCompare`. */
  gravity: number;
  /** The last sheet's offcut — see `compareCost`. */
  offcut: OffcutCost;
}

/** Same tolerance philosophy as `HEIGHT_TIE_EPSILON_MM`, scaled to an area (mm²) instead of a length — absorbs float noise between two passes over the exact same unplaced set without masking a real difference. */
const UNPLACED_AREA_TIE_EPSILON_MM2 = 1;

/**
 * The last sheet holding parts. Extents are ranked on it alone: earlier
 * sheets are used whole, and taking the furthest extent over every sheet let
 * a full first sheet set it, so layouts of a multi-sheet job all tied
 * whatever their last sheet — the one whose offcut is kept.
 */
function lastUsedSheet(sheetsState: NfpSheetState[]): NfpSheetState[] {
  const last = [...sheetsState].reverse().find((state) => state.placed.length > 0);
  return last ? [last] : [];
}

export function passCost(result: NfpPassResult, requested: number, axisIsWidth: boolean, sheet: SheetConfig): PassCost {
  const last = lastUsedSheet(result.sheetsState);
  return {
    unplaced: requested - result.placedCount,
    unplacedArea: result.unplacedInstances.reduce((sum, inst) => sum + inst.areaValue, 0),
    // Pull-forward empties sheets in place and they are dropped only at assembly.
    sheets: result.sheetsState.filter((state) => state.placed.length > 0).length,
    primaryExtent: totalUsedExtent(last, axisIsWidth),
    secondaryExtent: totalUsedExtent(last, !axisIsWidth),
    gravity: areaWeightedMeanPrimary(result.sheetsState, axisIsWidth),
    offcut: last.length > 0 ? offcutCost(last[0], sheet) : { remnant: sheet.width * sheet.height, stair: 0 },
  };
}

/** Last non-empty sheet only — pooling every sheet would reward moving material onto a later sheet instead of packing the one whose leftover becomes the remnant. */
function areaWeightedMeanPrimary(sheetsState: NfpSheetState[], axisIsWidth: boolean): number {
  const last = [...sheetsState].reverse().find((state) => state.placed.length > 0);
  if (!last) return 0;
  let weighted = 0;
  let total = 0;
  for (const p of last.placed) {
    const a = Math.abs(area(p.trueOutline));
    const centre = axisIsWidth ? (p.bbox.minX + p.bbox.maxX) / 2 : (p.bbox.minY + p.bbox.maxY) / 2;
    weighted += a * centre;
    total += a;
  }
  return total > 0 ? weighted / total : 0;
}

/**
 * What `optimizeSequence` steers by — `compareCost` still decides the result
 * it returns. On the open sheet most layouts tie on `primaryExtent` (one
 * tall part sets it), so a search that only accepts on that has no gradient
 * and stalls. Adding the area-weighted mean position along the primary
 * axis (`gravity`) rewards layouts that pack material toward the sheet's
 * start, which is what eventually pulls the extent down. Measured on a real 34-part job (1250×2500): used length
 * 2026.3 → 1963.9 mm in the default budget. Weighting `gravity` ×0.5 tied
 * ×1; ×2 lost most of the gain. Steering by the offcut `compareCost` ranks
 * by was tried and dropped: its plateaus take the gradient away (fixtures ×9
 * at equal work: two of four seeds left a smaller offcut).
 */
function searchCompare(a: PassCost, b: PassCost): number {
  if (a.unplaced !== b.unplaced) return a.unplaced - b.unplaced;
  if (Math.abs(a.unplacedArea - b.unplacedArea) > UNPLACED_AREA_TIE_EPSILON_MM2) return a.unplacedArea - b.unplacedArea;
  if (a.sheets !== b.sheets) return a.sheets - b.sheets;
  const diff = (a.primaryExtent + a.gravity) - (b.primaryExtent + b.gravity);
  // Float-noise band only — without it, equivalent layouts summed in a
  // different order read as progress and defeat the stall rule. Not
  // `HEIGHT_TIE_EPSILON_MM`: the sub-millimetre `gravity` gains this search
  // steers by would all read as ties (measured: the real job falls back to
  // 2026.3 mm after 28 layouts).
  return Math.abs(diff) > FLOAT_EPSILON_MM ? diff : 0;
}

/**
 * Negative when `a` is better than `b`, positive when worse, `0` on an exact
 * tie. Found via a real regression, caught before this shipped: without
 * `secondaryExtent`, a real U-cavity-threading arrangement (the OTHER part
 * nested inside a much taller neighbor's own cavity) and a "parked off to
 * the side" alternative tied EXACTLY on `(unplaced, sheets, primaryExtent)`
 * — the taller neighbor sets the sheet's own ceiling regardless of where
 * the smaller part goes — so `optimizeSequence`'s own strict-improvement
 * rule for `best` never accepted the (objectively nicer, genuinely more
 * compact) cavity arrangement, even though its own `current` wandered there
 * via LAHC's looser acceptance rule. `secondaryExtent` breaks that tie
 * correctly: a part parked outside its neighbor's footprint always pushes
 * the sheet's own extent along that OTHER axis out further than one nested
 * inside it.
 *
 * Within the length band, the offcut the last sheet leaves (`compareOffcut`)
 * decides before the extent across: where one part fixes the length, it
 * tells a layout whose other parts sit low beside that part from one that
 * strings them out. Ranking the offcut ahead of the length was tried and
 * dropped: it kept a layout 29 mm longer for a 0.001 m² larger offcut, which
 * `settleLastSheet` then did less with (27-part acrylic job, default seed:
 * 2.855 m² against 2.872 with the length first).
 */
export function compareCost(a: PassCost, b: PassCost): number {
  if (a.unplaced !== b.unplaced) return a.unplaced - b.unplaced;
  if (Math.abs(a.unplacedArea - b.unplacedArea) > UNPLACED_AREA_TIE_EPSILON_MM2) return a.unplacedArea - b.unplacedArea;
  if (a.sheets !== b.sheets) return a.sheets - b.sheets;
  if (Math.abs(a.primaryExtent - b.primaryExtent) > HEIGHT_TIE_EPSILON_MM) return a.primaryExtent - b.primaryExtent;
  return compareOffcut(a.offcut, b.offcut) || a.secondaryExtent - b.secondaryExtent;
}

function promoteToFront(ordering: Instance[], toPromote: Instance[]): Instance[] {
  const promotedSet = new Set(toPromote);
  const rest = ordering.filter((inst) => !promotedSet.has(inst));
  return [...toPromote, ...rest];
}

/** Moves `toInsert` to right after whatever currently sits at `afterIndex` (clamped to the ordering's own length) — used by `buildConcaveHostSeeds` to pair a concave host with the largest-area part without disturbing everything else's relative order. */
function insertAfterIndex(ordering: Instance[], toInsert: Instance, afterIndex: number): Instance[] {
  const withoutInsert = ordering.filter((inst) => inst !== toInsert);
  const at = Math.min(afterIndex + 1, withoutInsert.length);
  return [...withoutInsert.slice(0, at), toInsert, ...withoutInsert.slice(at)];
}

/**
 * Deterministic seed orderings tried as `optimizeSequence`'s very first
 * iterations, before any random mutation — found via a real competitor gap:
 * area-descending ordering alone can place a genuinely concave host (e.g.
 * `XY_Stage_Sheetmetal`'s own U-cavity) LATE in the sequence relative to
 * other large parts, so by the time the host is placed, nothing large is
 * left needing its cavity — those parts already landed elsewhere, often at
 * the opposite end of the sheet. Moving the single most-concave instance
 * (`hullArea - area`, largest) toward the FRONT of the sequence gives it a
 * chance to be placed early, so the main search's own candidate pool (which
 * already supports threading into a previously-placed host's concave
 * notch — see the file header's Phase 3 note) gets a real shot at nesting
 * a still-large remaining part inside it.
 *
 * Returns `[]` (no seeding) when nothing in the job is genuinely concave —
 * a seed built from a merely-slightly-concave instance wouldn't expose any
 * real cavity worth testing, and would just cost a pass for no benefit.
 *
 * Exported for `tests/unit/nestNFPScoring.test.ts` only — a direct, isolated
 * unit test of the gating/seed-construction logic, same reasoning as
 * `scoreCandidate`'s own export. Not on the public barrel.
 */
export function buildConcaveHostSeeds(baseOrdering: Instance[]): Instance[][] {
  // `collisionIsConcave` (precomputed per instance, same `CONCAVITY_AREA_RATIO`
  // threshold `findBestFit`'s own collision pre-filter uses) gates
  // ELIGIBILITY — found directly, not assumed: a naive "hullArea > area"
  // check let a nearly-convex part (e.g. a flat plate with only a few bolt
  // holes, hullArea ~1.3% over area) qualify as "the most concave instance,"
  // spending 2-3 real passes seeding a cavity that's too shallow to ever
  // matter. `concavityOf` still ranks WHICH genuinely-concave instance is
  // most worth seeding first, among those that already pass the gate.
  const concaveCandidates = baseOrdering.filter((inst) => inst.collisionIsConcave);
  if (concaveCandidates.length === 0) return [];
  if (baseOrdering.length < 2) return [];
  const concavityOf = (inst: Instance) => Math.abs(area(convexHull(inst.outline))) - inst.areaValue;
  const sortedByConcavity = [...concaveCandidates].sort((a, b) => concavityOf(b) - concavityOf(a));
  const mostConcave = sortedByConcavity[0];
  const secondConcave = sortedByConcavity.find((inst) => inst !== mostConcave && inst.partId !== mostConcave.partId) ?? null;

  const seeds: Instance[][] = [
    promoteToFront(baseOrdering, [mostConcave]), // the concave host first, ahead of everything (including the largest-area part)
    insertAfterIndex(baseOrdering, mostConcave, 0), // the concave host right after whatever's currently first (the largest-area part under area-descending)
  ];
  if (secondConcave) seeds.push(promoteToFront(baseOrdering, [mostConcave, secondConcave])); // both of the two most-concave hosts first, for a job with more than one real cavity
  return seeds;
}

/**
 * Deterministic PRNG (mulberry32) — seeded so every optimizer run, benchmark,
 * and test is byte-for-byte reproducible; this file otherwise has no random
 * behavior anywhere, and the sequence optimizer below is the first thing
 * that needs one.
 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Swap two distinct positions — the cheapest, most general mutation; 50% weight, see `optimizeSequence`'s own comment for the full mix. */
function swapMutation(sequence: Instance[], rand: () => number): Instance[] {
  const next = sequence.slice();
  const i = Math.floor(rand() * next.length);
  let j = Math.floor(rand() * next.length);
  if (j === i) j = (j + 1) % next.length;
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

/**
 * Moves whichever instance sits at the globally highest placed extent ALONG
 * THE PRIMARY AXIS (`bbox.maxX` for a landscape sheet, `bbox.maxY` for
 * portrait — across every sheet) to a random position near the front of
 * the sequence — targets the specific thing that sets `totalUsedExtent`
 * along that axis, on the theory that trying it EARLIER (before the floor
 * below it fills up with other parts) gives it a real shot at interlocking
 * into a concave neighbor instead of being forced to stack on top of
 * whatever's already there. 30% weight.
 */
function promoteTopOffenderMutation(sequence: Instance[], current: NfpPassResult, rand: () => number, axisIsWidth: boolean): Instance[] {
  // Targets the unplaced-area plateau directly (see `PassCost.unplacedArea`'s
  // own comment): while anything is unplaced, trying to move the biggest
  // unplaced offender earlier (before the floor fills up with smaller parts)
  // is a strictly more relevant mutation than chasing the tallest ALREADY-
  // PLACED part — the logic below this branch has nothing to say about
  // unplaced instances at all, since it only ever looks at `state.placed`.
  if (current.unplacedInstances.length > 0) {
    let biggestUnplaced = current.unplacedInstances[0];
    for (const inst of current.unplacedInstances) {
      if (inst.areaValue > biggestUnplaced.areaValue) biggestUnplaced = inst;
    }
    const withoutOffender = sequence.filter((inst) => inst !== biggestUnplaced);
    if (withoutOffender.length !== sequence.length) {
      const quartileLen = Math.max(1, Math.ceil(sequence.length * 0.25));
      const insertAt = Math.floor(rand() * Math.min(quartileLen, withoutOffender.length + 1));
      return [...withoutOffender.slice(0, insertAt), biggestUnplaced, ...withoutOffender.slice(insertAt)];
    }
  }

  let worstPartId: string | null = null;
  let worstPrimary = -Infinity;
  for (const state of current.sheetsState) {
    for (let i = 0; i < state.placed.length; i++) {
      const primary = axisIsWidth ? state.placed[i].bbox.maxX : state.placed[i].bbox.maxY;
      if (primary > worstPrimary) {
        worstPrimary = primary;
        worstPartId = state.placements[i].partId;
      }
    }
  }
  if (worstPartId === null) return sequence.slice();
  const offender = sequence.find((inst) => inst.partId === worstPartId);
  if (!offender) return sequence.slice();
  const promoted = promoteToFront(sequence, [offender]);
  // Not always index 0 — a single promoted-to-front tiny part can fragment
  // the floor (nothing left to anchor a shelf against), same reasoning the
  // old overflow-perturbation design used for its own 3 fixed positions.
  const insertAt = Math.floor(rand() * Math.min(4, promoted.length));
  if (insertAt === 0) return promoted;
  const withoutOffender = promoted.slice(1);
  return [...withoutOffender.slice(0, insertAt), offender, ...withoutOffender.slice(insertAt)];
}

/** Reverses a short (2-4 instance) contiguous run — the only mutation that changes RELATIVE order among several instances at once rather than moving just one. 20% weight. */
function reverseSubsequenceMutation(sequence: Instance[], rand: () => number): Instance[] {
  const next = sequence.slice();
  if (next.length < 2) return next;
  const len = Math.min(next.length, 2 + Math.floor(rand() * 3)); // 2..4
  const start = Math.floor(rand() * (next.length - len + 1));
  const slice = next.slice(start, start + len).reverse();
  next.splice(start, len, ...slice);
  return next;
}

function mutateSequence(sequence: Instance[], current: NfpPassResult, rand: () => number, axisIsWidth: boolean): Instance[] {
  const r = rand();
  if (r < 0.5) return swapMutation(sequence, rand);
  if (r < 0.8) return promoteTopOffenderMutation(sequence, current, rand, axisIsWidth);
  return reverseSubsequenceMutation(sequence, rand);
}

/** Circular-history length for Late Acceptance Hill Climbing — a candidate is accepted if it's no worse than the current state OR no worse than the state from exactly this many iterations ago, letting the search tolerate occasional slightly-worse moves (how LAHC escapes local optima) without needing simulated annealing's own temperature schedule. 5 is LAHC's own commonly-cited starting value, not derived from this job's own numbers — a starting point, not a tuned optimum, same spirit as this file's other constants. */
const LAHC_HISTORY_LENGTH = 5;

/**
 * Stop the LAHC loop early once `best` hasn't improved in this many
 * consecutive iterations — most of a job's achievable improvement is found
 * early; burning the rest of a large budget on a search that's already
 * converged just delays the result for no benefit. Doesn't apply to the
 * time budget itself, only to `optimizeSequence`'s own loop — a job that's
 * still actively improving keeps going right up to the deadline regardless.
 *
 * Scales with job size — found directly, not assumed: a flat `10` cut a
 * real 30+ instance job off after only a few seconds of its full
 * budget, well before the search had actually converged (a larger job's
 * mutation space is bigger, so 10 non-improving tries in a row is far less
 * conclusive evidence of convergence than it is for a 10-instance job).
 */
function lahcStagnationLimit(requested: number): number {
  return requested <= 15 ? 10 : 25;
}

/**
 * Time-budgeted Late Acceptance Hill Climbing over the part PERMUTATION
 * (not the placement search itself, which `runOneNfpPass` still owns
 * unchanged) — replaces the old fixed 2-ordering + overflow-perturbation +
 * bonus-concavity-pass design, found (via a real competitor comparison) to
 * plateau well short of what a real sequence search can reach. Each
 * iteration mutates `current`'s own sequence (50% swap, 30% promote the
 * current pass's own worst-Y offender, 20% reverse a short run — see each
 * mutation's own comment), re-runs the full placement search against it
 * (reusing the SAME shared `NfpCache` passed in — a warm pass measures
 * ~750ms on the real 31-part job, not the ~3s pass #1 pays cold), and
 * accepts it as the new `current` under the standard LAHC rule, judged by
 * `searchCompare`: no worse than `current` OR no worse than
 * `history[iter % L]` (the cost exactly L iterations ago). The global `best` is tracked completely separately from
 * `current` — LAHC's whole point is that `current` can wander to something
 * slightly worse to escape a local optimum, so the actual best-ever result
 * must never be allowed to regress just because the search moved on.
 * Deterministic (`mulberry32(rngSeed)`; 42 unless `NestNFPOptions.seed`
 * is set) so a benchmark or test run is exactly
 * reproducible, not a different result every invocation.
 */
export function optimizeSequence(
  initialSequence: Instance[],
  initialPass: NfpPassResult,
  requested: number,
  deadline: number,
  runPass: (label: string, instances: Instance[]) => NfpPassResult,
  axisIsWidth: boolean,
  sheet: SheetConfig,
  seeds: Instance[][] = [],
  rngSeed = 42,
  now: () => number = Date.now,
  maxLayouts = Infinity,
  onBest?: (pass: NfpPassResult) => void,
  /** Called when the deadline or `maxLayouts` ended the search, not a stall. */
  onLimit?: () => void,
): NfpPassResult {
  const rand = mulberry32(rngSeed);
  let best = initialPass;
  let bestCost = passCost(best, requested, axisIsWidth, sheet);
  let current = initialPass;
  let currentCost = bestCost;
  let currentSequence = initialSequence;
  let bestSearchCost = bestCost;
  const history: PassCost[] = new Array(LAHC_HISTORY_LENGTH).fill(bestCost);
  let iter = 0;
  let sinceImprovement = 0;
  const stagnationLimit = lahcStagnationLimit(requested);

  while (now() < deadline && sinceImprovement < stagnationLimit && iter < maxLayouts) {
    // The first few iterations try `seeds` (deterministic concave-host
    // orderings — see `buildConcaveHostSeeds`) before falling through to
    // random mutation; they go through the exact same acceptance/best-
    // tracking rules as any other candidate, just with a specific starting
    // point instead of a mutation of `currentSequence`.
    const candidateSequence = iter < seeds.length ? seeds[iter] : mutateSequence(currentSequence, current, rand, axisIsWidth);
    const candidatePass = runPass(iter < seeds.length ? `lahc-seed-${iter}` : `lahc-iter-${iter}`, candidateSequence);
    const candidateCost = passCost(candidatePass, requested, axisIsWidth, sheet);

    // Progress on either measure keeps the search alive — the stall rule
    // must not end a search that is still lowering `gravity`.
    const improvesSearch = searchCompare(candidateCost, bestSearchCost) < 0;
    if (improvesSearch) bestSearchCost = candidateCost;
    if (compareCost(candidateCost, bestCost) < 0) {
      best = candidatePass;
      bestCost = candidateCost;
      onBest?.(best);
      sinceImprovement = 0;
    } else if (improvesSearch) {
      sinceImprovement = 0;
    } else {
      sinceImprovement++;
    }

    const historySlot = iter % LAHC_HISTORY_LENGTH;
    if (searchCompare(candidateCost, history[historySlot]) <= 0 || searchCompare(candidateCost, currentCost) <= 0) {
      current = candidatePass;
      currentCost = candidateCost;
      currentSequence = candidateSequence;
    }
    history[historySlot] = currentCost;
    iter++;
  }

  if (sinceImprovement < stagnationLimit) onLimit?.();

  // `compareCost`'s tie bands make it non-transitive: a chain of "better
  // within 1 mm" steps can drift past the starting layout. Enforce the
  // never-worse-than-the-anchor guarantee directly.
  return compareCost(bestCost, passCost(initialPass, requested, axisIsWidth, sheet)) > 0 ? initialPass : best;
}
