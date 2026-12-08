import { describe, it, expect, beforeAll } from 'vitest';
import { NfpCache } from '../../packages/nest-core/src/nfp/nfpConstruct';
import { ensureClipper2ModuleLoaded, unionPolygons2 } from '../../packages/nest-core/src/nfp/clipper2Interop';
import { compactStrip, usedExtent, type CompactionItem } from '../../packages/nest-core/src/nfp/overlapCompaction';
import { polygonMinDistance, polygonsOverlap, translate } from '../../packages/nest-core/src/geometry/polygon';
import type { Polygon } from '../../packages/nest-core/src/types';

beforeAll(async () => {
  await ensureClipper2ModuleLoaded();
});

const SPACING = 3;
const square: Polygon = [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }, { x: 0, y: 50 }];

function columnOfSquares(count: number): CompactionItem[] {
  return Array.from({ length: count }, (_, k) => ({
    partId: 'sq',
    hasBendLines: false,
    shapes: [{ rotationDeg: 0, local: square, minX: 0, minY: 0, maxX: 50, maxY: 50 }],
    shapeIdx: 0,
    x: 0,
    y: k * (50 + SPACING),
  }));
}

function mulberry(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('compactStrip', () => {
  it('turns a column of squares into a 2×2 block — a move no single greedy insertion makes — with every gap at least the spacing', () => {
    const cache = new NfpCache();
    const initial = columnOfSquares(4);
    const before = usedExtent(initial, false);
    const result = compactStrip(initial, {
      sheetWidth: 50 + SPACING + 50,
      sheetHeight: 1000,
      axisIsWidth: false,
      nfp: (stationary, moving, spacing) => unionPolygons2(cache.getOrCompute(
        { partId: stationary.partId, rotationDeg: stationary.shape.rotationDeg, outline: stationary.shape.local },
        { partId: moving.partId, rotationDeg: moving.shape.rotationDeg, outline: moving.shape.local },
        spacing,
      )),
      spacing: () => SPACING,
      rand: mulberry(1),
      deadline: Date.now() + 3000,
    });

    expect(before).toBeCloseTo(4 * 50 + 3 * SPACING);
    expect(result).not.toBeNull();
    // Two rows of two: 50 + 3 + 50, within the 0.1% minimum shrink step.
    expect(result!.extent).toBeLessThan(104);
    const placed = result!.items.map((it) => translate(it.shapes[it.shapeIdx].local, it.x, it.y));
    for (const p of placed) {
      for (const q of p) {
        expect(q.x).toBeGreaterThanOrEqual(-1e-9);
        expect(q.x).toBeLessThanOrEqual(50 + SPACING + 50 + 1e-9);
        expect(q.y).toBeGreaterThanOrEqual(-1e-9);
      }
    }
    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++) {
        expect(polygonsOverlap(placed[i], placed[j])).toBe(false);
        // Clipper's 1 µm grid rounds the NFP — allow that, nothing more.
        expect(polygonMinDistance(placed[i], placed[j])).toBeGreaterThanOrEqual(SPACING - 0.01);
      }
    }
  });

  it('keeps only layouts the caller accepts, so a rejected shorter one never replaces the best accepted one', () => {
    const cache = new NfpCache();
    const initial = columnOfSquares(4);
    const accepted: number[] = [];
    const result = compactStrip(initial, {
      sheetWidth: 50 + SPACING + 50,
      sheetHeight: 1000,
      axisIsWidth: false,
      nfp: (stationary, moving, spacing) => unionPolygons2(cache.getOrCompute(
        { partId: stationary.partId, rotationDeg: stationary.shape.rotationDeg, outline: stationary.shape.local },
        { partId: moving.partId, rotationDeg: moving.shape.rotationDeg, outline: moving.shape.local },
        spacing,
      )),
      spacing: () => SPACING,
      rand: mulberry(1),
      deadline: Date.now() + 3000,
      // Stands in for the true-outline check failing on every layout shorter than 150.
      accept: (items) => {
        const extent = usedExtent(items, false);
        if (extent < 150) return false;
        accepted.push(extent);
        return true;
      },
    });

    expect(result).not.toBeNull();
    expect(accepted.length).toBeGreaterThan(0);
    expect(result!.extent).toBeGreaterThanOrEqual(150);
    expect(result!.extent).toBeCloseTo(Math.min(...accepted));
  });

  it('stops once a window passes without enough shortening, long before the deadline', () => {
    const cache = new NfpCache();
    let clock = 0;
    const result = compactStrip(columnOfSquares(4), {
      sheetWidth: 50 + SPACING + 50,
      sheetHeight: 1000,
      axisIsWidth: false,
      nfp: (stationary, moving, spacing) => unionPolygons2(cache.getOrCompute(
        { partId: stationary.partId, rotationDeg: stationary.shape.rotationDeg, outline: stationary.shape.local },
        { partId: moving.partId, rotationDeg: moving.shape.rotationDeg, outline: moving.shape.local },
        spacing,
      )),
      spacing: () => SPACING,
      rand: mulberry(1),
      // Each reading advances 1 ms; without the stall rule the run would end at the deadline.
      now: () => ++clock,
      deadline: 2e6,
      stall: { windowMs: 20000, ratio: 0.005 },
    });
    expect(result).not.toBeNull();
    expect(result!.extent).toBeLessThan(104);
    expect(clock).toBeLessThan(1e6);
  });

  it('never fires on a frozen clock, so a work-limited run is unchanged', () => {
    const run = (stall?: { windowMs: number; ratio: number }) => {
      const cache = new NfpCache();
      return compactStrip(columnOfSquares(4), {
        sheetWidth: 50 + SPACING + 50,
        sheetHeight: 1000,
        axisIsWidth: false,
        nfp: (stationary, moving, spacing) => unionPolygons2(cache.getOrCompute(
          { partId: stationary.partId, rotationDeg: stationary.shape.rotationDeg, outline: stationary.shape.local },
          { partId: moving.partId, rotationDeg: moving.shape.rotationDeg, outline: moving.shape.local },
          spacing,
        )),
        spacing: () => SPACING,
        rand: mulberry(3),
        now: () => 0,
        deadline: 1,
        maxAttempts: 40,
        stall,
      });
    };
    expect(run({ windowMs: 1, ratio: 0.5 })?.extent).toBe(run()?.extent);
  });

  it('offers nothing when one item is too long for any shorter strip, so a reshuffle at the same length never counts', () => {
    const cache = new NfpCache();
    const bar: Polygon = [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 300 }, { x: 0, y: 300 }];
    const items: CompactionItem[] = [
      { partId: 'bar', hasBendLines: false, shapes: [{ rotationDeg: 0, local: bar, minX: 0, minY: 0, maxX: 50, maxY: 300 }], shapeIdx: 0, x: 0, y: 0 },
      ...columnOfSquares(3).map((it) => ({ ...it, x: 50 + SPACING })),
    ];
    let offered = 0;
    const result = compactStrip(items, {
      sheetWidth: 400,
      sheetHeight: 1000,
      axisIsWidth: false,
      nfp: (stationary, moving, spacing) => unionPolygons2(cache.getOrCompute(
        { partId: stationary.partId, rotationDeg: stationary.shape.rotationDeg, outline: stationary.shape.local },
        { partId: moving.partId, rotationDeg: moving.shape.rotationDeg, outline: moving.shape.local },
        spacing,
      )),
      spacing: () => SPACING,
      rand: mulberry(1),
      deadline: Infinity,
      maxAttempts: 30,
      accept: () => {
        offered++;
        return true;
      },
    });
    expect(result).toBeNull();
    expect(offered).toBe(0);
  });

  it('returns null when the layout cannot get shorter', () => {
    const cache = new NfpCache();
    const result = compactStrip(columnOfSquares(1).concat({ ...columnOfSquares(1)[0], x: 50 + SPACING }), {
      sheetWidth: 50 + SPACING + 50,
      sheetHeight: 1000,
      axisIsWidth: false,
      nfp: (stationary, moving, spacing) => unionPolygons2(cache.getOrCompute(
        { partId: stationary.partId, rotationDeg: stationary.shape.rotationDeg, outline: stationary.shape.local },
        { partId: moving.partId, rotationDeg: moving.shape.rotationDeg, outline: moving.shape.local },
        spacing,
      )),
      spacing: () => SPACING,
      rand: mulberry(1),
      deadline: Date.now() + 300,
    });
    expect(result).toBeNull();
  });
});
