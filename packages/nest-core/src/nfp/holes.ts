/**
 * Parts inside other parts' holes: rescue of parts that fit nowhere else, packing the largest hosts' holes during a pass, and the backfill applied to the final layout.
 */
import type { Part, Placement, Polygon, SheetConfig } from '../types';
import { boundingBox, boundingBoxMin, area, rotateAbout, centroid, translate, convexHull } from '../geometry/polygon';
import { effectiveSpacing, spliceSubNestResultsBeforeHosts, instanceTemplateForPart, instancesFromPlacements, type Instance } from '../algorithms/placementUtils';
import { subNestIntoHoles, packInstancesIntoHost, type HostCandidate } from '../algorithms/holeSubNest';
import { bboxesOverlap, buildNfpPlacedInstance, getBaseSimplifiedOutline, outlineBbox, verifyNoRealCollision, type NfpPlacedInstance, type NfpSheetState } from './nfpCommon';
import { fillRegion, type FillCandidate, type FillObstacle } from './containerFill';
import type { NfpCache } from './nfpConstruct';

/**
 * Hole-rescue: tries whatever the main search couldn't place anywhere
 * (`unplacedInstances`, a pool shared across every sheet so a rescued
 * instance is never attempted twice) into the interior holes of instances
 * the main search DID place on this sheet — `holeSubNest.ts`'s own
 * `subNestIntoHoles`, unmodified, the exact function `nestBLF.ts` uses for
 * the same purpose. That module's placement search already works on exact,
 * real outlines (never simplified), so its output needs no extra
 * verification layer — only converting into this file's own
 * `NfpPlacedInstance` bookkeeping shape and splicing into `state` at the
 * cut-order-correct position (`spliceSubNestResultsBeforeHosts`, shared
 * with `nestBLF.ts` so both engines enforce Invariant 1's ordering
 * contract identically).
 *
 * Returns which host placements got used, not just a count — `nestBLF.ts`'s
 * own rescue pass tracks the identical thing (`hostsUsedByRescue`) for the
 * identical reason: `subNestIntoHoles` has no persistent memory of a hole's
 * already-consumed capacity across separate calls, so `backfillTopIntoHoles`
 * below must be told which hosts this pass already put something into, or
 * it could offer that same hole's capacity a second time and double-book it.
 *
 * The shelf packer tries each row only at a hole's bounding-box corner, so a
 * hole with rounded corners — most real DXF holes — takes nothing from it.
 * What it leaves unplaced then gets exact placement (`fillRegion`) in the
 * holes of the hosts it didn't use. Without that, on a sheet with no room
 * beside a holed host, the pass that places the host first places fewer parts
 * than one that leaves the host out, so the search drops the host and its hole
 * never exists. Only here, where it can only add parts: running exact
 * placement inline as each host is placed changed layouts of jobs where every
 * part fits anyway, worse on more seeds than better (#1494, #1499).
 */
