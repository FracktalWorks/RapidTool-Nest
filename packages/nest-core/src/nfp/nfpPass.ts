/**
 * One placement pass: places a sequence of instances sheet by sheet with `findBestFit`, filling hosts' holes as it goes.
 */
import type { Part, Placement, Polygon, SheetConfig } from '../types';
import { boundingBox } from '../geometry/polygon';
import type { Instance } from '../algorithms/placementUtils';
import { NfpCache } from './nfpConstruct';
import { commitPlacement, getBaseSimplifiedOutline, type NfpPassResult, type NfpSheetState } from './nfpCommon';
import { findBestFit } from './placement';
import { type HoleStats, type ExactHoleFill, packLargestIntoHostHoles, rescueIntoHoles } from './holes';

/**
 * One full placement pass over `instances` — the entire body `nestNFP` used
 * to run unconditionally exactly once; now the unit `runPass` below repeats
 * per ordering/scorer/perturbation, sharing `partsById`/
 * `baseSimplifiedCache`/`nfpCache` across every call (none of those three
 * depend on ordering or scoring mode). `usePocketScoring` is threaded
 * straight through to every `findBestFit` call in this pass — see that
 * function's own comment on the dual-scorer non-regression guarantee.
 */
export function runOneNfpPass(
  instances: Instance[],
  parts: Part[],
  partsById: Map<string, Part>,
  usableSheet: SheetConfig,
  epsilon: number,
  baseSimplifiedCache: Map<string, Polygon>,
  nfpCache: NfpCache,
  maxSheets: number,
  usePocketScoring: boolean,
  axisIsWidth: boolean,
  holeStatsByPart: Map<string, HoleStats>,
  holeInnerFitCache: Map<string, Polygon[]>,
  /** Called after each instance is placed, with the sheets so far. Read only: every placement in them is final for this pass, sub-nested ones already before their host. */
  onPlaced?: (sheetsState: readonly NfpSheetState[], placedCount: number) => void,
): NfpPassResult {
  const exactHoleFill: ExactHoleFill = { nfpCache, axisIsWidth, innerFitCache: holeInnerFitCache };
  const sheetsState: NfpSheetState[] = [];
  let placedCount = 0;
  // Instances this pass couldn't place anywhere at all — handed to
  // hole-rescue below as the only candidates it's allowed to try (same
  // shared-shrinking-pool contract `nestBLF.ts`'s own rescue pass uses).
  const unplacedInstances: Instance[] = [];
  // Instances consumed by `packLargestIntoHostHoles` below — by object
  // identity, not partId, since a later index in `instances` might be a
  // DIFFERENT instance of the same partId that's still perfectly eligible
  // for ordinary main-sheet placement. Checked at the top of the loop so an
  // instance pulled into an earlier host's hole (possibly from AHEAD of its
  // own position in `instances`) is never also attempted on the main sheet.
  const consumedByHolePack = new Set<Instance>();
  const hostsAlreadyTouched = new Map<NfpSheetState, Set<Placement>>();
  // Parts with no room left on a sheet (`findBestFit`'s `onNoRoom`). On a large job most instances would otherwise rebuild every full sheet's no-fit region first.
  const noRoom = new Map<NfpSheetState, Set<string>>();

  const recordHostsTouched = (state: NfpSheetState, hosts: Set<Placement>) => {
    if (hosts.size === 0) return;
    const existing = hostsAlreadyTouched.get(state);
    if (existing) for (const h of hosts) existing.add(h);
    else hostsAlreadyTouched.set(state, new Set(hosts));
  };

  for (let idx = 0; idx < instances.length; idx++) {
    const instance = instances[idx];
    if (consumedByHolePack.has(instance)) continue;
    const part = partsById.get(instance.partId);
    if (!part) {
      // Unreachable today (`instances` is always expanded from this same
      // `parts` array), but if that ever changes, an instance must still be
      // accounted for in `requested` vs `placed` — never silently dropped.
      unplacedInstances.push(instance);
      continue;
    }

    const afterHostCommitted = (state: NfpSheetState, hostPlacement: Placement) => {
      if (!part.holes?.length) return;
      const holeStats = holeStatsByPart.get(part.id);
      if (!holeStats) return;
      // O(1) gate: scan for the smallest-by-area remaining candidate WITHOUT
      // building or sorting the real pool array — if even that one can't
      // possibly fit this host's single largest hole (by area, or by bbox in
      // either 0°/90° orientation), nothing else needs trying either, since
      // every other candidate is at least as large by area. Deliberately a
      // heuristic, not exact: checks only the single largest-by-area hole
      // (not every hole), only the smallest-by-area candidate (an oddly
      // elongated small-area part could in theory have a bigger bbox than a
      // compact larger-area one), and only 0°/90° (a free-rotation part may also
      // be tried squared up — see `candidateRotations` — an orientation this
      // gate never checks, which could occasionally still fit).
      // Safe to be this approximate specifically because a FALSE skip here
      // never loses an instance: it just falls through to ordinary main-sheet
      // placement, then `rescueIntoHoles` (end of this same pass) and
      // `backfillTopIntoHoles`/`compactSkylinePeaks` (on the winning pass) —
      // none of which share this gate — so the worst case is a missed inline
      // optimization, never a `requested`/`placed` drop.
      let smallest: Instance | null = null;
      let smallestArea = Infinity;
      for (const inst of unplacedInstances) {
        if (inst.areaValue < smallestArea) {
          smallestArea = inst.areaValue;
          smallest = inst;
        }
      }
      for (let j = idx + 1; j < instances.length; j++) {
        const cand = instances[j];
        if (consumedByHolePack.has(cand)) continue;
        if (cand.areaValue < smallestArea) {
          smallestArea = cand.areaValue;
          smallest = cand;
        }
      }
      if (!smallest) return;
      if (holeStats.maxArea < smallestArea) return;
      const candBbox = boundingBox(smallest.outline);
      const fitsUnrotated = candBbox.width <= holeStats.maxWidth && candBbox.height <= holeStats.maxHeight;
      const fitsRotated = candBbox.height <= holeStats.maxWidth && candBbox.width <= holeStats.maxHeight;
      if (!fitsUnrotated && !fitsRotated) return;

      // "Remaining unplaced" = whatever this pass has already failed to
      // place so far, PLUS whatever it hasn't reached yet in `instances` —
      // area-descending regardless of this pass's own main ordering, since
      // the goal here ("the single largest thing that still fits in this
      // hole") is a different question than whatever heuristic is ordering
      // the main sheet-placement sweep.
      const pool = unplacedInstances
        .concat(instances.slice(idx + 1).filter((i) => !consumedByHolePack.has(i)))
        .sort((a, b) => b.areaValue - a.areaValue);
      if (pool.length === 0) return;
      const packed = packLargestIntoHostHoles(state, hostPlacement, part, pool, partsById, epsilon, baseSimplifiedCache, usableSheet);
      if (packed.length === 0) return;
      placedCount += packed.length;
      for (const inst of packed) {
        consumedByHolePack.add(inst);
        const idxInUnplaced = unplacedInstances.indexOf(inst);
        if (idxInUnplaced !== -1) unplacedInstances.splice(idxInUnplaced, 1);
      }
      recordHostsTouched(state, new Set([hostPlacement]));
    };

    let placedOnExisting = false;
    for (const state of sheetsState) {
      if (noRoom.get(state)?.has(part.id)) continue;
      const fit = findBestFit(state, instance, part, usableSheet, epsilon, baseSimplifiedCache, nfpCache, usePocketScoring, axisIsWidth, undefined, () => {
        const full = noRoom.get(state);
        if (full) full.add(part.id);
        else noRoom.set(state, new Set([part.id]));
      });
      if (fit) {
        commitPlacement(state, instance, fit, getBaseSimplifiedOutline(part, epsilon, baseSimplifiedCache));
        placedCount++;
        placedOnExisting = true;
        afterHostCommitted(state, state.placements[state.placements.length - 1]);
        onPlaced?.(sheetsState, placedCount);
        break;
      }
    }
    if (placedOnExisting) continue;

    let placedOnNewSheet = false;
    if (sheetsState.length < maxSheets) {
      const newSheet: NfpSheetState = { placed: [], placements: [] };
      const fit = findBestFit(newSheet, instance, part, usableSheet, epsilon, baseSimplifiedCache, nfpCache, usePocketScoring, axisIsWidth);
      if (fit) {
        commitPlacement(newSheet, instance, fit, getBaseSimplifiedOutline(part, epsilon, baseSimplifiedCache));
        sheetsState.push(newSheet);
        placedCount++;
        placedOnNewSheet = true;
        afterHostCommitted(newSheet, newSheet.placements[newSheet.placements.length - 1]);
        onPlaced?.(sheetsState, placedCount);
      }
    }
    if (!placedOnNewSheet) unplacedInstances.push(instance);
  }

  for (const state of sheetsState) {
    if (unplacedInstances.length === 0) break;
    const rescued = rescueIntoHoles(state, parts, unplacedInstances, usableSheet, epsilon, baseSimplifiedCache, hostsAlreadyTouched.get(state), exactHoleFill);
    placedCount += rescued.placedCount;
    recordHostsTouched(state, rescued.hostsUsed);
  }

  return { sheetsState, placedCount, hostsAlreadyTouched, unplacedInstances };
}
