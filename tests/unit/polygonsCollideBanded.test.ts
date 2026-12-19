import { describe, expect, it } from 'vitest';
import { FLOAT_EPSILON_MM, pointInPolygon, pointToSegmentDistance, polygonsCollide, segmentsIntersect, translate } from '../../packages/nest-core/src/geometry/polygon';
import type { Point, Polygon } from '../../packages/nest-core/src/types';

/** `polygonsCollide` as it was before big outlines looked up edges by band: every edge pair's boxes tested. */
function collideAllPairs(a: Polygon, b: Polygon, spacing: number): boolean {
  if (a.length === 0 || b.length === 0) return false;
  const SLACK = 1e-9;
  const limit = spacing - FLOAT_EPSILON_MM;
  const reach = Math.max(0, limit) + SLACK;
  const boxes = (p: Polygon) => p.map((v, i) => {
    const w = p[(i + 1) % p.length];
    return [Math.min(v.x, w.x), Math.min(v.y, w.y), Math.max(v.x, w.x), Math.max(v.y, w.y)];
  });
  const ba = boxes(a);
  const bb = boxes(b);
  const all = (bs: number[][]) => [Math.min(...bs.map((q) => q[0])), Math.min(...bs.map((q) => q[1])), Math.max(...bs.map((q) => q[2])), Math.max(...bs.map((q) => q[3]))];
  const [bMinX, bMinY, bMaxX, bMaxY] = all(bb);
  const [aMinX, aMinY, aMaxX, aMaxY] = all(ba);
  if (aMinX - bMaxX > reach || bMinX - aMaxX > reach || aMinY - bMaxY > reach || bMinY - aMaxY > reach) return false;
  const segDist = (a1: Point, a2: Point, b1: Point, b2: Point) =>
    segmentsIntersect(a1, a2, b1, b2) ? 0 : Math.min(pointToSegmentDistance(a1, b1, b2), pointToSegmentDistance(a2, b1, b2), pointToSegmentDistance(b1, a1, a2), pointToSegmentDistance(b2, a1, a2));
  for (let i = 0; i < a.length; i++) {
    const p = ba[i];
    if (p[0] - bMaxX > SLACK || bMinX - p[2] > SLACK || p[1] - bMaxY > SLACK || bMinY - p[3] > SLACK) continue;
    for (let j = 0; j < b.length; j++) {
      const q = bb[j];
      if (p[0] - q[2] > SLACK || q[0] - p[2] > SLACK || p[1] - q[3] > SLACK || q[1] - p[3] > SLACK) continue;
      if (segmentsIntersect(a[i], a[(i + 1) % a.length], b[j], b[(j + 1) % b.length])) return true;
    }
  }
  if (pointInPolygon(a[0], b) || pointInPolygon(b[0], a)) return true;
  if (spacing <= 0) return false;
  for (let i = 0; i < a.length; i++) {
    const p = ba[i];
    if (p[0] - bMaxX > reach || bMinX - p[2] > reach || p[1] - bMaxY > reach || bMinY - p[3] > reach) continue;
    for (let j = 0; j < b.length; j++) {
      const q = bb[j];
      const gx = Math.max(0, p[0] - q[2], q[0] - p[2]);
      const gy = Math.max(0, p[1] - q[3], q[1] - p[3]);
      if (gx * gx + gy * gy > reach * reach) continue;
      if (segDist(a[i], a[(i + 1) % a.length], b[j], b[(j + 1) % b.length]) < limit) return true;
    }
  }
  return false;
}

function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** A star-shaped outline of `n` vertices: a tessellated curve with notches, like a real part's. */
function star(rand: () => number, n: number, radius: number): Polygon {
  const lobes = 2 + Math.floor(rand() * 7);
  const depth = rand() * 0.6;
  return Array.from({ length: n }, (_, i) => {
    const t = (i / n) * 2 * Math.PI;
    const r = radius * (1 - depth * (0.5 + 0.5 * Math.sin(lobes * t)));
    return { x: r * Math.cos(t), y: r * Math.sin(t) };
  });
}

describe('polygonsCollide on big outlines', () => {
  it('gives the all-pairs answer on near-touching and overlapping outlines, at every spacing', () => {
    const rand = random(1528);
    let collided = 0;
    let clear = 0;
    for (let trial = 0; trial < 600; trial++) {
      const a = star(rand, 40 + Math.floor(rand() * 900), 50 + rand() * 100);
      const b = star(rand, 40 + Math.floor(rand() * 900), 50 + rand() * 100);
      const spacing = [0, 0.5, 3, 20][trial % 4];
      // Mostly near contact: offsets around the sum of the radii, so many pairs land within a few mm of `spacing`.
      const angle = rand() * 2 * Math.PI;
      const distance = 60 + rand() * 220;
      const moved = translate(a, distance * Math.cos(angle), distance * Math.sin(angle));
      const expected = collideAllPairs(moved, b, spacing);
      expect(polygonsCollide(moved, b, spacing)).toBe(expected);
      expect(polygonsCollide(b, moved, spacing)).toBe(collideAllPairs(b, moved, spacing));
      if (expected) collided++;
      else clear++;
    }
    expect(collided).toBeGreaterThan(100);
    expect(clear).toBeGreaterThan(100);
  }, 60_000);

  it('finds contact exactly at the spacing on a finely tessellated circle', () => {
    const circle = (n: number, r: number): Polygon => Array.from({ length: n }, (_, i) => ({ x: r * Math.cos((i / n) * 2 * Math.PI), y: r * Math.sin((i / n) * 2 * Math.PI) }));
    const b = circle(2000, 100);
    for (const spacing of [0, 3]) {
      for (const gap of [spacing - 0.01, spacing + 0.01, spacing + 1]) {
        const a = translate(circle(1500, 40), 140 + gap, 0);
        expect(polygonsCollide(a, b, spacing)).toBe(collideAllPairs(a, b, spacing));
      }
    }
    // One outline inside the other, no edges near: only the containment test can see it.
    const inside = translate(circle(800, 10), 5, 5);
    expect(polygonsCollide(inside, b, 3)).toBe(true);
    expect(polygonsCollide(b, inside, 3)).toBe(true);
  }, 60_000);
});