export function rescueIntoHoles(
  state: NfpSheetState,
  parts: Part[],
  unplacedInstances: Instance[],
  sheet: SheetConfig,
  epsilon: number,
  baseSimplifiedCache: Map<string, Polygon>,
  hostsAlreadyTouched: Set<Placement> | undefined,
  exact: ExactHoleFill,
): { placedCount: number; hostsUsed: Set<Placement> } {
  if (unplacedInstances.length === 0) return { placedCount: 0, hostsUsed: new Set() };
  // Same reasoning as `backfillTopIntoHoles`'s own `hostsAlreadyTouched`
  // exclusion, applied here too: `packLargestIntoHostHoles` runs earlier in
  // THIS SAME pass's main loop and may have already packed one or more
  // instances into a host's hole — `subNestIntoHoles` has no memory of that
  // (a fresh `packInstancesIntoHost` call per invocation, see that
  // function's own doc comment), so without this filter it can re-discover
  // the same hole as empty and place something directly on top of what's
  // already there. A real collision this caused was confirmed directly
  // (real DXF job, true-outline overlap check) before this fix.
  const availableHosts = hostsAlreadyTouched
    ? state.placements.filter((p) => !hostsAlreadyTouched.has(p))
    : state.placements;
  const results = subNestIntoHoles(availableHosts, parts, unplacedInstances, sheet);
  const hostsUsed = new Set(results.map((r) => r.insertBeforeHost));

  const converted = results.map((r) => {
    const part = parts.find((p) => p.id === r.placement.partId);
    if (!part) throw new Error(`rescueIntoHoles: subNestIntoHoles returned a result for partId "${r.placement.partId}", which isn't in the parts list this nestNFP call was given — this should be unreachable.`);
    const baseSimplified = getBaseSimplifiedOutline(part, epsilon, baseSimplifiedCache);
    const placed = buildNfpPlacedInstance(r.placement.partId, r.placement.rotationDeg, r.placement.x, r.placement.y, part.outline, baseSimplified, part.bendLines !== undefined && part.bendLines.length > 0, instanceTemplateForPart(part).collisionIsConcave);
    return { placed, placement: r.placement, insertBeforeHost: r.insertBeforeHost };
  });
  if (converted.length > 0) spliceSubNestResultsBeforeHosts(state, converted);

  let placedCount = converted.length;
  const partsById = new Map(parts.map((p) => [p.id, p]));
  for (const host of availableHosts) {
    if (unplacedInstances.length === 0) break;
    if (hostsUsed.has(host) || host.nestedInHoleOfPartId) continue;
    const hostPart = partsById.get(host.partId);
    if (!hostPart?.holes?.length) continue;
    const pivot = centroid(hostPart.outline);
    const hostHasBendLines = (hostPart.bendLines?.length ?? 0) > 0;
    const holes = hostPart.holes
      .map((hole, index) => ({ index, polygon: translate(rotateAbout(hole, host.rotationDeg, pivot), host.x, host.y) }))
      .sort((a, b) => Math.abs(area(b.polygon)) - Math.abs(area(a.polygon)));
    const filled: Array<{ placed: NfpPlacedInstance; placement: Placement; insertBeforeHost: Placement }> = [];
    for (const hole of holes) {
      if (unplacedInstances.length === 0) break;
      const packed = fillHoleExactly(state, host, hole.polygon, `${host.partId}|h${hole.index}|${host.rotationDeg}`, hostHasBendLines, unplacedInstances, filled.map((f) => f.placed), partsById, epsilon, baseSimplifiedCache, sheet, exact);
      for (const p of packed) {
        const part = partsById.get(p.partId)!;
        filled.push({
          placed: buildNfpPlacedInstance(p.partId, p.rotationDeg, p.x, p.y, part.outline, getBaseSimplifiedOutline(part, epsilon, baseSimplifiedCache), p.instance.hasBendLines, p.instance.collisionIsConcave),
          placement: { partId: p.partId, x: p.x, y: p.y, rotationDeg: p.rotationDeg, nestedInHoleOfPartId: host.partId },
          insertBeforeHost: host,
        });
      }
    }
    if (filled.length === 0) continue;
    spliceSubNestResultsBeforeHosts(state, filled);
    hostsUsed.add(host);
    placedCount += filled.length;
  }
  return { placedCount, hostsUsed };
}

/** Per-part stats for `packLargestIntoHostHoles`'s own O(1) gate — area and bbox of the single largest-by-area hole only (not every hole), matching what the gate actually checks against. */
export interface HoleStats {
  maxArea: number;
  maxWidth: number;
  maxHeight: number;
}

/** Computed once per `nestNFP` call (every part's holes are fixed geometry, independent of ordering/pass), not per-pass or per-placement. */
export function computeHoleStatsByPart(parts: Part[]): Map<string, HoleStats> {
  const stats = new Map<string, HoleStats>();
  for (const part of parts) {
    if (!part.holes?.length) continue;
    let best: { area: number; width: number; height: number } | null = null;
    for (const hole of part.holes) {
      const holeArea = Math.abs(area(hole));
      if (!best || holeArea > best.area) {
        const { width, height } = boundingBox(hole);
        best = { area: holeArea, width, height };
      }
    }
    if (best) stats.set(part.id, { maxArea: best.area, maxWidth: best.width, maxHeight: best.height });
  }
  return stats;
}

