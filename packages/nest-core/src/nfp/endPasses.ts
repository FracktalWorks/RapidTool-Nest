/**
 * Passes run once on the final layout: moving the parts that set the skyline, filling holes and pockets, and settling the last sheet for its offcut.
 */
import type { Part, Placement, Polygon, SheetConfig } from '../types';
import { boundingBox, boundingBoxMin, area, rotateAbout, centroid, translate, polygonsOverlap, convexHull, FLOAT_EPSILON_MM, CONTACT_TOLERANCE_MM } from '../geometry/polygon';
import { effectiveSpacing, spliceSubNestResultsBeforeHosts, instanceTemplateForPart, type Instance } from '../algorithms/placementUtils';
import { NfpCache } from './nfpConstruct';
import { differencePolygons2 } from './clipper2Interop';
import { fillRegion, type FillCandidate, type FillObstacle } from './containerFill';
import { remnantAreaOfBoxes, stairArea, type RemnantBox } from '../remnant/remnant';
import { OFFCUT_TIE_MM2 } from '../algorithms/resultCost';
import { type Bbox, bboxesOverlap, buildNfpPlacedInstance, getBaseSimplifiedOutline, HEIGHT_TIE_EPSILON_MM, type NfpPassResult, type NfpSheetState, offsetBbox, outlineBbox, sheetBoundaryRange, totalUsedExtent, verifyNoRealCollision } from './nfpCommon';
import { compareOffcut, offcutCost, type OffcutCost, placedBox } from './offcut';
import { findBestFit } from './placement';

/** How many of `sheetsState`'s own top-of-skyline (along whichever axis is primary) placements `compactSkylinePeaks` tries relocating — a real user-reported gap: a single small/narrow part sitting alone at the skyline's peak can hold the WHOLE sheet's used extent up by itself, even though every bigger part below it is already packed tightly. Checking a few, not just the single tallest, since relocating the tallest one can reveal the SECOND-tallest as the new bottleneck in the very same pass. */
const SKYLINE_PEAK_COMPACTION_COUNT = 3;

/**
 * Lightweight post-placement compaction, applied once to the final winning
 * pass (same timing as `backfillTopIntoHoles`, right after it): take the
 * top `SKYLINE_PEAK_COMPACTION_COUNT` highest-placed-ALONG-THE-PRIMARY-AXIS
 * (true-outline) regular placements across EVERY sheet, and for each one,
 * try relocating it via a fresh `findBestFit` call against everything ELSE
 * already placed (every rotation the part's own job configuration allows —
 * never more, see this function's own `instanceTemplateForPart` reuse —
 * including any interior pocket/cavity a DIFFERENT already-placed instance
 * now exposes with this peak temporarily out of the way). Commits the
 * relocation only if the WHOLE arrangement's used extent along the primary
 * axis strictly decreases (or, tied on that, the secondary axis does —
 * same `compareCost` tie-break, same real regression that required it);
 * otherwise reverts the peak to its exact original placement, unchanged.
 *
 * Skips any placement that's hole-nested itself, or that HOSTS a
 * hole-nested child (array-order-adjacency, same convention
 * `backfillTopIntoHoles` already uses) — relocating either would silently
 * break the hole-nest position/cut-order invariant this file otherwise
 * guarantees, and this pass has no mechanism to carry a host's children
 * along with it.
 */
