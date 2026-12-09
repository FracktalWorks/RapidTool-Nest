/**
 * Exact placement of parts inside a closed region of a placed part: one of
 * its holes, or one of its pockets — the space between a U's or an L's arms,
 * i.e. its convex hull minus its outline. A part inside either never makes
 * the sheet longer or wider, so `nestNFP` fills them the moment the host is
 * placed, largest parts first.
 *
 * The shelf packer `holeSubNest` uses tries each new row only at the
 * region's bounding-box corner. A rounded corner — most real DXF holes and
 * every filleted pocket — fails there and the region stays empty even when
 * parts fit a few millimetres in. Here the positions are exact instead:
 *
 * - Sweeping the part around the region's boundary gives the band of
 *   translations where it would touch that boundary; the band's holes are
 *   where it fits inside (the inner-fit region).
 * - Subtracting the no-fit polygons of everything already in or reaching
 *   into the region leaves the free translations.
 * - Their vertices are tried lowest first along the sheet's primary axis,
 *   then along the other, and the first one that passes the exact
 *   containment, clearance and caller checks wins.
 *
 * Pure TS with no host globals: runs unchanged in the Worker and in Node.
 */
import type { Point, Polygon } from '../types';
import { area, boundingBox, boundingBoxMin, centroid, polygonContainsPolygon, polygonMinDistance, rotateAbout, translate, CONTACT_TOLERANCE_MM } from '../geometry/polygon';
import { differencePolygons2, minkowskiSumRaw2, offsetPolygonOutwardMiter2 } from './clipper2Interop';

/** A shape at one rotation, as the no-fit cache keys it. */
export interface FillShape {
  key: string;
  rotationDeg: number;
  /** Search outline at `rotationDeg`, rotated about the true outline's centroid, not translated. */
  local: Polygon;
}

export interface FillCandidate {
  /** Same key means same shape, so identical copies share the inner-fit work. */
  key: string;
  /** True outline, unrotated. */
  outline: Polygon;
  /** Search outline (never inside the true one), unrotated. */
  searchOutline: Polygon;
  rotations: number[];
  hasBendLines: boolean;
}

export interface FillObstacle extends FillShape {
  x: number;
  y: number;
  hasBendLines: boolean;
}

export interface FillPlacement {
  /** Index into the candidates array. */
  candidate: number;
  x: number;
  y: number;
  rotationDeg: number;
}

/** Where a region sits: lets inner-fit regions be cached across hosts of the same shape, rotation and region. */
export interface RegionFrame {
  /** Same key means same region shape at the same rotation. */
  key: string;
  /** The region's translation from the frame the cache holds it in. */
  dx: number;
  dy: number;
}

export interface FillContext {
  /** Required gap between two outlines, given whether each carries bend lines. */
  spacing: (aHasBendLines: boolean, bHasBendLines: boolean) => number;
  regionHasBendLines: boolean;
  /** Lowest first along X when true, along Y otherwise. */
  axisIsWidth: boolean;
  /** Translations where `moving` would come closer than `spacing` to `stationary` at the origin — filled, never holed. */
  nfp: (stationary: FillShape, moving: FillShape, spacing: number) => Polygon[];
  /** The caller's final check of a position against the rest of the sheet (true outlines). */
  isClear: (candidate: number, x: number, y: number, rotationDeg: number) => boolean;
  /** Records a placement before the next candidate is tried, so the caller's own checks see it. */
  commit: (placement: FillPlacement) => void;
  /** With `frame`, inner-fit regions are kept here for every later host of the same shape. */
  innerFitCache?: Map<string, Polygon[]>;
  frame?: RegionFrame;
}

/** Positions verified per candidate before giving up on it — keeps a region with many blocked spots bounded. */
const MAX_POSITION_CHECKS = 200;

interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function boxOf(paths: Polygon[]): Box {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const path of paths) {
    for (const q of path) {
      if (q.x < minX) minX = q.x;
      if (q.y < minY) minY = q.y;
      if (q.x > maxX) maxX = q.x;
      if (q.y > maxY) maxY = q.y;
    }
  }
  return { minX, minY, maxX, maxY };
}

function boxesTouch(a: Box, b: Box): boolean {
  return a.minX <= b.maxX && b.minX <= a.maxX && a.minY <= b.maxY && b.minY <= a.maxY;
}

/**
 * Places as many `candidates`, in the given order, as fit inside `region`
 * clear of `obstacles` and of each other. Returns the placements made.
 */