/**
 * Largest-fitting-first hole packing, inline: the moment a holed host is
 * committed during the main placement loop below, immediately try to pack
 * the LARGEST still-unplaced instances (by area — not `backfillTopIntoHoles`'s
 * own topmost-first ordering, a different goal) into its interior holes, so
 * a part big enough to be worth a whole host's hole capacity never even
 * gets a chance to consume separate main-sheet space first. Found via a
 * real competitor comparison: `backfillTopIntoHoles` alone only ever pulled
 * small top-row scraps into a host's hole, leaving most of a large interior
 * hole empty, where a real nesting job wants the single largest part that
 * fits placed there directly (e.g. an electronics plate inside a top
 * plate's own cutout).
 *
 * Calls `packInstancesIntoHost` directly (not `subNestIntoHoles`'s thin
 * per-call wrapper around it) specifically so `PackedInstance.instance`
 * gives back the exact `Instance` object reference each result came from —
 * lets the caller mark it consumed by object identity, with none of
 * `backfillTopIntoHoles`'s own per-partId origin-stack bookkeeping (that
 * workaround exists only because `subNestIntoHoles` discards this
 * reference; calling the lower-level function directly avoids needing it).
 *
 * `pool` is a fresh array built fresh by the caller each time (every
 * instance not yet placed anywhere, area-descending) — this function
 * mutates it via `packInstancesIntoHost`'s own in-place splice contract,
 * but the caller is responsible for reflecting any removal back into the
 * real `unplacedInstances`/`consumed` bookkeeping, since this function has
 * no visibility into which instances the pool was built from.
 */
export function packLargestIntoHostHoles(
  state: NfpSheetState,
  hostPlacement: Placement,
  hostPart: Part,
  pool: Instance[],
  partsById: Map<string, Part>,
  epsilon: number,
  baseSimplifiedCache: Map<string, Polygon>,
  sheet: SheetConfig,
): Instance[] {
  if (!hostPart.holes?.length || pool.length === 0) return [];

  const pivot = centroid(hostPart.outline);
  const hostHasBendLines = (hostPart.bendLines?.length ?? 0) > 0;
  const holeCandidates: HostCandidate[] = hostPart.holes
    .map((hole) => {
      const placedHole = translate(rotateAbout(hole, hostPlacement.rotationDeg, pivot), hostPlacement.x, hostPlacement.y);
      const { width, height } = boundingBox(placedHole);
      return { polygon: placedHole, bboxWidth: width, bboxHeight: height, bboxMin: boundingBoxMin(placedHole), hostHasBendLines };
    })
    .sort((a, b) => b.bboxWidth * b.bboxHeight - a.bboxWidth * a.bboxHeight);

  const results: Array<{ placed: NfpPlacedInstance; placement: Placement; insertBeforeHost: Placement }> = [];
  const packedInstances: Instance[] = [];
  for (const hole of holeCandidates) {
    if (pool.length === 0) break;
    const packed = packInstancesIntoHost(hole, pool, sheet);
    for (const p of packed) {
      const part = partsById.get(p.partId);
      if (!part) throw new Error(`packLargestIntoHostHoles: packInstancesIntoHost returned a result for partId "${p.partId}", which isn't in the parts list this nestNFP call was given — this should be unreachable.`);
      const baseSimplified = getBaseSimplifiedOutline(part, epsilon, baseSimplifiedCache);
      const placedInstance = buildNfpPlacedInstance(
        p.partId,
        p.rotationDeg,
        p.x,
        p.y,
        part.outline,
        baseSimplified,
        part.bendLines !== undefined && part.bendLines.length > 0,
        instanceTemplateForPart(part).collisionIsConcave,
      );
      results.push({
        placed: placedInstance,
        placement: { partId: p.partId, x: p.x, y: p.y, rotationDeg: p.rotationDeg, nestedInHoleOfPartId: hostPlacement.partId },
        insertBeforeHost: hostPlacement,
      });
      packedInstances.push(p.instance);
    }
  }
  if (results.length > 0) spliceSubNestResultsBeforeHosts(state, results);
  return packedInstances;
}

/** What exact hole placement needs from the run: the no-fit cache, the axis it packs along, and inner-fit regions kept across passes. */
export interface ExactHoleFill {
  nfpCache: NfpCache;
  axisIsWidth: boolean;
  innerFitCache: Map<string, Polygon[]>;
}