export function compactSkylinePeaks(
  sheetsState: NfpSheetState[],
  parts: Part[],
  usableSheet: SheetConfig,
  epsilon: number,
  baseSimplifiedCache: Map<string, Polygon>,
  nfpCache: NfpCache,
  axisIsWidth: boolean,
): void {
  const partsById = new Map(parts.map((p) => [p.id, p]));

  interface PeakCandidate {
    sheetIdx: number;
    placementRef: Placement;
    truePrimaryExtent: number;
  }
  const peaks: PeakCandidate[] = [];
  for (let si = 0; si < sheetsState.length; si++) {
    const state = sheetsState[si];
    const hostsWithChildren = new Set<Placement>();
    for (let i = 0; i < state.placements.length; i++) {
      if (!state.placements[i].nestedInHoleOfPartId) continue;
      for (let j = i + 1; j < state.placements.length; j++) {
        if (!state.placements[j].nestedInHoleOfPartId) {
          hostsWithChildren.add(state.placements[j]);
          break;
        }
      }
    }
    for (let pi = 0; pi < state.placements.length; pi++) {
      const placement = state.placements[pi];
      if (placement.nestedInHoleOfPartId) continue;
      if (hostsWithChildren.has(placement)) continue;
      const { width, height } = boundingBox(state.placed[pi].trueOutline);
      const min = boundingBoxMin(state.placed[pi].trueOutline);
      const truePrimaryExtent = axisIsWidth ? min.x + width : min.y + height;
      peaks.push({ sheetIdx: si, placementRef: placement, truePrimaryExtent });
    }
  }
  peaks.sort((a, b) => b.truePrimaryExtent - a.truePrimaryExtent);

  for (const peak of peaks.slice(0, SKYLINE_PEAK_COMPACTION_COUNT)) {
    const state = sheetsState[peak.sheetIdx];
    // Re-resolved by object identity, not the original snapshot's numeric
    // index — an earlier peak's own successful relocation on the SAME
    // sheet shifts every later index via splice/push.
    const idx = state.placements.indexOf(peak.placementRef);
    if (idx === -1) continue; // defensive only — distinct object refs should never collide
    const part = partsById.get(peak.placementRef.partId);
    if (!part) continue;

    // Judged on the peak's own sheet: over every sheet, a full earlier sheet
    // sets both extents, and a move that lengthens the last sheet could pass.
    const beforePrimary = totalUsedExtent([state], axisIsWidth);
    const beforeSecondary = totalUsedExtent([state], !axisIsWidth);

    const removedPlacement = state.placements[idx];
    const removedPlaced = state.placed[idx];
    state.placements.splice(idx, 1);
    state.placed.splice(idx, 1);

    const template = instanceTemplateForPart(part);
    const instanceObj: Instance = { partId: part.id, outline: part.outline, ...template };
    const baseSimplified = getBaseSimplifiedOutline(part, epsilon, baseSimplifiedCache);
    const fit = findBestFit(state, instanceObj, part, usableSheet, epsilon, baseSimplifiedCache, nfpCache, true, axisIsWidth);

    let committed = false;
    if (fit) {
      const relocatedPlaced = buildNfpPlacedInstance(part.id, fit.rotationDeg, fit.x, fit.y, part.outline, baseSimplified, instanceObj.hasBendLines, instanceObj.collisionIsConcave);
      state.placements.push({ partId: part.id, x: fit.x, y: fit.y, rotationDeg: fit.rotationDeg });
      state.placed.push(relocatedPlaced);
      // Same secondary-axis tie-break `compareCost` needs, for the
      // identical reason: whenever some OTHER already-placed instance
      // already sets the sheet's own primary-axis ceiling, this peak's own
      // primary extent can be strictly better (nested into a concave
      // neighbor) while the arrangement's total primary extent reports an
      // exact tie — found directly, not assumed, via the same real
      // scenario `compareCost`'s own fix addressed (a part that could nest
      // inside a taller neighbor's cavity vs. one parked beside it).
      const afterPrimary = totalUsedExtent([state], axisIsWidth);
      const improvedPrimary = afterPrimary < beforePrimary - HEIGHT_TIE_EPSILON_MM;
      const tiedPrimary = Math.abs(afterPrimary - beforePrimary) <= HEIGHT_TIE_EPSILON_MM;
      const improvedSecondary = tiedPrimary && totalUsedExtent([state], !axisIsWidth) < beforeSecondary - HEIGHT_TIE_EPSILON_MM;
      if (improvedPrimary || improvedSecondary) {
        committed = true;
      } else {
        state.placements.pop();
        state.placed.pop();
      }
    }
    if (!committed) {
      // Restore the original placement exactly — this placement was
      // neither a host nor a hole-nested child, so its own position in
      // the array never mattered for the cut-order invariant; re-inserting
      // at its original index is just the simplest way to put it back.
      state.placements.splice(idx, 0, removedPlacement);
      state.placed.splice(idx, 0, removedPlaced);
    }
  }
}

