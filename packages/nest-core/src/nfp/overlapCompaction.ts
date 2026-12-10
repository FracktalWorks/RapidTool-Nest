/**
 * Strip compaction by overlap minimisation — the placement-level search
 * `nestNFP` runs after its sequence search. Greedy constructive placement
 * (every pass `optimizeSequence` tries) can only put a part where it fits
 * right now; a better layout often needs several parts to move at once,
 * through states where they overlap. This module allows that:
 *
 * 1. Take the best feasible layout and shorten the strip by a small ratio.
 * 2. Pull every item that now sticks out back inside — creating overlaps.
 * 3. Move colliding items one at a time to the position that minimises their
 *    weighted overlap with the rest (Guided Local Search: pairs that stay
 *    in collision get heavier weights, so the search stops re-trying the
 *    same compromise).
 * 4. Zero overlap means a feasible, shorter layout: keep it and shrink again.
 *    No way out within the iteration limits means the ratio was too
 *    ambitious: halve it and retry from the best layout.
 *
 * Same scheme as sparrow (Gardeyn & Wauters) and Umetani et al.'s GLS for
 * irregular strip packing. Overlap between two items is the penetration depth
 * of their relative position inside the pair's no-fit polygon — built from
 * the NFPs `nestNFP` already caches, so no new geometry kernel is needed.
 * Pure TS with no host globals: it runs unchanged in the Worker and the Node
 * job runner.
 *
 * The shrink step works on the simplified (safety-grown) outlines; the
 * caller must still check the result against the true outlines.
 */
import type { Polygon } from '../types';
import { area } from '../geometry/polygon';