/** Places what fits from `pool`, largest first, inside one hole of a placed host by exact placement, and removes each placed instance from `pool`. */
function fillHoleExactly(
  state: NfpSheetState,
  host: Placement,
  hole: Polygon,
  regionKey: string,
  hostHasBendLines: boolean,
  pool: Instance[],
  alreadyInHoles: NfpPlacedInstance[],
  partsById: Map<string, Part>,
  epsilon: number,
  baseSimplifiedCache: Map<string, Polygon>,
  sheet: SheetConfig,
  exact: ExactHoleFill,
): Array<{ partId: string; x: number; y: number; rotationDeg: number; instance: Instance }> {
  const holeArea = Math.abs(area(hole));
  const candidates = pool.filter((inst) => inst.areaValue <= holeArea).sort((a, b) => b.areaValue - a.areaValue);
  if (candidates.length === 0) return [];
  const spacing = (a: boolean, b: boolean) => effectiveSpacing(a, b, sheet.spacing, sheet.bendClearance);
  const reach = spacing(true, true);
  const box = outlineBbox(hole);
  const hostPlaced = state.placed[state.placements.indexOf(host)];
  // The host's outline surrounds the hole, so only the hole's own edge (checked by `fillRegion`) bounds a part there.
  const others: NfpSheetState = { placed: [...state.placed.filter((p) => p !== hostPlaced), ...alreadyInHoles], placements: [] };
  const obstacles: FillObstacle[] = others.placed
    .filter((p) => bboxesOverlap(p.bbox, box, reach))
    .map((p) => ({ key: p.partId, rotationDeg: p.rotationDeg, local: p.localSimplifiedOutline, x: p.dx, y: p.dy, hasBendLines: p.hasBendLines }));
  const fillCandidates: FillCandidate[] = candidates.map((inst) => ({
    key: inst.partId,
    outline: inst.outline,
    searchOutline: getBaseSimplifiedOutline(partsById.get(inst.partId)!, epsilon, baseSimplifiedCache),
    rotations: inst.rotations,
    hasBendLines: inst.hasBendLines,
  }));
  const packed: Array<{ partId: string; x: number; y: number; rotationDeg: number; instance: Instance }> = [];
  const rotatedShapes = new Map<string, { outline: Polygon; hull: Polygon }>();
  fillRegion(hole, fillCandidates, obstacles, {
    spacing,
    regionHasBendLines: hostHasBendLines,
    axisIsWidth: exact.axisIsWidth,
    innerFitCache: exact.innerFitCache,
    frame: { key: regionKey, dx: host.x, dy: host.y },
    nfp: (stationary, moving, gap) => exact.nfpCache.getOrCompute(
      { partId: stationary.key, rotationDeg: stationary.rotationDeg, outline: stationary.local },
      { partId: moving.key, rotationDeg: moving.rotationDeg, outline: moving.local },
      gap,
    ),
    isClear: (i, x, y, rotationDeg) => {
      const inst = candidates[i];
      const shapeKey = `${inst.partId}|${rotationDeg}`;
      let shape = rotatedShapes.get(shapeKey);
      if (!shape) {
        const outline = rotateAbout(inst.outline, rotationDeg, centroid(inst.outline));
        shape = { outline, hull: convexHull(outline) };
        rotatedShapes.set(shapeKey, shape);
      }
      return verifyNoRealCollision(shape.outline, shape.hull, inst.collisionIsConcave, inst.hasBendLines, x, y, others, sheet);
    },
    commit: ({ candidate, x, y, rotationDeg }) => {
      const inst = candidates[candidate];
      pool.splice(pool.indexOf(inst), 1);
      const part = partsById.get(inst.partId)!;
      others.placed.push(buildNfpPlacedInstance(inst.partId, rotationDeg, x, y, inst.outline, getBaseSimplifiedOutline(part, epsilon, baseSimplifiedCache), inst.hasBendLines, inst.collisionIsConcave));
      packed.push({ partId: inst.partId, x, y, rotationDeg, instance: inst });
    },
  });
  return packed;
}