const SETTLE_MAX_SWEEPS = 4;

/**
 * Re-places parts on the last sheet when that leaves a better offcut
 * (`compareOffcut`). Once one part fixes the used length (a tall part, say),
 * compaction stops at that length and the parts beside it stay where the
 * search left them, strung out and floating; settling them frees the
 * stepped remnant beside it.
 *
 * Moves, smallest first, each kept only if the sheet gets shorter, or stays
 * as long (within the 1 mm band of where settling started) and its offcut
 * improves:
 * - a part on the staircase alone (a part under the stair can't lower it);
 * - that part with its shadow (the parts beneath it, overlapping it across),
 *   which hold it up and gain nothing moving alone;
 * - once a sweep moves nothing, the band: every part the parts fixing the
 *   length don't cover, re-packed whole.
 * A group is re-placed largest first, each part at the spot leaving the best
 * offcut, or else at the lowest spot. Hole-nested parts and the hosts
 * carrying them stay put. Repeats while a sweep moves something, up to
 * `SETTLE_MAX_SWEEPS`; every part is re-placed by `findBestFit`, so it has
 * passed the true-outline check.
 */
export function settleLastSheet(
  state: NfpSheetState,
  partsById: Map<string, Part>,
  usableSheet: SheetConfig,
  sheet: SheetConfig,
  epsilon: number,
  baseSimplifiedCache: Map<string, Polygon>,
  nfpCache: NfpCache,
  axisIsWidth: boolean,
  now: () => number,
  stopAt: number,
): void {
  // Ranked as `compareCost` ranks the last sheet: used length (within its band), then offcut.
  const usedLength = () => totalUsedExtent([state], axisIsWidth);
  let current = offcutCost(state, sheet);
  let currentLength = usedLength();
  // Accepted moves are judged against the length settling started from, so
  // ties within the band can't add up to a longer sheet.
  const startLength = currentLength;
  const primaryMin = (b: RemnantBox) => (axisIsWidth ? b.minX : b.minY);
  const primaryMax = (b: RemnantBox) => (axisIsWidth ? b.maxX : b.maxY);
  const acrossMin = (b: RemnantBox) => (axisIsWidth ? b.minY : b.minX);
  const acrossMax = (b: RemnantBox) => (axisIsWidth ? b.maxY : b.maxX);

  /**
   * Re-places `group` (largest first) against the rest, each part at the
   * spot leaving the best offcut or at the lowest spot; keeps it when the
   * sheet gets shorter, or stays as long and leaves a better offcut.
   */
  const tryGroup = (group: Placement[], byOffcut: boolean): boolean => {
    const savedPlacements = state.placements.slice();
    const savedPlaced = state.placed.slice();
    const restore = () => {
      state.placements = savedPlacements;
      state.placed = savedPlaced;
    };
    const members = group
      .map((placement) => ({ placement, part: partsById.get(placement.partId) }))
      .filter((m): m is { placement: Placement; part: Part } => m.part !== undefined)
      .sort((a, b) => Math.abs(area(b.part.outline)) - Math.abs(area(a.part.outline)));
    const keep = state.placements.map((p) => !members.some((m) => m.placement === p));
    state.placements = state.placements.filter((_, i) => keep[i]);
    state.placed = state.placed.filter((_, i) => keep[i]);
    for (const { part } of members) {
      if (now() >= stopAt) {
        restore();
        return false;
      }
      const instance: Instance = { partId: part.id, outline: part.outline, ...instanceTemplateForPart(part) };
      const others = state.placed.map((p) => placedBox(p, sheet.borderGap));
      // Past the time limit every candidate ranks equal, so findBestFit falls
      // back to its own cheap order instead of scoring each one.
      const leaves = (b: Bbox): OffcutCost => {
        if (now() >= stopAt) return { remnant: 0, stair: 0 };
        const boxes = [...others, offsetBbox(b, sheet.borderGap, sheet.borderGap)];
        return { remnant: remnantAreaOfBoxes(boxes, sheet), stair: stairArea(boxes) };
      };
      const fit = findBestFit(state, instance, part, usableSheet, epsilon, baseSimplifiedCache, nfpCache, false, axisIsWidth, byOffcut ? leaves : undefined);
      if (!fit) {
        restore();
        return false;
      }
      const baseSimplified = getBaseSimplifiedOutline(part, epsilon, baseSimplifiedCache);
      state.placements.push({ partId: part.id, x: fit.x, y: fit.y, rotationDeg: fit.rotationDeg });
      state.placed.push(buildNfpPlacedInstance(part.id, fit.rotationDeg, fit.x, fit.y, part.outline, baseSimplified, instance.hasBendLines, instance.collisionIsConcave));
    }
    const cost = offcutCost(state, sheet);
    const length = usedLength();
    const shorter = length < currentLength - HEIGHT_TIE_EPSILON_MM;
    const asLong = length <= Math.min(currentLength, startLength) + HEIGHT_TIE_EPSILON_MM;
    if (shorter || (asLong && compareOffcut(cost, current) < 0)) {
      current = cost;
      currentLength = length;
      return true;
    }
    restore();
    return false;
  };
  // Neither rule wins everywhere: the best-offcut spot for one part can block
  // the next, and the lowest spot can lie further out. A move is kept only
  // when it improves, so trying both never loses one.
  const relocate = (group: Placement[]) => tryGroup(group, true) || tryGroup(group, false);

  let bandTried = false;
  for (let sweep = 0; sweep < SETTLE_MAX_SWEEPS; sweep++) {
    const carriers = hostsCarryingChildren(state);
    const movable = new Set(state.placements.filter((p) => !p.nestedInHoleOfPartId && !carriers.has(p)));
    const boxes = state.placed.map((p) => placedBox(p, sheet.borderGap));
    const onStair = state.placements
      .map((placement, i) => ({ placement, box: boxes[i], i }))
      .filter(({ placement, i }) => movable.has(placement) && stairArea(boxes.filter((_, j) => j !== i)) < current.stair - OFFCUT_TIE_MM2)
      .sort((a, b) => primaryMax(b.box) - primaryMax(a.box))
      .map(({ placement }) => placement);

    const shadowOf = (placement: Placement): Placement[] => {
      const box = placedBox(state.placed[state.placements.indexOf(placement)], sheet.borderGap);
      return state.placements.filter((other, j) => {
        if (other === placement || !movable.has(other)) return false;
        const b = placedBox(state.placed[j], sheet.borderGap);
        return primaryMax(b) <= primaryMin(box) + CONTACT_TOLERANCE_MM
          && acrossMin(b) < acrossMax(box) - CONTACT_TOLERANCE_MM
          && acrossMax(b) > acrossMin(box) + CONTACT_TOLERANCE_MM;
      });
    };

    let moved = false;
    for (const placement of onStair) {
      if (now() >= stopAt) return;
      if (!state.placements.includes(placement)) continue;
      if (relocate([placement])) {
        moved = true;
        continue;
      }
      const shadow = shadowOf(placement);
      if (shadow.length > 0 && relocate([placement, ...shadow])) moved = true;
    }
    if (moved) continue;
    if (bandTried) return;
    // Moves of one part and what it rests on are local: two parts can block
    // each other by a millimetre. The band is every part the parts fixing
    // the used length don't cover (beyond their far corners): what lies
    // beside them. Re-packing it whole is what a person does with parts
    // strung out beside a tall one; parts in a pocket stay covered.
    bandTried = true;
    const currentBoxes = state.placed.map((p) => placedBox(p, sheet.borderGap));
    const usedPrimary = Math.max(...currentBoxes.map(primaryMax));
    const setters = currentBoxes.filter((b) => primaryMax(b) >= usedPrimary - HEIGHT_TIE_EPSILON_MM);
    const band = state.placements.filter((p, i) => movable.has(p) && !setters.some((s) => currentBoxes[i].maxX <= s.maxX + CONTACT_TOLERANCE_MM && currentBoxes[i].maxY <= s.maxY + CONTACT_TOLERANCE_MM));
    if (band.length < 2 || !relocate(band)) return;
  }
}