export function fillRegion(region: Polygon, candidates: FillCandidate[], obstacles: FillObstacle[], ctx: FillContext): FillPlacement[] {
  const box = boundingBox(region);
  let freeArea = Math.abs(area(region));
  const placedHere: FillObstacle[] = [];
  const cache = ctx.frame && ctx.innerFitCache ? ctx.innerFitCache : new Map<string, Polygon[]>();
  const frame = ctx.frame ?? { key: '', dx: 0, dy: 0 };
  const regionInFrame = frame.dx === 0 && frame.dy === 0 ? region : translate(region, -frame.dx, -frame.dy);
  // Obstacles only accumulate, so a shape that found no room here won't later.
  const noRoom = new Set<string>();
  const results: FillPlacement[] = [];

  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    const partArea = Math.abs(area(c.outline));
    if (partArea > freeArea || noRoom.has(c.key)) continue;
    const pivot = centroid(c.outline);
    const gapToRegion = ctx.spacing(c.hasBendLines, ctx.regionHasBendLines);
    const options: Array<{ t: Point; rotationDeg: number; primary: number; secondary: number }> = [];

    for (const rotationDeg of c.rotations) {
      const local = rotateAbout(c.searchOutline, rotationDeg, pivot);
      const size = boundingBox(local);
      // Both are axis-aligned in the same frame: a part wider or taller than the region's box can't be inside it.
      if (size.width > box.width || size.height > box.height) continue;
      const fitKey = `${frame.key}|${c.key}|${rotationDeg}|${gapToRegion}`;
      let fitInFrame = cache.get(fitKey);
      if (!fitInFrame) {
        const grown = gapToRegion > 0 ? offsetPolygonOutwardMiter2(local, gapToRegion) : local;
        fitInFrame = minkowskiSumRaw2(regionInFrame, grown)
          .filter((path) => area(path) < 0)
          .map((path) => [...path].reverse());
        cache.set(fitKey, fitInFrame);
      }
      if (fitInFrame.length === 0) continue;
      const fit = frame.dx === 0 && frame.dy === 0 ? fitInFrame : fitInFrame.map((path) => translate(path, frame.dx, frame.dy));

      const moving: FillShape = { key: c.key, rotationDeg, local };
      // A blocked area clear of the fit region's box can't change the subtraction.
      const fitBox = boxOf(fit);
      const blocked = [...obstacles, ...placedHere]
        .flatMap((o) => ctx.nfp(o, moving, ctx.spacing(c.hasBendLines, o.hasBendLines)).map((path) => translate(path, o.x, o.y)))
        .filter((path) => boxesTouch(boxOf([path]), fitBox));
      const free = blocked.length > 0 ? differencePolygons2(fit, blocked) : fit;
      const min = boundingBoxMin(local);
      for (const path of free) {
        for (const t of path) {
          const wx = t.x + min.x;
          const wy = t.y + min.y;
          options.push({ t, rotationDeg, primary: ctx.axisIsWidth ? wx : wy, secondary: ctx.axisIsWidth ? wy : wx });
        }
      }
    }

    options.sort((a, b) => a.primary - b.primary || a.secondary - b.secondary);
    let chosen: (typeof options)[number] | null = null;
    for (const option of options.slice(0, MAX_POSITION_CHECKS)) {
      const world = translate(rotateAbout(c.outline, option.rotationDeg, pivot), option.t.x, option.t.y);
      if (!polygonContainsPolygon(region, world)) continue;
      if (polygonMinDistance(world, region) < gapToRegion - CONTACT_TOLERANCE_MM) continue;
      if (!ctx.isClear(i, option.t.x, option.t.y, option.rotationDeg)) continue;
      chosen = option;
      break;
    }
    if (!chosen) {
      noRoom.add(c.key);
      continue;
    }

    const placement: FillPlacement = { candidate: i, x: chosen.t.x, y: chosen.t.y, rotationDeg: chosen.rotationDeg };
    ctx.commit(placement);
    placedHere.push({
      key: c.key,
      rotationDeg: chosen.rotationDeg,
      local: rotateAbout(c.searchOutline, chosen.rotationDeg, pivot),
      x: chosen.t.x,
      y: chosen.t.y,
      hasBendLines: c.hasBendLines,
    });
    freeArea -= partArea;
    results.push(placement);
  }
  return results;
}