/**
 * Hole backfill: unlike `rescueIntoHoles` above (which only ever sees
 * instances nothing could place anywhere), this proactively relocates
 * already-placed *regular* instances into empty interior-hole capacity on
 * every sheet (a cut-out on sheet i takes parts from sheet i or later)
 * even when every instance placed fine on its own — the common
 * case rescue structurally can't help with (a roomy job where everything
 * succeeds outside a hole never reaches rescue's own empty-pool
 * early-return, even with a large hole sitting completely empty; see a real
 * user-reported case: a closed frame's entire interior left 100% empty
 * while parts piled up at the top of the sheet).
 *
 * Candidates are drawn from EVERY sheet, ordered overflow-sheets-first
 * (sheet index descending — draining an overflow sheet can eliminate that
 * whole sheet, a strictly bigger win than shrinking Sheet 1's own used
 * extent) and, within a sheet, primary-axis-first (`bbox.maxX` descending
 * for a landscape sheet, `bbox.maxY` for portrait — `axisIsWidth`, same
 * flag every other Y-primary decision in this file threads through). This
 * ordering is the actual point of the pass: Sheet 1's own reported used
 * extent along the primary axis is set by whichever instance reaches
 * furthest, so backfilling an arbitrary same-size candidate instead of the
 * real offender wouldn't move that number at all, even if it raised
 * density somewhere else on the sheet. A fully-drained overflow sheet is
 * left as an empty entry in
 * `sheetsState` here — `nestNFP`'s own final assembly step filters it out,
 * since this function only tracks placements, not sheet-count accounting.
 *
 * Reuses `subNestIntoHoles` exactly as `rescueIntoHoles` does — same
 * exact-outline containment/clearance search (never the simplified outline
 * the main NFP search uses), same cut-order splice via
 * `spliceSubNestResultsBeforeHosts`. Two things it can't tell `nestNFP` on
 * its own: (1) WHICH of possibly several same-partId candidate placements a
 * given result came from (`SubNestResult` carries no origin reference) —
 * resolved with a per-partId stack of origins built in the same order the
 * candidate pool was fed in, same shape `nestBLF.ts`'s own backfill pass
 * uses; since same-part instances are physically fungible, which specific
 * one gets removed is inconsequential to correctness, only to bookkeeping.
 * (2) Whether a host's hole capacity was already partially consumed by an
 * EARLIER, separate call this same pass made — either `rescueIntoHoles` or
 * `packLargestIntoHostHoles`'s own inline pack. `hostsAlreadyTouched`
 * (passed in from the winning pass) is excluded from this function's own
 * host pool for exactly that reason, mirroring `nestBLF.ts`'s own
 * `hostsUsedByRescue` safeguard (there, only one earlier pass needs
 * excluding; here, two do).
 */
export function backfillTopIntoHoles(
  sheetsState: NfpSheetState[],
  hostsAlreadyTouched: Map<NfpSheetState, Set<Placement>>,
  parts: Part[],
  sheet: SheetConfig,
  epsilon: number,
  baseSimplifiedCache: Map<string, Polygon>,
  axisIsWidth: boolean,
): void {
  // Sheet by sheet, so a cut-out on sheet i only ever takes parts from sheet
  // i or later — moving a part backwards is what can empty a tail sheet.
  for (let hostSheetIdx = 0; hostSheetIdx < sheetsState.length; hostSheetIdx++) {
    backfillSheetHoles(sheetsState, hostSheetIdx, hostsAlreadyTouched.get(sheetsState[hostSheetIdx]), parts, sheet, epsilon, baseSimplifiedCache, axisIsWidth);
  }
}