/** A part's regions other parts can sit in, in its own frame. */
interface FillRegions {
  holes: Polygon[];
  /**
   * Convex hull minus search outline, for a genuinely concave part — the
   * space between a U's or an L's arms. Taken from the search outline (grown
   * from the true one) because every later search and compaction keeps parts
   * clear of that. A near-convex part is collision-checked as its hull, so
   * nothing could sit there.
   */
  pockets: Polygon[];
}

/** The hosts carrying hole-nested parts on a sheet: each nested part's next non-nested placement. */
function hostsCarryingChildren(state: NfpSheetState): Set<Placement> {
  const carrying = new Set<Placement>();
  let nextHost: Placement | undefined;
  for (let i = state.placements.length - 1; i >= 0; i--) {
    const p = state.placements[i];
    if (!p.nestedInHoleOfPartId) nextHost = p;
    else if (nextHost) carrying.add(nextHost);
  }
  return carrying;
}

/**
 * Time each end pass (hole-and-pocket fill, settling the last sheet) may run
 * past the search's deadline, so a job whose budget is already spent still
 * gets it — each its own, since compaction can use the budget up between
 * them. Measured on a 680-part job with no budget: the run ends 3.7 s after
 * its first layout.
 */
export const END_PASS_GRACE_MS = 1000;