/** One allowed orientation of an item, in its own rotated-but-untranslated frame. */
export interface CompactionShape {
  rotationDeg: number;
  /** Rotated simplified outline — the exact shape the NFP provider is keyed on. */
  local: Polygon;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface CompactionItem {
  partId: string;
  hasBendLines: boolean;
  shapes: CompactionShape[];
  /** Index into `shapes` currently in use. */
  shapeIdx: number;
  x: number;
  y: number;
}

export interface CompactionContext {
  /** Usable sheet size — the strip's fixed cross dimension and its maximum length. */
  sheetWidth: number;
  sheetHeight: number;
  axisIsWidth: boolean;
  /** Forbidden translations of `moving` relative to `stationary`, as one merged region: positive-wound outers, negative-wound holes (Clipper union output). */
  nfp: (stationary: { partId: string; shape: CompactionShape }, moving: { partId: string; shape: CompactionShape }, spacing: number) => Polygon[];
  spacing: (aHasBendLines: boolean, bHasBendLines: boolean) => number;
  rand: () => number;
  deadline: number;
  /** Time source compared against `deadline`; defaults to `Date.now`. See `NestNFPOptions.clock`. */
  now?: () => number;  /** Stop after this many shrink attempts, whatever the clock says — reproducible benchmarking. See `NestNFPOptions.workLimits`. */
  maxAttempts?: number;
  /**
   * The caller's final check on a layout that separated cleanly on simplified
   * outlines (true outlines, in `nestNFP`). Only a layout it accepts becomes
   * the new best, so the result is always the best layout that passed —
   * checking only the final one lost every earlier gain when it failed.
   */
  accept?: (items: CompactionItem[]) => boolean;
  /**
   * Ends the search once the last `windowMs` (by `now`) shortened the strip
   * by less than `ratio` of its length then. Without it the search runs to
   * `deadline` even after it has stopped paying off. A frozen clock never
   * fires it, so work-limited runs are unaffected.
   */
  stall?: { windowMs: number; ratio: number };
  /** Called when `deadline` or `maxAttempts` ended the search, not the stall rule or the length floor. */
  onLimit?: () => void;
}

interface NfpEntry {
  /** Each path's edges — see `edgeArray`. */
  edges: Float64Array[];
  /** +1 for an outer boundary, -1 for a hole. */
  signs: number[];
  boxes: Array<{ minX: number; minY: number; maxX: number; maxY: number }>;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Starting shrink step, as a fraction of the current used length. */
const INITIAL_SHRINK_RATIO = 0.01;
/** Smallest shrink step (≈2 mm on a 2 m strip); failures at this step keep trying with disruption until the deadline. */
const MIN_SHRINK_RATIO = 0.001;
/** Failed-separation states kept as restart points. */
const POOL_SIZE = 5;
/** Chance an attempt restarts from a pool state rather than re-slicing the best feasible layout. */
const POOL_RESTART_PROBABILITY = 0.5;
/** Consecutive failed shrinks before each new attempt also swaps two large items. */
const DISRUPT_AFTER_FAILURES = 2;
/**
 * Separation rounds without a new lowest total overlap before a strike. 80,
 * not 40: at equal CPU, giving each shorter strip more rounds to resolve
 * beats trying more strips (benchmark suite, docs/research/nfp-baseline.md);
 * 160 overshoots.
 */
const SEPARATION_PATIENCE = 80;
/** Strikes (restarts from the best overlap state seen) before giving up on one strip length. */
const SEPARATION_STRIKES = 3;
const SAMPLES_GLOBAL = 50;
const SAMPLES_LOCAL = 25;
/** GLS weight growth for a pair still colliding after a round, scaled by its share of the worst overlap. */
const WEIGHT_GROWTH = 1.3;
const WEIGHT_DECAY = 0.95;
/** Overlap below this (mm of penetration) is float noise, not a collision. */
const OVERLAP_EPSILON = 1e-6;
/** Float noise allowed when checking that a separated layout fits the shrunk length. */
const FIT_TOLERANCE = 1e-6;

export interface CompactionResult {
  items: CompactionItem[];
  /** Used length along the primary axis. */
  extent: number;
}

function cloneItems(items: CompactionItem[]): CompactionItem[] {
  return items.map((it) => ({ ...it }));
}

/**
 * Depth of `(px, py)` inside the forbidden region: distance to the nearest
 * boundary edge (outer or hole) when inside, 0 outside. Inside uses the
 * nonzero vote over signed paths — positive outers, negative holes — the
 * convention Clipper's union output follows.
 */
function penetrationDepth(entry: NfpEntry, px: number, py: number): number {
  if (px <= entry.minX || px >= entry.maxX || py <= entry.minY || py >= entry.maxY) return 0;
  // One walk over every edge computes both the inside vote and the nearest
  // edge: most points that pass the bounding-box test are inside (~84% on a
  // real job), so a separate distance pass would read every edge twice.
  let vote = 0;
  let minD2 = Infinity;
  for (let k = 0; k < entry.edges.length; k++) {
    const e = entry.edges[k];
    const b = entry.boxes[k];
    const testInside = px > b.minX && px < b.maxX && py > b.minY && py < b.maxY;
    let inside = false;
    for (let t = 0; t < e.length; t += EDGE_STRIDE) {
      const ax = e[t];
      const ay = e[t + 1];
      const dx = e[t + 2];
      const dy = e[t + 3];
      if (testInside && (ay > py) !== (ay + dy > py) && px < ax + ((py - ay) * dx) / dy) inside = !inside;
      let u = ((px - ax) * dx + (py - ay) * dy) * e[t + 4];
      if (u < 0) u = 0;
      else if (u > 1) u = 1;
      const ex = ax + u * dx - px;
      const ey = ay + u * dy - py;
      const d2 = ex * ex + ey * ey;
      if (d2 < minD2) minD2 = d2;
    }
    if (inside) vote += entry.signs[k];
  }
  return vote === 0 ? 0 : Math.sqrt(minD2);
}

const EDGE_STRIDE = 5;

/** Each path's edges as `[ax, ay, dx, dy, 1/len²]` runs, so the hot loop does no per-edge setup. */
function edgeArray(path: Polygon): Float64Array {
  const e = new Float64Array(path.length * EDGE_STRIDE);
  for (let i = 0, j = path.length - 1; i < path.length; j = i++) {
    const t = i * EDGE_STRIDE;
    const dx = path[i].x - path[j].x;
    const dy = path[i].y - path[j].y;
    const len2 = dx * dx + dy * dy;
    e[t] = path[j].x;
    e[t + 1] = path[j].y;
    e[t + 2] = dx;
    e[t + 3] = dy;
    e[t + 4] = len2 > 0 ? 1 / len2 : 0;
  }
  return e;
}

export function usedExtent(items: CompactionItem[], axisIsWidth: boolean): number {
  let max = 0;
  for (const it of items) {
    const s = it.shapes[it.shapeIdx];
    max = Math.max(max, axisIsWidth ? it.x + s.maxX : it.y + s.maxY);
  }
  return max;
}

/**
 * Shortens the strip that `initial` (a feasible, zero-overlap layout) occupies
 * until `ctx.deadline`, or sooner once `ctx.stall` fires, returning the shortest feasible layout found — or
 * `null` when nothing shorter than `initial` was found.
 */
export function compactStrip(initial: CompactionItem[], ctx: CompactionContext): CompactionResult | null {
  const n = initial.length;
  if (n < 2) return null;
  const { axisIsWidth, rand } = ctx;
  const now = ctx.now ?? Date.now;
  const spacingOf = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) spacingOf[i * n + j] = ctx.spacing(initial[i].hasBendLines, initial[j].hasBendLines);
  }
  const maxShapes = Math.max(...initial.map((it) => it.shapes.length));
  // Copies of the same part share NFPs: key entries by part, not by item.
  const partIndex = new Map<string, number>();
  const partOf = initial.map((it) => {
    let k = partIndex.get(it.partId);
    if (k === undefined) {
      k = partIndex.size;
      partIndex.set(it.partId, k);
    }
    return k;
  });
  const partCount = partIndex.size;
  const entries: Array<NfpEntry | undefined> = new Array(partCount * maxShapes * partCount * maxShapes);

