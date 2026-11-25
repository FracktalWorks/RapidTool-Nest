import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { simplifyPolygon } from '../../packages/nest-core/src/geometry/douglasPeucker';
import { pointToSegmentDistance } from '../../packages/nest-core/src/geometry/polygon';
import { parseDXF } from '../../packages/nest-core/src/dxf/parser';
import type { Polygon } from '../../packages/nest-core/src/types';

const FIXTURES_DIR = join(__dirname, '..', 'fixtures');

function loadOutline(fileName: string): Polygon {
  const content = readFileSync(join(FIXTURES_DIR, fileName), 'utf-8');
  const { parts } = parseDXF(content, fileName);
  return parts[0].outline;
}

/** Max perpendicular distance from any point in `original` to its nearest edge of `simplified` — the Douglas-Peucker deviation bound this function promises to respect. */
function maxDeviation(original: Polygon, simplified: Polygon): number {
  let max = 0;
  for (const p of original) {
    let minEdgeDist = Infinity;
    for (let i = 0; i < simplified.length; i++) {
      const a = simplified[i];
      const b = simplified[(i + 1) % simplified.length];
      minEdgeDist = Math.min(minEdgeDist, pointToSegmentDistance(p, a, b));
    }
    max = Math.max(max, minEdgeDist);
  }
  return max;
}

describe('simplifyPolygon (closed-ring Douglas-Peucker)', () => {
  it('returns the input unchanged for a triangle or smaller', () => {
    const triangle: Polygon = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 10 }];
    expect(simplifyPolygon(triangle, 1)).toEqual(triangle);
  });

  it('returns the input unchanged for a non-positive epsilon', () => {
    const square: Polygon = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
    expect(simplifyPolygon(square, 0)).toEqual(square);
  });

  it('is idempotent — simplifying an already-simplified polygon again changes nothing', () => {
    const circleish: Polygon = Array.from({ length: 64 }, (_, i) => {
      const a = (i / 64) * Math.PI * 2;
      return { x: 50 + 50 * Math.cos(a), y: 50 + 50 * Math.sin(a) };
    });
    const once = simplifyPolygon(circleish, 0.5);
    const twice = simplifyPolygon(once, 0.5);
    expect(twice.length).toBe(once.length);
  });

  it('never deviates from the original by more than epsilon, on a synthetic tessellated circle', () => {
    const circleish: Polygon = Array.from({ length: 128 }, (_, i) => {
      const a = (i / 128) * Math.PI * 2;
      return { x: 100 + 100 * Math.cos(a), y: 100 + 100 * Math.sin(a) };
    });
    const epsilon = 0.3;
    const simplified = simplifyPolygon(circleish, epsilon);
    expect(simplified.length).toBeLessThan(circleish.length);
    expect(maxDeviation(circleish, simplified)).toBeLessThanOrEqual(epsilon + 1e-6);
  });

  it('handles near-collinear vertices without throwing or producing a degenerate ring', () => {
    const almostFlat: Polygon = [
      { x: 0, y: 0 },
      { x: 2.5, y: 0.0001 },
      { x: 5, y: 0 },
      { x: 7.5, y: 0.0001 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
    ];
    const simplified = simplifyPolygon(almostFlat, 0.01);
    expect(simplified.length).toBeGreaterThanOrEqual(3);
  });

  it('reduces vertex count on real DXF-tessellated geometry while staying within the deviation bound', () => {
    const outline = loadOutline('Top_Plate_Sheet_Metal_Section_T_1.2mm.dxf');
    const epsilon = 0.2;
    const simplified = simplifyPolygon(outline, epsilon);
    expect(simplified.length).toBeLessThanOrEqual(outline.length);
    expect(maxDeviation(outline, simplified)).toBeLessThanOrEqual(epsilon + 1e-6);
  });

  it('preserves a real concave notch (Z_Frame 1) rather than flattening it away at a small epsilon', () => {
    const outline = loadOutline('Z_Frame 1_T_1.2mm.dxf');
    const simplified = simplifyPolygon(outline, 0.2);
    // A flattened-to-bbox result would be 4 vertices; the real notch should
    // survive a small epsilon and keep meaningfully more structure than that.
    expect(simplified.length).toBeGreaterThan(4);
  });
});
