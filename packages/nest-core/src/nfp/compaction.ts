/**
 * Strip compaction of a finished sheet (`compactStrip` on the sheet's parts, every accepted layout rebuilt and checked on true outlines), and moving parts forward to empty later sheets.
 */
import type { Part, Placement, Point, Polygon, SheetConfig } from '../types';
import { area, rotateAbout, centroid, translate, convexHull, FLOAT_EPSILON_MM } from '../geometry/polygon';
import { effectiveSpacing, instanceTemplateForPart, instancesFromPlacements, type Instance } from '../algorithms/placementUtils';
import { NfpCache } from './nfpConstruct';
import { unionPolygons2, offsetPolygonOutwardMiter2 } from './clipper2Interop';
import { compactStrip, type CompactionItem, type CompactionShape } from './overlapCompaction';
import { buildNfpPlacedInstance, commitPlacement, getBaseSimplifiedOutline, HEIGHT_TIE_EPSILON_MM, type NfpPassResult, type NfpPlacedInstance, type NfpSheetState, outlineBbox, sheetBoundaryRange, totalUsedExtent, verifyNoRealCollision } from './nfpCommon';
import { compareOffcut, offcutCost } from './offcut';
import { findBestFit } from './placement';
import { mulberry32 } from './sequenceSearch';

