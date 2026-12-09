import { describe, it, expect, beforeAll } from 'vitest';
import { ensureClipper2ModuleLoaded, differencePolygons2, minkowskiSumRaw2, offsetPolygonOutwardMiter2 } from '../../packages/nest-core/src/nfp/clipper2Interop';
import { fillRegion, type FillCandidate, type FillObstacle, type FillPlacement, type FillShape } from '../../packages/nest-core/src/nfp/containerFill';
import { packInstancesIntoHost } from '../../packages/nest-core/src/algorithms/holeSubNest';
import { area, boundingBox, boundingBoxMin, centroid, convexHull, polygonContainsPolygon, polygonMinDistance, polygonsOverlap, rotateAbout, translate } from '../../packages/nest-core/src/geometry/polygon';
import type { Polygon, SheetConfig } from '../../packages/nest-core/src/types';

beforeAll(async () => {
  await ensureClipper2ModuleLoaded();
});

const SPACING = 3;

function rect(w: number, h: number): Polygon {
  return [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];
}

/** Rectangle with every corner rounded to radius `r` — the shape of most real DXF holes. */
function roundedRect(w: number, h: number, r: number, segments = 8): Polygon {
  const corners = [
    { cx: w - r, cy: r, start: -90 },
    { cx: w - r, cy: h - r, start: 0 },
    { cx: r, cy: h - r, start: 90 },
    { cx: r, cy: r, start: 180 },
  ];
  return corners.flatMap(({ cx, cy, start }) =>
    Array.from({ length: segments + 1 }, (_, k) => {
      const a = ((start + (90 * k) / segments) * Math.PI) / 180;
      return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
    }),
  );
}

function candidate(key: string, outline: Polygon, rotations = [0, 90, 180, 270]): FillCandidate {
  return { key, outline, searchOutline: outline, rotations, hasBendLines: false };
}

/** Same filled-NFP contract `nestNFP` gets from its cache: grow the stationary shape by the gap, sum, keep outer paths. */
function nfp(stationary: FillShape, moving: FillShape, spacing: number): Polygon[] {
  const grown = spacing > 0 ? offsetPolygonOutwardMiter2(stationary.local, spacing) : stationary.local;
  return minkowskiSumRaw2(grown, moving.local).filter((p) => area(p) > 0);
}

function worldOutline(c: FillCandidate, p: FillPlacement): Polygon {
  return translate(rotateAbout(c.outline, p.rotationDeg, centroid(c.outline)), p.x, p.y);
}

function fill(region: Polygon, candidates: FillCandidate[], obstacles: FillObstacle[] = []): Polygon[] {
  const placed: Polygon[] = [];
  fillRegion(region, candidates, obstacles, {
    spacing: () => SPACING,
    regionHasBendLines: false,
    axisIsWidth: false,
    nfp,
    isClear: () => true,
    commit: (p) => placed.push(worldOutline(candidates[p.candidate], p)),
  });
  return placed;
}

function expectValid(region: Polygon, placed: Polygon[], obstacles: Polygon[] = []) {
  for (const p of placed) {
    expect(polygonContainsPolygon(region, p)).toBe(true);
    expect(polygonMinDistance(p, region)).toBeGreaterThanOrEqual(SPACING - 0.01);
    for (const o of obstacles) expect(polygonMinDistance(p, o)).toBeGreaterThanOrEqual(SPACING - 0.01);
  }
  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) {
      expect(polygonsOverlap(placed[i], placed[j])).toBe(false);
      expect(polygonMinDistance(placed[i], placed[j])).toBeGreaterThanOrEqual(SPACING - 0.01);
    }
  }
}

describe('fillRegion', () => {
  it('fills a hole with rounded corners, where a shelf start at the bounding-box corner fails', () => {
    const hole = roundedRect(110, 60, 12);
    const strips = Array.from({ length: 6 }, () => candidate('strip', rect(30, 10), [0]));
    const placed = fill(hole, strips);
    expect(placed).toHaveLength(6);
    expectValid(hole, placed);

    // The shelf packer tries the corner first and gives up on this hole.
    const shelf = packInstancesIntoHost(
      { polygon: hole, bboxWidth: 110, bboxHeight: 60, bboxMin: { x: 0, y: 0 }, hostHasBendLines: false },
      strips.map((s) => ({ partId: 'strip', outline: s.outline, areaValue: 300, rotations: [0], hasBendLines: false, collisionIsConcave: false })),
      { width: 1000, height: 1000, spacing: SPACING, borderGap: 0, sheetCount: 1, bendClearance: 0 } as SheetConfig,
    );
    expect(shelf.length).toBeLessThan(6);
  });

  it('fills the pocket of a U — its convex hull minus its outline — lowest first', () => {
    const u: Polygon = [
      { x: 0, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 250 }, { x: 240, y: 250 },
      { x: 240, y: 60 }, { x: 60, y: 60 }, { x: 60, y: 250 }, { x: 0, y: 250 },
    ];
    const pocket = differencePolygons2([convexHull(u)], [u]).sort((a, b) => Math.abs(area(b)) - Math.abs(area(a)))[0];
    expect(Math.abs(area(pocket))).toBeCloseTo(180 * 190, 0);
    const parts = [...Array.from({ length: 4 }, () => candidate('bar', rect(124, 15))), ...Array.from({ length: 3 }, () => candidate('l', [
      { x: 0, y: 0 }, { x: 45, y: 0 }, { x: 45, y: 10 }, { x: 10, y: 10 }, { x: 10, y: 45 }, { x: 0, y: 45 },
    ]))];
    const placed = fill(pocket, parts);
    expect(placed).toHaveLength(7);
    expectValid(pocket, placed);
    // Lowest first: the first part sits on the pocket floor.
    expect(boundingBoxMin(placed[0]).y).toBeCloseTo(60 + SPACING, 1);
  });

  it('keeps clear of a part already reaching into the region', () => {
    const region = rect(200, 100);
    const intruder: FillObstacle = { key: 'block', rotationDeg: 0, local: rect(80, 60), x: -20, y: -10, hasBendLines: false };
    const placed = fill(region, Array.from({ length: 4 }, () => candidate('bar', rect(60, 15), [0])), [intruder]);
    expect(placed.length).toBeGreaterThan(0);
    expectValid(region, placed, [translate(intruder.local, intruder.x, intruder.y)]);
  });

  it('places nothing that cannot fit', () => {
    expect(fill(roundedRect(100, 60, 10), [candidate('big', rect(120, 20))])).toHaveLength(0);
  });

  it('accepts only positions the caller clears', () => {
    const region = rect(200, 100);
    const parts = [candidate('bar', rect(60, 15), [0])];
    const placed: FillPlacement[] = [];
    fillRegion(region, parts, [], {
      spacing: () => SPACING,
      regionHasBendLines: false,
      axisIsWidth: false,
      nfp,
      // Stands in for the sheet-level true-outline check rejecting the lower half.
      isClear: (_i, _x, y) => y >= 50,
      commit: (p) => placed.push(p),
    });
    expect(placed).toHaveLength(1);
    expect(boundingBox(worldOutline(parts[0], placed[0])).height).toBeCloseTo(15);
    expect(placed[0].y).toBeGreaterThanOrEqual(50);
  });
});