/**
 * Moves placed parts into the holes and pockets of other placed parts, by
 * exact placement (`fillRegion`). Run once, after the sequence search and
 * before the last sheet's compaction, which then closes up the space the
 * moves freed. Filling inside every search pass slowed each pass and made the
 * order the search tries matter less, so the search found less
 * (docs/research/nfp-baseline.md).
 *
 * A move can only help: a moved part stays inside its host's hole, or inside
 * its host's bounding box, so no sheet reaches further, and the sheet a part
 * leaves can only shrink or empty. Parts come from the last sheet first, largest first, and only ever
 * move to the same or an earlier sheet. A part in a hole becomes the host's
 * child (cut before it, moved and turned with it); a part in a pocket lies
 * outside the host's outline, so it stays an ordinary placement. Mutates `pass`.
 */
export function fillHolesAndPockets(
  pass: NfpPassResult,
  parts: Part[],
  partsById: Map<string, Part>,
  sheet: SheetConfig,
  epsilon: number,
  baseSimplifiedCache: Map<string, Polygon>,
  nfpCache: NfpCache,
  axisIsWidth: boolean,
  now: () => number,
  deadline: number,
): void {
  const stopAt = Math.max(deadline, now() + END_PASS_GRACE_MS);
  const areas = parts.filter((p) => p.quantity > 0).map((p) => Math.abs(area(p.outline)));
  if (areas.length === 0) return;
  // A region smaller than the job's smallest part can never take anything.
  const smallest = Math.min(...areas);
  const big = (r: Polygon) => Math.abs(area(r)) >= smallest;
  const regionsByPart = new Map<string, FillRegions>();
  for (const part of parts) {
    const search = getBaseSimplifiedOutline(part, epsilon, baseSimplifiedCache);
    const holes = (part.holes ?? []).filter(big);
    const pockets = instanceTemplateForPart(part).collisionIsConcave ? differencePolygons2([convexHull(search)], [search]).filter(big) : [];
    if (holes.length > 0 || pockets.length > 0) regionsByPart.set(part.id, { holes, pockets });
  }
  if (regionsByPart.size === 0) return;

  const sheets = pass.sheetsState;
  const spacing = (a: boolean, b: boolean) => effectiveSpacing(a, b, sheet.spacing, sheet.bendClearance);
  const reach = sheet.spacing + (sheet.bendClearance ?? 0);
  const innerFitCache = new Map<string, Polygon[]>();
  // A part moves at most once, so a pass can't shuffle the same part around.
  const moved = new Set<Placement>();
  const carryingBySheet = new Map<NfpSheetState, Set<Placement>>();
  const carryingOn = (st: NfpSheetState) => {
    let set = carryingBySheet.get(st);
    if (!set) {
      set = hostsCarryingChildren(st);
      carryingBySheet.set(st, set);
    }
    return set;
  };

  for (let s = 0; s < sheets.length; s++) {
    const state = sheets[s];
    for (const host of state.placements.filter((p) => !p.nestedInHoleOfPartId && regionsByPart.has(p.partId))) {
      if (!state.placements.includes(host)) continue;
      const hostPart = partsById.get(host.partId)!;
      const regions = regionsByPart.get(host.partId)!;
      const pivot = centroid(hostPart.outline);
      const toWorld = (r: Polygon) => translate(rotateAbout(r, host.rotationDeg, pivot), host.x, host.y);
      const list = [
        ...regions.holes.map((r, i) => ({ polygon: toWorld(r), inHole: true, key: `${host.partId}|h${i}|${host.rotationDeg}` })),
        ...regions.pockets.map((r, i) => ({ polygon: toWorld(r), inHole: false, key: `${host.partId}|p${i}|${host.rotationDeg}` })),
      ];
      for (const region of list) {
        if (now() >= stopAt) return;
        const regionArea = Math.abs(area(region.polygon));
        const box = outlineBbox(region.polygon);
        // `placement` null: an instance the search placed nowhere — first in line, since placing it is the biggest gain.
        const candidates: Array<{ placement: Placement | null; sheetIdx: number; inst: Instance }> = pass.unplacedInstances
          .filter((inst) => inst.areaValue <= regionArea)
          .map((inst) => ({ placement: null, sheetIdx: sheets.length, inst }));
        for (let o = sheets.length - 1; o >= s; o--) {
          const carrying = carryingOn(sheets[o]);
          for (const [pi, p] of sheets[o].placements.entries()) {
            if (p === host || p.nestedInHoleOfPartId || carrying.has(p) || moved.has(p)) continue;
            // Already in this region: moving it only reshuffles the space it would be filling.
            const pPlaced = sheets[o].placed[pi];
            if (o === s && bboxesOverlap(pPlaced.bbox, box, 0) && polygonsOverlap(pPlaced.trueOutline, region.polygon)) continue;
            const part = partsById.get(p.partId)!;
            const inst: Instance = { partId: part.id, outline: part.outline, ...instanceTemplateForPart(part) };
            if (inst.areaValue <= regionArea) candidates.push({ placement: p, sheetIdx: o, inst });
          }
        }
        if (candidates.length === 0) continue;
        candidates.sort((a, b) => b.sheetIdx - a.sheetIdx || b.inst.areaValue - a.inst.areaValue);

        const hostPlaced = state.placed[state.placements.indexOf(host)];
        const hostBox = outlineBbox(hostPlaced.trueOutline);
        const obstacles: FillObstacle[] = state.placed
          .filter((p) => p !== hostPlaced && bboxesOverlap(p.bbox, box, reach))
          .map((p) => ({ key: p.partId, rotationDeg: p.rotationDeg, local: p.localSimplifiedOutline, x: p.dx, y: p.dy, hasBendLines: p.hasBendLines }));
        const fillCandidates: FillCandidate[] = candidates.map((c) => ({
          key: c.inst.partId,
          outline: c.inst.outline,
          searchOutline: getBaseSimplifiedOutline(partsById.get(c.inst.partId)!, epsilon, baseSimplifiedCache),
          rotations: c.inst.rotations,
          hasBendLines: c.inst.hasBendLines,
        }));

        fillRegion(region.polygon, fillCandidates, obstacles, {
          spacing,
          regionHasBendLines: hostPlaced.hasBendLines,
          axisIsWidth,
          innerFitCache,
          frame: { key: region.key, dx: host.x, dy: host.y },
          nfp: (stationary, moving, gap) => nfpCache.getOrCompute(
            { partId: stationary.key, rotationDeg: stationary.rotationDeg, outline: stationary.local },
            { partId: moving.key, rotationDeg: moving.rotationDeg, outline: moving.local },
            gap,
          ),
          isClear: (i, x, y, rotationDeg) => {
            const c = candidates[i];
            // Its own current spot doesn't count; inside a hole, the host's outline covers the part.
            const own = c.placement && c.sheetIdx === s ? state.placed[state.placements.indexOf(c.placement)] : undefined;
            const others: NfpSheetState = { placed: state.placed.filter((q) => q !== own && (!region.inHole || q !== hostPlaced)), placements: [] };
            const pivot = centroid(c.inst.outline);
            const rotated = rotateAbout(c.inst.outline, rotationDeg, pivot);
            const range = sheetBoundaryRange(rotateAbout(fillCandidates[i].searchOutline, rotationDeg, pivot), sheet.width, sheet.height);
            if (!range || x < range.minX - FLOAT_EPSILON_MM || x > range.maxX + FLOAT_EPSILON_MM || y < range.minY - FLOAT_EPSILON_MM || y > range.maxY + FLOAT_EPSILON_MM) return false;
            // A pocket's edge follows the host's grown search outline, so it can reach a hair past the host's
            // true outline; inside the host's true box the move can't push any extent out.
            if (!region.inHole) {
              const b = outlineBbox(translate(rotated, x, y));
              if (b.minX < hostBox.minX - FLOAT_EPSILON_MM || b.maxX > hostBox.maxX + FLOAT_EPSILON_MM || b.minY < hostBox.minY - FLOAT_EPSILON_MM || b.maxY > hostBox.maxY + FLOAT_EPSILON_MM) return false;
            }
            return verifyNoRealCollision(rotated, convexHull(rotated), c.inst.collisionIsConcave, c.inst.hasBendLines, x, y, others, sheet);
          },
          commit: ({ candidate, x, y, rotationDeg }) => {
            const c = candidates[candidate];
            if (c.placement) {
              const origin = sheets[c.sheetIdx];
              const at = origin.placements.indexOf(c.placement);
              origin.placements.splice(at, 1);
              origin.placed.splice(at, 1);
            } else {
              pass.unplacedInstances.splice(pass.unplacedInstances.indexOf(c.inst), 1);
              pass.placedCount++;
            }
            const baseSimplified = getBaseSimplifiedOutline(partsById.get(c.inst.partId)!, epsilon, baseSimplifiedCache);
            const placed = buildNfpPlacedInstance(c.inst.partId, rotationDeg, x, y, c.inst.outline, baseSimplified, c.inst.hasBendLines, c.inst.collisionIsConcave);
            if (region.inHole) {
              const placement: Placement = { partId: c.inst.partId, x, y, rotationDeg, nestedInHoleOfPartId: host.partId };
              spliceSubNestResultsBeforeHosts(state, [{ placed, placement, insertBeforeHost: host }]);
              moved.add(placement);
              carryingOn(state).add(host);
              const touched = pass.hostsAlreadyTouched.get(state);
              if (touched) touched.add(host);
              else pass.hostsAlreadyTouched.set(state, new Set([host]));
            } else {
              const placement: Placement = { partId: c.inst.partId, x, y, rotationDeg };
              state.placements.push(placement);
              state.placed.push(placed);
              moved.add(placement);
            }
          },
        });
      }
    }
  }
}