function backfillSheetHoles(
  sheetsState: NfpSheetState[],
  hostSheetIdx: number,
  hostsAlreadyTouched: Set<Placement> | undefined,
  parts: Part[],
  sheet: SheetConfig,
  epsilon: number,
  baseSimplifiedCache: Map<string, Polygon>,
  axisIsWidth: boolean,
): void {
  const hostSheet = sheetsState[hostSheetIdx];
  const partsById = new Map(parts.map((part) => [part.id, part]));
  const isHost = (placement: Placement) => (partsById.get(placement.partId)?.holes?.length ?? 0) > 0;

  const backfillHosts = hostSheet.placements.filter(
    (p) => isHost(p) && !p.nestedInHoleOfPartId && !hostsAlreadyTouched?.has(p),
  );
  if (backfillHosts.length === 0) return;

  interface Origin {
    sheetIdx: number;
    placementIdx: number;
  }
  const orderedCandidates: Placement[] = [];
  const origins: Origin[] = [];
  for (let si = sheetsState.length - 1; si >= hostSheetIdx; si--) {
    const state = sheetsState[si];
    // A host carrying hole-nested children stays put: moving it alone would
    // leave its children behind on this sheet with no host after them.
    const carriesChildren = new Set<number>();
    for (let i = 0; i < state.placements.length; i++) {
      if (!state.placements[i].nestedInHoleOfPartId) continue;
      const host = state.placements.findIndex((p, j) => j > i && !p.nestedInHoleOfPartId);
      if (host !== -1) carriesChildren.add(host);
    }
    const regular = state.placements
      .map((p, pi) => ({ p, pi }))
      .filter(({ p, pi }) => !p.nestedInHoleOfPartId && !carriesChildren.has(pi));
    regular.sort((a, b) =>
      (axisIsWidth ? state.placed[b.pi].bbox.maxX : state.placed[b.pi].bbox.maxY) -
      (axisIsWidth ? state.placed[a.pi].bbox.maxX : state.placed[a.pi].bbox.maxY));
    for (const { p, pi } of regular) {
      orderedCandidates.push(p);
      origins.push({ sheetIdx: si, placementIdx: pi });
    }
  }
  if (orderedCandidates.length === 0) return;

  const candidateInstances = instancesFromPlacements(orderedCandidates, parts);
  const backfillResults = subNestIntoHoles(backfillHosts, parts, candidateInstances, sheet);
  if (backfillResults.length === 0) return;

  // Same "a placement that's an `insertBeforeHost` target for THIS pass's
  // own results must never also be removed as a candidate" protection
  // `nestBLF.ts`'s own backfill pass uses — a host whose hole is roomy
  // enough to receive something else is, by the same containment check,
  // necessarily also a valid relocation target for anything smaller, so
  // leaving it unprotected risks fabricating a duplicate placement.
  const hostsProposed = new Set(backfillResults.map((r) => r.insertBeforeHost));

  const originsByPartId = new Map<string, Origin[]>();
  for (let i = 0; i < orderedCandidates.length; i++) {
    const placement = orderedCandidates[i];
    if (hostsProposed.has(placement)) continue; // protected as a host target — never a removable origin
    const pool = originsByPartId.get(placement.partId);
    if (pool) pool.push(origins[i]);
    else originsByPartId.set(placement.partId, [origins[i]]);
  }

  const removalsBySheet = new Map<number, Set<number>>();
  const acceptedResults: Array<{ placed: NfpPlacedInstance; placement: Placement; insertBeforeHost: Placement }> = [];
  for (const result of backfillResults) {
    const origin = originsByPartId.get(result.placement.partId)?.pop();
    if (!origin) continue; // no provably-safe original left — drop this relocation, keep the instance where it already is
    const part = partsById.get(result.placement.partId);
    if (!part) throw new Error(`backfillTopIntoHoles: subNestIntoHoles returned a result for partId "${result.placement.partId}", which isn't in the parts list this nestNFP call was given — this should be unreachable.`);
    const baseSimplified = getBaseSimplifiedOutline(part, epsilon, baseSimplifiedCache);
    const placed = buildNfpPlacedInstance(
      result.placement.partId,
      result.placement.rotationDeg,
      result.placement.x,
      result.placement.y,
      part.outline,
      baseSimplified,
      part.bendLines !== undefined && part.bendLines.length > 0,
      instanceTemplateForPart(part).collisionIsConcave,
    );
    let set = removalsBySheet.get(origin.sheetIdx);
    if (!set) {
      set = new Set<number>();
      removalsBySheet.set(origin.sheetIdx, set);
    }
    set.add(origin.placementIdx);
    acceptedResults.push({ placed, placement: result.placement, insertBeforeHost: result.insertBeforeHost });
  }
  if (acceptedResults.length === 0) return;

  for (const [sheetIdx, indices] of removalsBySheet) {
    const state = sheetsState[sheetIdx];
    const newPlacements: Placement[] = [];
    const newPlaced: NfpPlacedInstance[] = [];
    for (let i = 0; i < state.placements.length; i++) {
      if (indices.has(i)) continue;
      newPlacements.push(state.placements[i]);
      newPlaced.push(state.placed[i]);
    }
    state.placements = newPlacements;
    state.placed = newPlaced;
  }

  spliceSubNestResultsBeforeHosts(hostSheet, acceptedResults);
}
