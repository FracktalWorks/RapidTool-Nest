import { describe, it, expect } from 'vitest';
import { FLOAT_EPSILON_MM, polygonMinDistance, polygonsCollide, polygonsOverlap, translate } from '../../packages/nest-core/src/geometry/polygon';
import type { Polygon } from '../../packages/nest-core/src/types';

/** The all-pairs definition `polygonsCollide` must keep matching. */
function reference(a: Polygon, b: Polygon, spacing: number): boolean {
  if (polygonsOverlap(a, b)) return true;
  if (spacing <= 0) return false;
  return polygonMinDistance(a, b) < spacing - FLOAT_EPSILON_MM;
}

/** Deterministic pseudo-random source, so a failure reproduces. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** A star-ish simple polygon: radius varies by angle, so it is concave and has many short edges like a tessellated curve. */
function blob(rand: () => number, cx: number, cy: number, radius: number, points: number): Polygon {
  return Array.from({ length: points }, (_, i) => {
    const t = (i / points) * 2 * Math.PI;
    const r = radius * (0.55 + 0.45 * rand());
    return { x: cx + r * Math.cos(t), y: cy + r * Math.sin(t) };
  });
}

function square(x: number, y: number, size: number): Polygon {
  return [{ x, y }, { x: x + size, y }, { x: x + size, y: y + size }, { x, y: y + size }];
}

describe('polygonsCollide', () => {
  it('agrees with the all-pairs overlap + distance check on random concave pairs at many gaps and spacings', () => {
    const rand = rng(1324);
    let collisions = 0;
    let checks = 0;
    for (let k = 0; k < 400; k++) {
      const a = blob(rand, 0, 0, 20 + 30 * rand(), 6 + Math.floor(60 * rand()));
      const b0 = blob(rand, 0, 0, 20 + 30 * rand(), 6 + Math.floor(60 * rand()));
      const angle = rand() * 2 * Math.PI;
      const dist = 100 * rand();
      const b = translate(b0, dist * Math.cos(angle), dist * Math.sin(angle));
      for (const spacing of [0, 1e-7, 0.5, 3, 10]) {
        const expected = reference(a, b, spacing);
        expect(polygonsCollide(a, b, spacing), `pair ${k}, spacing ${spacing}`).toBe(expected);
        if (expected) collisions++;
        checks++;
      }
    }
    // Both outcomes are exercised, not just one.
    expect(collisions).toBeGreaterThan(checks / 10);
    expect(collisions).toBeLessThan(checks * 0.9);
  });

  it('matches at the exact spacing boundary and for containment without crossing edges', () => {
    const a = square(0, 0, 10);
    // The real cut-off is spacing − FLOAT_EPSILON_MM, so probe either side of it too.
    const cutoff = 3 - FLOAT_EPSILON_MM;
    for (const gap of [3 - 1e-3, cutoff - 1e-9, cutoff, cutoff + 1e-9, 3 - 1e-7, 3, 3 + 1e-7, 3 + 1e-3]) {
      const b = square(10 + gap, 2, 5);
      expect(polygonsCollide(a, b, 3)).toBe(reference(a, b, 3));
    }
    // A plus sign: the bars cross, but no corner of either lies inside the
    // other, so only the edge-crossing test can see it.
    const bar: Polygon = [{ x: -20, y: -1 }, { x: 20, y: -1 }, { x: 20, y: 1 }, { x: -20, y: 1 }];
    const upright: Polygon = [{ x: -1, y: -20 }, { x: 1, y: -20 }, { x: 1, y: 20 }, { x: -1, y: 20 }];
    expect(reference(bar, upright, 0)).toBe(true);
    expect(polygonsCollide(bar, upright, 0)).toBe(true);
    const inner = square(3, 3, 2);
    expect(polygonsCollide(a, inner, 0)).toBe(true);
    expect(polygonsCollide(inner, a, 3)).toBe(true);
    expect(polygonsCollide(a, [], 3)).toBe(false);
  });
});