/** An angle in degrees, as `[0, 360)`. */
function normalizeDeg(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

/** How far `compactSheet` may nudge a part that misses the spacing by more than `CONTACT_TOLERANCE_MM`, in mm — five times Clipper's 1 µm grid. */
const COMPACTION_NUDGE_MM = 0.005;

const COMPACTION_NUDGE_DIRECTIONS: Array<[number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

/** Marks a compaction item that stands in as its convex hull — see `compactSheet`. */
const HULL_KEY_SUFFIX = '#hull';

/**
 * Compaction stops once this window shortened the strip by less than this
 * share of its length (`CompactionContext.stall`), so a job doesn't hold its
 * cores for the whole budget after it has stopped paying off. It halves the
 * CPU of a typical run for a small density cost on a few hard instances; the
 * sweep that chose these values is in docs/research/nfp-baseline.md.
 */
const COMPACTION_STALL = { windowMs: 10000, ratio: 0.005 };

/** Minimum real time between progress reports from compaction. */
const PROGRESS_REPORT_INTERVAL_MS = 1500;

const ORIGIN: Point = { x: 0, y: 0 };

/**
 * Runs `compactStrip` (overlap-minimisation strip shrinking, see
 * `overlapCompaction.ts`) on sheet `sheetIdx` of `pass` until `deadline`, and
 * returns a new pass with that sheet rebuilt — or `pass` itself when nothing
 * shorter was found or the result fails the true-outline check.
 *
 * A host carrying hole-nested children moves and turns as one rigid group:
 * each child is re-posed with its host, array order (child before host)
 * untouched. Its outline already covers its holes in every NFP, so the
 * children never need their own overlap terms.
 */
export function compactSheet(
  pass: NfpPassResult,
  sheetIdx: number,
  partsById: Map<string, Part>,
  usableSheet: SheetConfig,
  epsilon: number,
  baseSimplifiedCache: Map<string, Polygon>,
  nfpCache: NfpCache,
  axisIsWidth: boolean,
  deadline: number,
  rngSeed: number,
  now: () => number,
  maxAttempts?: number,
  onProgress?: (pass: NfpPassResult) => void,
  /** The whole sheet, given when this is the last sheet: its layouts then rank by the offcut they leave. */
  offcutSheet?: SheetConfig,
  /** Called when the deadline or `maxAttempts` cut the compaction short. */
  onLimit?: () => void,
): NfpPassResult {
  if (sheetIdx < 0 || sheetIdx >= pass.sheetsState.length) return pass;
  if (now() >= deadline) {
    onLimit?.();
    return pass;
  }
  const sheetState = pass.sheetsState[sheetIdx];

  // Index of the host each hole-nested child belongs to (the next non-child).
  const hostOf = new Map<number, number>();
  const hasChildren = new Set<number>();
  for (let i = 0; i < sheetState.placements.length; i++) {
    if (!sheetState.placements[i].nestedInHoleOfPartId) continue;
    for (let j = i + 1; j < sheetState.placements.length; j++) {
      if (!sheetState.placements[j].nestedInHoleOfPartId) {
        hostOf.set(i, j);
        hasChildren.add(j);
        break;
      }
    }
    // A child with no host after it breaks the cut-order contract already — don't move anything.
    if (!hostOf.has(i)) return pass;
  }

  // A host turns with its hole-nested children as one rigid group, so only to
  // angles every child may take too. Locking hosts outright stopped earlier
  // sheets shrinking: hosts are usually a sheet's biggest parts, and turning
  // them is most of what compaction does there.
  const groupRotations = (hostIdx: number): number[] => {
    const host = sheetState.placements[hostIdx];
    const children = [...hostOf]
      .filter(([, h]) => h === hostIdx)
      .map(([c]) => ({ deg: sheetState.placements[c].rotationDeg, allowed: instanceTemplateForPart(partsById.get(sheetState.placements[c].partId)!).rotations }));
    const sameAngle = (a: number, b: number) => {
      const d = Math.abs(normalizeDeg(a) - normalizeDeg(b));
      return Math.min(d, 360 - d) < 1e-6;
    };
    return instanceTemplateForPart(partsById.get(host.partId)!).rotations.filter((deg) => {
      const turn = deg - host.rotationDeg;
      return children.every((c) => c.allowed.some((a) => sameAngle(a, c.deg + turn)));
    });
  };

  // How to build each item key's local shape at any rotation — memoised, so
  // every NFP request for a (key, rotation) pair hands `NfpCache` the
  // identical outline it requires.
  const shapeSource = new Map<string, { base: Polygon; pivot: Point; hull: boolean }>();
  const localShapes = new Map<string, Polygon>();
  const localShape = (key: string, deg: number): Polygon => {
    const memoKey = `${key}|${deg}`;
    let shape = localShapes.get(memoKey);
    if (!shape) {
      const src = shapeSource.get(key)!;
      const rotated = rotateAbout(src.base, deg, src.pivot);
      shape = src.hull ? convexHull(rotated) : rotated;
      localShapes.set(memoKey, shape);
    }
    return shape;
  };

  const items: CompactionItem[] = [];
  const itemPlacementIdx: number[] = [];
  for (let i = 0; i < sheetState.placements.length; i++) {
    if (hostOf.has(i)) continue;
    const placement = sheetState.placements[i];
    const part = partsById.get(placement.partId);
    if (!part) return pass;
    const baseSimplified = getBaseSimplifiedOutline(part, epsilon, baseSimplifiedCache);
    const pivot = centroid(part.outline);
    const rotations = hasChildren.has(i) ? groupRotations(i) : [...instanceTemplateForPart(part).rotations];
    if (!rotations.includes(placement.rotationDeg)) rotations.push(placement.rotationDeg);
    // A near-convex part is collision-checked as its hull (`verifyNoRealCollision`),
    // so the overlap search must see the hull too, or it parks neighbours in
    // notches the final check treats as solid.
    const collisionIsConcave = sheetState.placed[i].collisionIsConcave;
    // Distinct NFP-cache key for the hull stand-in — `NfpCache` keys on (partId, rotation) and rejects a second outline under the same key.
    const key = collisionIsConcave ? part.id : `${part.id}${HULL_KEY_SUFFIX}`;
    shapeSource.set(key, { base: baseSimplified, pivot, hull: !collisionIsConcave });
    const shapes: CompactionShape[] = rotations.map((deg) => {
      const local = localShape(key, deg);
      const bb = outlineBbox(local);
      return { rotationDeg: deg, local, minX: bb.minX, minY: bb.minY, maxX: bb.maxX, maxY: bb.maxY };
    });
    items.push({
      partId: key,
      hasBendLines: sheetState.placed[i].hasBendLines,
      shapes,
      shapeIdx: rotations.indexOf(placement.rotationDeg),
      x: placement.x,
      y: placement.y,
    });
    itemPlacementIdx.push(i);
  }

  // Hull shapes, grown by half the spacing each — the same growth `NfpCache` applies.
  const grownHulls = new Map<string, Polygon>();
  const grownHull = (partId: string, shape: CompactionShape, spacing: number): Polygon => {
    const key = `${partId}|${shape.rotationDeg}|${spacing}`;
    let hull = grownHulls.get(key);
    if (!hull) {
      hull = convexHull(spacing > 0 ? offsetPolygonOutwardMiter2(shape.local, spacing / 2) : shape.local);
      grownHulls.set(key, hull);
    }
    return hull;
  };

  /**
   * Turns compacted item positions into a pass with this sheet rebuilt,
   * or `null` when any part fails the true-outline check.
   */
  const materialize = (compactedItems: CompactionItem[]): NfpPassResult | null => {
    // Rebuild every placement on the sheet in its original array order.
    const newPlacements: Placement[] = sheetState.placements.map((p) => ({ ...p }));
    compactedItems.forEach((item, k) => {
      const i = itemPlacementIdx[k];
      const old = sheetState.placements[i];
      newPlacements[i] = { ...old, x: item.x, y: item.y, rotationDeg: item.shapes[item.shapeIdx].rotationDeg };
    });
    // Each child keeps its pose relative to its host: turned about the host's
    // pivot by the host's turn, then carried by the host's move.
    for (const [child, host] of hostOf) {
      const oldHost = sheetState.placements[host];
      const newHost = newPlacements[host];
      const turn = newHost.rotationDeg - oldHost.rotationDeg;
      const c = sheetState.placements[child];
      const hostPivot = centroid(partsById.get(oldHost.partId)!.outline);
      const childPivot = centroid(partsById.get(c.partId)!.outline);
      const [moved] = rotateAbout([{ x: childPivot.x + c.x, y: childPivot.y + c.y }], turn, { x: hostPivot.x + oldHost.x, y: hostPivot.y + oldHost.y });
      newPlacements[child] = {
        ...c,
        rotationDeg: normalizeDeg(c.rotationDeg + turn),
        x: moved.x + newHost.x - oldHost.x - childPivot.x,
        y: moved.y + newHost.y - oldHost.y - childPivot.y,
      };
    }
    const newPlaced = newPlacements.map((p, i) => {
      const part = partsById.get(p.partId)!;
      const old = sheetState.placed[i];
      return buildNfpPlacedInstance(p.partId, p.rotationDeg, p.x, p.y, part.outline, getBaseSimplifiedOutline(part, epsilon, baseSimplifiedCache), old.hasBendLines, old.collisionIsConcave);
    });

    // The overlap search works on simplified outlines; the exact true-outline
    // check (`verifyNoRealCollision`) is still the final word, part by part.
    // Hole-nested children aren't checked separately: each sits inside its
    // host's outer outline, which both the NFPs and `polygonsOverlap`'s
    // containment test treat as solid, so clearing the host clears its children.
    const free: NfpSheetState = { placed: [], placements: [] };
    const fits = (p: NfpPlacedInstance, dx: number, dy: number, localTrue: Polygon, localHull: Polygon): boolean => {
      const range = sheetBoundaryRange(p.localSimplifiedOutline, usableSheet.width, usableSheet.height);
      if (!range || dx < range.minX - FLOAT_EPSILON_MM || dx > range.maxX + FLOAT_EPSILON_MM || dy < range.minY - FLOAT_EPSILON_MM || dy > range.maxY + FLOAT_EPSILON_MM) return false;
      return verifyNoRealCollision(localTrue, localHull, p.collisionIsConcave, p.hasBendLines, dx, dy, free, usableSheet);
    };
    for (const i of itemPlacementIdx) {
      let p = newPlaced[i];
      const localTrue = translate(p.trueOutline, -p.dx, -p.dy);
      const localHull = convexHull(localTrue);
      if (!fits(p, p.dx, p.dy, localTrue, localHull)) {
        // Compaction leaves parts at exact contact on simplified outlines, so
        // a true gap can still miss the spacing by more than
        // CONTACT_TOLERANCE_MM (which `fits` already allows). One such pair
        // used to discard the whole compacted layout; a nudge of a few µm
        // clears it, and a part that needs more fails as before.
        const base = p;
        const nudge = COMPACTION_NUDGE_DIRECTIONS.find(([ux, uy]) => fits(base, base.dx + ux * COMPACTION_NUDGE_MM, base.dy + uy * COMPACTION_NUDGE_MM, localTrue, localHull));
        if (!nudge) return null;
        const ndx = nudge[0] * COMPACTION_NUDGE_MM;
        const ndy = nudge[1] * COMPACTION_NUDGE_MM;
        const part = partsById.get(p.partId)!;
        p = buildNfpPlacedInstance(p.partId, p.rotationDeg, p.dx + ndx, p.dy + ndy, part.outline, getBaseSimplifiedOutline(part, epsilon, baseSimplifiedCache), p.hasBendLines, p.collisionIsConcave);
        newPlaced[i] = p;
        newPlacements[i] = { ...newPlacements[i], x: p.dx, y: p.dy };
        // A host's children move with it by the same few µm.
        for (const [child, host] of hostOf) {
          if (host !== i) continue;
          const c = newPlacements[child];
          const childPart = partsById.get(c.partId)!;
          newPlacements[child] = { ...c, x: c.x + ndx, y: c.y + ndy };
          newPlaced[child] = buildNfpPlacedInstance(c.partId, c.rotationDeg, c.x + ndx, c.y + ndy, childPart.outline, getBaseSimplifiedOutline(childPart, epsilon, baseSimplifiedCache), newPlaced[child].hasBendLines, newPlaced[child].collisionIsConcave);
        }
      }
      free.placed.push(p);
      free.placements.push(newPlacements[i]);
    }

    const state: NfpSheetState = { placed: newPlaced, placements: newPlacements };
    const sheetsState = pass.sheetsState.slice();
    sheetsState[sheetIdx] = state;
    // `hostsAlreadyTouched` is keyed by state and placement identity — carry it over to the rebuilt objects.
    const hostsAlreadyTouched = new Map(pass.hostsAlreadyTouched);
    const touched = hostsAlreadyTouched.get(sheetState);
    hostsAlreadyTouched.delete(sheetState);
    if (touched) {
      const remapped = new Set<Placement>();
      sheetState.placements.forEach((p, i) => {
        if (touched.has(p)) remapped.add(newPlacements[i]);
      });
      hostsAlreadyTouched.set(state, remapped);
    }
    return { sheetsState, placedCount: pass.placedCount, hostsAlreadyTouched, unplacedInstances: pass.unplacedInstances };
  };

  let lastReportAt = -Infinity;
  // compactStrip keeps the shortest layout to shrink further, but one
  // shorter by less than the tie band can be wider, so the result is the
  // best-ranked layout that passed `materialize` — `pass` itself until one beats it.
  const rankOf = (p: NfpPassResult) => ({
    primary: totalUsedExtent([p.sheetsState[sheetIdx]], axisIsWidth),
    secondary: totalUsedExtent([p.sheetsState[sheetIdx]], !axisIsWidth),
    offcut: offcutSheet ? offcutCost(p.sheetsState[sheetIdx], offcutSheet) : null,
  });
  let kept = pass;
  let keptRank = rankOf(pass);
  const relativeNfps = new Map<string, Polygon[]>();
  compactStrip(items, {
    sheetWidth: usableSheet.width,
    sheetHeight: usableSheet.height,
    axisIsWidth,
    nfp: (stationary, moving, spacing) => {
      if (stationary.partId.endsWith(HULL_KEY_SUFFIX) && moving.partId.endsWith(HULL_KEY_SUFFIX)) {
        // Two convex shapes: A ⊕ (−B) is the hull of the vertex differences —
        // no Clipper call, and already a single merged region.
        const a = grownHull(stationary.partId, stationary.shape, spacing);
        const b = grownHull(moving.partId, moving.shape, spacing);
        const diffs: Point[] = [];
        for (const p of a) for (const q of b) diffs.push({ x: p.x - q.x, y: p.y - q.y });
        const hull = convexHull(diffs);
        return [area(hull) < 0 ? [...hull].reverse() : hull];
      }
      // Rotation-equivariant: with S at r1 and M at r2 (each rotated about its
      // own pivot), NFP = R(r1)·N + (pS − pM), where N is the NFP of S at 0°
      // and M at r2 − r1, shifted by −(pS − pM). One Minkowski sum per
      // rotation difference serves every (r1, r2) pair with that difference.
      const r1 = stationary.shape.rotationDeg;
      const delta = (((moving.shape.rotationDeg - r1) % 360) + 360) % 360;
      const pS = shapeSource.get(stationary.partId)!.pivot;
      const pM = shapeSource.get(moving.partId)!.pivot;
      const relKey = `${stationary.partId}|${moving.partId}|${delta}|${spacing}`;
      let rel = relativeNfps.get(relKey);
      if (!rel) {
        // Merged once: the raw Minkowski output can be several overlapping
        // paths, and depth must be measured to the union's boundary.
        rel = unionPolygons2(nfpCache.getOrCompute(
          { partId: stationary.partId, rotationDeg: 0, outline: localShape(stationary.partId, 0) },
          { partId: moving.partId, rotationDeg: delta, outline: localShape(moving.partId, delta) },
          spacing,
        )).map((path) => translate(path, pM.x - pS.x, pM.y - pS.y));
        relativeNfps.set(relKey, rel);
      }
      return rel.map((path) => translate(rotateAbout(path, r1, ORIGIN), pS.x - pM.x, pS.y - pM.y));
    },
    spacing: (a, b) => effectiveSpacing(a, b, usableSheet.spacing, usableSheet.bendClearance),
    rand: mulberry32(rngSeed),
    deadline,
    now,
    maxAttempts,
    stall: COMPACTION_STALL,
    onLimit,
    accept: (candidate) => {
      const built = materialize(candidate);
      if (!built) return false;
      const rank = rankOf(built);
      const shorter = rank.primary < keptRank.primary - HEIGHT_TIE_EPSILON_MM;
      const tied = Math.abs(rank.primary - keptRank.primary) <= HEIGHT_TIE_EPSILON_MM;
      const byOffcut = tied && rank.offcut && keptRank.offcut ? compareOffcut(rank.offcut, keptRank.offcut) : 0;
      if (shorter || (tied && (byOffcut < 0 || (byOffcut === 0 && rank.secondary < keptRank.secondary)))) {
        kept = built;
        keptRank = rank;
        // Throttled by real time — it paces the UI, not the search budget.
        if (onProgress && Date.now() - lastReportAt >= PROGRESS_REPORT_INTERVAL_MS) {
          lastReportAt = Date.now();
          onProgress(built);
        }
      }
      return true;
    },
  });
  return kept;
}

/**
 * Moves parts from sheets after `targetIdx` onto sheet `targetIdx` wherever
 * the ordinary placement search (`findBestFit`) now finds room, trailing
 * sheet first, then tries anything still unplaced. Run right after that
 * sheet was compacted: the greedy pass already tried each of these parts
 * there and failed, so only the space compaction freed can take them.
 * Hole-nested children and hosts carrying them stay put — they move as a
 * group, which `findBestFit` doesn't model. Mutates `pass` in place; a sheet
 * it empties stays as an empty entry, dropped at final assembly.
 */
function pullForwardOntoSheet(
  pass: NfpPassResult,
  targetIdx: number,
  partsById: Map<string, Part>,
  parts: Part[],
  usableSheet: SheetConfig,
  epsilon: number,
  baseSimplifiedCache: Map<string, Polygon>,
  nfpCache: NfpCache,
  axisIsWidth: boolean,
  deadline: number,
  now: () => number,
): void {
  const target = pass.sheetsState[targetIdx];
  const place = (instance: Instance, part: Part): boolean => {
    const fit = findBestFit(target, instance, part, usableSheet, epsilon, baseSimplifiedCache, nfpCache, true, axisIsWidth);
    if (!fit) return false;
    commitPlacement(target, instance, fit, getBaseSimplifiedOutline(part, epsilon, baseSimplifiedCache));
    return true;
  };

  for (let si = pass.sheetsState.length - 1; si > targetIdx; si--) {
    const state = pass.sheetsState[si];
    const rigid = new Set<number>();
    for (let i = 0; i < state.placements.length; i++) {
      if (!state.placements[i].nestedInHoleOfPartId) continue;
      rigid.add(i);
      for (let j = i + 1; j < state.placements.length; j++) {
        if (!state.placements[j].nestedInHoleOfPartId) {
          rigid.add(j);
          break;
        }
      }
    }
    const movable = state.placements
      .map((placement, i) => ({ placement, extent: axisIsWidth ? state.placed[i].bbox.maxX : state.placed[i].bbox.maxY }))
      .filter((_, i) => !rigid.has(i))
      .sort((a, b) => b.extent - a.extent);
    for (const { placement } of movable) {
      if (now() >= deadline) return;
      const part = partsById.get(placement.partId);
      if (!part) continue;
      const [instance] = instancesFromPlacements([placement], parts);
      if (!instance || !place(instance, part)) continue;
      const idx = state.placements.indexOf(placement);
      if (idx === -1) throw new Error('pullForwardOntoSheet: a placement it just moved is missing from its own sheet — this should be unreachable.');
      state.placements.splice(idx, 1);
      state.placed.splice(idx, 1);
    }
  }

  for (const instance of pass.unplacedInstances.slice()) {
    if (now() >= deadline) return;
    const part = partsById.get(instance.partId);
    if (!part || !place(instance, part)) continue;
    pass.unplacedInstances.splice(pass.unplacedInstances.indexOf(instance), 1);
    pass.placedCount++;
  }
}

/** Share of the compaction budget spent on the sheets before the last, when a job uses several. */
export const EARLIER_SHEETS_COMPACTION_SHARE = 0.5;

/**
 * Compacts every sheet but the last, each followed by `pullForwardOntoSheet`,
 * splitting the time by each sheet's wasted area (used strip minus part
 * area) — the sheets with the most slack get the most search. A shorter
 * earlier sheet saves nothing by itself; parts pulled onto it from later
 * sheets are what shorten or empty the tail.
 */
export function compactEarlierSheets(
  pass: NfpPassResult,
  partsById: Map<string, Part>,
  parts: Part[],
  usableSheet: SheetConfig,
  epsilon: number,
  baseSimplifiedCache: Map<string, Polygon>,
  nfpCache: NfpCache,
  axisIsWidth: boolean,
  deadline: number,
  rngSeed: number,
  now: () => number,
  maxAttempts?: number,
  onProgress?: (pass: NfpPassResult) => void,
  onLimit?: () => void,
): NfpPassResult {
  const earlierCount = pass.sheetsState.length - 1;
  const crossWidth = axisIsWidth ? usableSheet.height : usableSheet.width;
  const waste = pass.sheetsState.slice(0, earlierCount).map((state) => {
    const partArea = state.placed.reduce((sum, p) => sum + Math.abs(area(p.trueOutline)), 0);
    return Math.max(1, totalUsedExtent([state], axisIsWidth) * crossWidth - partArea);
  });

  let current = pass;
  for (let k = 0; k < earlierCount; k++) {
    const start = now();
    if (start >= deadline) {
      onLimit?.();
      break;
    }
    const sheetDeadline = k === earlierCount - 1 ? deadline : start + (deadline - start) * (waste[k] / waste.slice(k).reduce((sum, w) => sum + w, 0));
    current = compactSheet(current, k, partsById, usableSheet, epsilon, baseSimplifiedCache, nfpCache, axisIsWidth, sheetDeadline, rngSeed + k, now, maxAttempts, onProgress, undefined, onLimit);
    pullForwardOntoSheet(current, k, partsById, parts, usableSheet, epsilon, baseSimplifiedCache, nfpCache, axisIsWidth, deadline, now);
  }
  return current;
}