  const nfpEntry = (j: number, sShape: number, i: number, mShape: number): NfpEntry => {
    const key = ((partOf[j] * maxShapes + sShape) * partCount + partOf[i]) * maxShapes + mShape;
    let entry = entries[key];
    if (!entry) {
      const paths = ctx.nfp(
        { partId: initial[j].partId, shape: initial[j].shapes[sShape] },
        { partId: initial[i].partId, shape: initial[i].shapes[mShape] },
        spacingOf[j * n + i],
      );
      const boxes = paths.map((path) => {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const q of path) {
          if (q.x < minX) minX = q.x;
          if (q.y < minY) minY = q.y;
          if (q.x > maxX) maxX = q.x;
          if (q.y > maxY) maxY = q.y;
        }
        return { minX, minY, maxX, maxY };
      });
      entry = {
        edges: paths.map(edgeArray),
        signs: paths.map((path) => (area(path) >= 0 ? 1 : -1)),
        boxes,
        minX: Math.min(...boxes.map((b) => b.minX)),
        minY: Math.min(...boxes.map((b) => b.minY)),
        maxX: Math.max(...boxes.map((b) => b.maxX)),
        maxY: Math.max(...boxes.map((b) => b.maxY)),
      };
      entries[key] = entry;
    }
    return entry;
  };

  // Size weight per pair, (areaᵢ·areaⱼ)^¼ normalised to mean 1 — after sparrow
  // (Gardeyn et al.), which scales overlap by item size so a small part buried
  // in a big one counts for less than two big parts overlapping, and the
  // search prefers moving the small part.
  const sizeOf = initial.map((it) => Math.sqrt(Math.abs(area(it.shapes[0].local))));
  const pairScale = new Float64Array(n * n);
  let scaleSum = 0;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) scaleSum += (pairScale[i * n + j] = Math.sqrt(sizeOf[i] * sizeOf[j]));
  const scaleMean = scaleSum / (n * n) || 1;
  for (let k = 0; k < n * n; k++) pairScale[k] /= scaleMean;

  /** Overlap of item `i` (in `shapeIdx` at `x,y`) with item `j` where it stands now. */
  const pairOverlap = (items: CompactionItem[], i: number, shapeIdx: number, x: number, y: number, j: number): number => {
    const other = items[j];
    const a = items[i].shapes[shapeIdx];
    const b = other.shapes[other.shapeIdx];
    // Bounding boxes further apart than the spacing can't overlap — skip the NFP entirely.
    const gap = spacingOf[j * n + i];
    if (x + a.minX >= other.x + b.maxX + gap || other.x + b.minX >= x + a.maxX + gap) return 0;
    if (y + a.minY >= other.y + b.maxY + gap || other.y + b.minY >= y + a.maxY + gap) return 0;
    return pairScale[j * n + i] * penetrationDepth(nfpEntry(j, other.shapeIdx, i, shapeIdx), x - other.x, y - other.y);
  };

  const rangeOf = (shape: CompactionShape, limit: number) => {
    const lenX = axisIsWidth ? limit : ctx.sheetWidth;
    const lenY = axisIsWidth ? ctx.sheetHeight : limit;
    return { minX: -shape.minX, maxX: lenX - shape.maxX, minY: -shape.minY, maxY: lenY - shape.maxY };
  };

  /** Moves item `i` to the sampled position/orientation with the least weighted overlap; ties on overlap go to the lower primary coordinate. */
  const moveItem = (items: CompactionItem[], i: number, weights: Float64Array, limit: number): void => {
    const item = items[i];
    /** Weighted overlap at a position; stops summing once past `cutoff`, since such a position can't win. */
    const evaluate = (shapeIdx: number, x: number, y: number, cutoff = Infinity): number => {
      let total = 0;
      for (let j = 0; j < n; j++) {
        if (j === i) continue;
        const o = pairOverlap(items, i, shapeIdx, x, y, j);
        if (o > 0) {
          total += weights[i * n + j] * o;
          if (total > cutoff) return total;
        }
      }
      return total;
    };
    const primary = (shapeIdx: number, x: number, y: number) => {
      const s = item.shapes[shapeIdx];
      return axisIsWidth ? x + s.maxX : y + s.maxY;
    };
    let bestShape = item.shapeIdx;
    let bestX = item.x;
    let bestY = item.y;
    let bestVal = evaluate(bestShape, bestX, bestY);
    let bestPrimary = primary(bestShape, bestX, bestY);
    const consider = (shapeIdx: number, x: number, y: number): boolean => {
      const v = evaluate(shapeIdx, x, y, bestVal + OVERLAP_EPSILON);
      const p = primary(shapeIdx, x, y);
      if (v < bestVal - OVERLAP_EPSILON || (Math.abs(v - bestVal) <= OVERLAP_EPSILON && p < bestPrimary)) {
        bestVal = v;
        bestPrimary = p;
        bestShape = shapeIdx;
        bestX = x;
        bestY = y;
        return true;
      }
      return false;
    };

    for (let s = 0; s < SAMPLES_GLOBAL; s++) {
      const shapeIdx = Math.floor(rand() * item.shapes.length);
      const r = rangeOf(item.shapes[shapeIdx], limit);
      if (r.maxX < r.minX || r.maxY < r.minY) continue;
      consider(shapeIdx, r.minX + rand() * (r.maxX - r.minX), r.minY + rand() * (r.maxY - r.minY));
    }
    const cur = item.shapes[item.shapeIdx];
    const size = Math.max(cur.maxX - cur.minX, cur.maxY - cur.minY);
    for (let s = 0; s < SAMPLES_LOCAL; s++) {
      const shapeIdx = rand() < 0.8 ? bestShape : Math.floor(rand() * item.shapes.length);
      const r = rangeOf(item.shapes[shapeIdx], limit);
      if (r.maxX < r.minX || r.maxY < r.minY) continue;
      const spread = size * 0.25 * rand();
      const x = Math.min(r.maxX, Math.max(r.minX, bestX + (rand() * 2 - 1) * spread));
      const y = Math.min(r.maxY, Math.max(r.minY, bestY + (rand() * 2 - 1) * spread));
      consider(shapeIdx, x, y);
    }
    // Coordinate descent from the best sample.
    const r = rangeOf(item.shapes[bestShape], limit);
    let step = size * 0.1;
    while (step > 0.05 && bestVal > OVERLAP_EPSILON) {
      const moved =
        consider(bestShape, Math.min(r.maxX, bestX + step), bestY) ||
        consider(bestShape, Math.max(r.minX, bestX - step), bestY) ||
        consider(bestShape, bestX, Math.min(r.maxY, bestY + step)) ||
        consider(bestShape, bestX, Math.max(r.minY, bestY - step));
      if (!moved) step *= 0.5;
    }
    item.shapeIdx = bestShape;
    item.x = bestX;
    item.y = bestY;
  };

  /** Unweighted per-pair overlap matrix (symmetric, max of the two directions to absorb NFP asymmetry noise). */
  const overlapMatrix = (items: CompactionItem[]): Float64Array => {
    const m = new Float64Array(n * n);
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const o = pairOverlap(items, i, items[i].shapeIdx, items[i].x, items[i].y, j);
        if (o > OVERLAP_EPSILON) {
          m[i * n + j] = o;
          m[j * n + i] = o;
        }
      }
    }
    return m;
  };

  /** Separates `items` within `limit`; `feasible` false means `items` is the lowest-overlap state reached, with that `overlap`. */
  const separate = (items: CompactionItem[], limit: number): { items: CompactionItem[]; feasible: boolean; overlap: number } => {
    const weights = new Float64Array(n * n).fill(1);
    let overlaps = overlapMatrix(items);
    let total = overlaps.reduce((a, b) => a + b, 0);
    if (total <= OVERLAP_EPSILON) return { items, feasible: true, overlap: 0 };
    let bestItems = cloneItems(items);
    let bestTotal = total;
    let state = items;
    for (let strike = 0; strike < SEPARATION_STRIKES; strike++) {
      let sinceBest = 0;
      while (sinceBest < SEPARATION_PATIENCE) {
        if (now() >= ctx.deadline) return { items: bestItems, feasible: false, overlap: bestTotal };
        const colliding: number[] = [];
        for (let i = 0; i < n; i++) {
          for (let j = 0; j < n; j++) {
            if (overlaps[i * n + j] > 0) {
              colliding.push(i);
              break;
            }
          }
        }
        for (let k = colliding.length - 1; k > 0; k--) {
          const s = Math.floor(rand() * (k + 1));
          [colliding[k], colliding[s]] = [colliding[s], colliding[k]];
        }
        for (const i of colliding) {
          // Per move, not per round: a round over many cold NFP pairs can take a while.
          if (now() >= ctx.deadline) return { items: bestItems, feasible: false, overlap: bestTotal };
          moveItem(state, i, weights, limit);
        }
        overlaps = overlapMatrix(state);
        total = overlaps.reduce((a, b) => a + b, 0);
        if (total <= OVERLAP_EPSILON) return { items: state, feasible: true, overlap: 0 };
        if (total < bestTotal) {
          bestTotal = total;
          bestItems = cloneItems(state);
          sinceBest = 0;
        } else {
          sinceBest++;
        }
        let maxO = 0;
        for (let k = 0; k < n * n; k++) if (overlaps[k] > maxO) maxO = overlaps[k];
        for (let k = 0; k < n * n; k++) {
          if (overlaps[k] > 0) weights[k] *= WEIGHT_GROWTH + (WEIGHT_GROWTH - 1) * (overlaps[k] / maxO);
          else weights[k] = Math.max(1, weights[k] * WEIGHT_DECAY);
        }
      }
      state = cloneItems(bestItems);
      overlaps = overlapMatrix(state);
    }
    return { items: bestItems, feasible: false, overlap: bestTotal };
  };

  const primaryLo = (it: CompactionItem) => {
    const sh = it.shapes[it.shapeIdx];
    return axisIsWidth ? it.x + sh.minX : it.y + sh.minY;
  };
  const bboxArea = (it: CompactionItem) => {
    const sh = it.shapes[it.shapeIdx];
    return (sh.maxX - sh.minX) * (sh.maxY - sh.minY);
  };
  const bySize = initial.map((_, i) => i).sort((a, b) => bboxArea(initial[b]) - bboxArea(initial[a]));
  const largeHalf = bySize.slice(0, Math.max(2, Math.ceil(n / 2)));

  /** Swaps two large items' bbox centres — a jump the overlap search can't make one move at a time. */
  const disrupt = (items: CompactionItem[]) => {
    const a = items[largeHalf[Math.floor(rand() * largeHalf.length)]];
    const b = items[largeHalf[Math.floor(rand() * largeHalf.length)]];
    if (a === b) return;
    const sa = a.shapes[a.shapeIdx];
    const sb = b.shapes[b.shapeIdx];
    const ca = { x: a.x + (sa.minX + sa.maxX) / 2, y: a.y + (sa.minY + sa.maxY) / 2 };
    const cb = { x: b.x + (sb.minX + sb.maxX) / 2, y: b.y + (sb.minY + sb.maxY) / 2 };
    a.x = cb.x - (sa.minX + sa.maxX) / 2;
    a.y = cb.y - (sa.minY + sa.maxY) / 2;
    b.x = ca.x - (sb.minX + sb.maxX) / 2;
    b.y = ca.y - (sb.minY + sb.maxY) / 2;
  };

  const startExtent = usedExtent(initial, axisIsWidth);
  let best = cloneItems(initial);
  let bestExtent = startExtent;
  let ratio = INITIAL_SHRINK_RATIO;
  let failures = 0;
  // Lowest-overlap states of failed separations since the last success —
  // restart points already most of the way to a shorter length, so a stuck
  // length isn't attacked from the same feasible layout every time.
  let pool: Array<{ items: CompactionItem[]; overlap: number }> = [];

  const maxAttempts = ctx.maxAttempts ?? Infinity;
  const startedAt = now();
  // Strip length after each accepted shrink, oldest first, for the stall rule.
  const history: Array<{ at: number; extent: number }> = [{ at: startedAt, extent: startExtent }];
  const stalled = (t: number): boolean => {
    if (!ctx.stall || t - startedAt < ctx.stall.windowMs) return false;
    const windowStart = t - ctx.stall.windowMs;
    let then = history[0].extent;
    for (const h of history) {
      if (h.at > windowStart) break;
      then = h.extent;
    }
    return then - bestExtent < ctx.stall.ratio * then;
  };
  // No strip is shorter than its longest item in that item's shortest
  // orientation. Aiming below it left that item outside every position
  // `rangeOf` allows, and the search then pushed it off the sheet.
  const floor = Math.max(...initial.map((it) => Math.min(...it.shapes.map((s) => (axisIsWidth ? s.maxX - s.minX : s.maxY - s.minY)))));
  const insideStrip = (items: CompactionItem[], limit: number): boolean =>
    items.every((it) => {
      const r = rangeOf(it.shapes[it.shapeIdx], limit);
      return it.x >= r.minX - FIT_TOLERANCE && it.x <= r.maxX + FIT_TOLERANCE && it.y >= r.minY - FIT_TOLERANCE && it.y <= r.maxY + FIT_TOLERANCE;
    });
  let limited = true;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const t = now();
    if (t >= ctx.deadline) break;
    const limit = Math.max(floor, bestExtent * (1 - ratio));
    if (stalled(t) || limit >= bestExtent - FIT_TOLERANCE) {
      limited = false;
      break;
    }
    const shift = bestExtent - limit;
    const fromPool = pool.length > 0 && rand() < POOL_RESTART_PROBABILITY;
    // Biased towards the lowest-overlap entry (the pool is kept sorted).
    const trial = fromPool ? cloneItems(pool[Math.floor(rand() * rand() * pool.length)].items) : cloneItems(best);
    if (fromPool || failures >= DISRUPT_AFTER_FAILURES) disrupt(trial);
    // Remove a thin slice at a random cut: everything starting past it moves
    // back by the slice width, so the overlap spreads along one seam instead
    // of piling up at the far end of the strip. A pool state already sits
    // inside a length at most this one, so it only needs the clamp.
    const cut = fromPool ? Infinity : rand() * limit;
    for (const it of trial) {
      if (primaryLo(it) >= cut) {
        if (axisIsWidth) it.x -= shift;
        else it.y -= shift;
      }
      const r = rangeOf(it.shapes[it.shapeIdx], limit);
      if (r.maxX < r.minX || r.maxY < r.minY) continue;
      it.x = Math.min(r.maxX, Math.max(r.minX, it.x));
      it.y = Math.min(r.maxY, Math.max(r.minY, it.y));
    }
    const separated = separate(trial, limit);
    // An item whose current orientation doesn't fit `limit` is never pulled
    // in, and without overlaps it is never moved, so a zero-overlap result
    // can still stick out.
    if (separated.feasible && insideStrip(separated.items, limit) && (ctx.accept?.(separated.items) ?? true)) {
      best = cloneItems(separated.items);
      bestExtent = usedExtent(best, axisIsWidth);
      history.push({ at: now(), extent: bestExtent });
      failures = 0;
      pool = [];
    } else {
      // A rejected layout has zero overlap, so as a pool entry it would be
      // drawn first and rejected again every time.
      if (!separated.feasible) {
        pool.push({ items: cloneItems(separated.items), overlap: separated.overlap });
        pool.sort((x, y) => x.overlap - y.overlap);
        if (pool.length > POOL_SIZE) pool.pop();
      }
      failures++;
      ratio = Math.max(MIN_SHRINK_RATIO, ratio * 0.5);
    }
  }
  if (limited) ctx.onLimit?.();
  return bestExtent < startExtent ? { items: best, extent: bestExtent } : null;
}
