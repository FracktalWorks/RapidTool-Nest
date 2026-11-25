import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { simplifyOutlineSafe, nfpEpsilonForSpacing } from '../../packages/nest-core/src/nfp/safeSimplify';
import { pointInPolygon, pointToSegmentDistance } from '../../packages/nest-core/src/geometry/polygon';
import { parseDXF } from '../../packages/nest-core/src/dxf/parser';
import type { Polygon } from '../../packages/nest-core/src/types';

const FIXTURES_DIR = join(__dirname, '..', 'fixtures');

function loadOutline(fileName: string): Polygon {
  const content = readFileSync(join(FIXTURES_DIR, fileName), 'utf-8');
  const { parts } = parseDXF(content, fileName);
  return parts[0].outline;
}

/** Every point of `original` must be inside-or-on `simplified` — the safety contract `simplifyOutlineSafe` exists to guarantee. Returns the max distance any violating point sits outside, or 0 if fully contained. */
function maxUnsafeProtrusion(original: Polygon, simplified: Polygon): number {
  let max = 0;
  for (const p of original) {
    if (pointInPolygon(p, simplified)) continue;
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

describe('nfpEpsilonForSpacing', () => {
  it('scales with spacing, capped at 0.2mm', () => {
    expect(nfpEpsilonForSpacing(1)).toBeCloseTo(0.1, 6);
    expect(nfpEpsilonForSpacing(2)).toBeCloseTo(0.2, 6);
    expect(nfpEpsilonForSpacing(3)).toBeCloseTo(0.2, 6);
    expect(nfpEpsilonForSpacing(20)).toBeCloseTo(0.2, 6);
  });
});

describe('simplifyOutlineSafe — containment guarantee', () => {
  const EPS = 0.2;

  it('fully contains a synthetic rectangle', () => {
    const rect: Polygon = [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 30 }, { x: 0, y: 30 }];
    const safe = simplifyOutlineSafe(rect, EPS);
    expect(maxUnsafeProtrusion(rect, safe)).toBe(0);
  });

  it('fully contains a synthetic concave notch', () => {
    const notched: Polygon = [
      { x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 10 }, { x: 20, y: 10 },
      { x: 20, y: 20 }, { x: 40, y: 20 }, { x: 40, y: 30 }, { x: 0, y: 30 },
    ];
    const safe = simplifyOutlineSafe(notched, EPS);
    expect(maxUnsafeProtrusion(notched, safe)).toBe(0);
  });

  it('fully contains near-collinear vertices', () => {
    const almostFlat: Polygon = [
      { x: 0, y: 0 }, { x: 2.5, y: 0.0001 }, { x: 5, y: 0 }, { x: 7.5, y: 0.0001 },
      { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 },
    ];
    const safe = simplifyOutlineSafe(almostFlat, EPS);
    expect(maxUnsafeProtrusion(almostFlat, safe)).toBe(0);
  });

  it('fully contains a deliberately acute (~11deg apex) spike, where the miter join falls back to a squared join', () => {
    // Clipper's ClipperOffset defaults to miterLimit=2, which squares off
    // (bevels) any join whose miter ratio would exceed that — roughly any
    // interior angle under ~60deg. This spike's apex is ~11deg, well past
    // that threshold, so the offset corner here is NOT a full sharp miter
    // extension — this is the real test of whether containment still holds
    // at a squared join, not just an assumption from the general
    // DP-deviation argument (which only covers the straight edges, not the
    // corner-join geometry). The near-collinear points flanking the apex
    // are there so DP actually removes something near the tip, rather than
    // the apex passing through untouched.
    const spike: Polygon = [
      { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 },
      { x: 55, y: 100 }, { x: 52.5, y: 125.05 }, { x: 50, y: 150 }, { x: 47.5, y: 124.95 }, { x: 45, y: 100 },
      { x: 0, y: 100 },
    ];
    const safe = simplifyOutlineSafe(spike, EPS);
    expect(safe.length).toBeLessThan(spike.length); // confirms DP actually removed something near the tip
    expect(maxUnsafeProtrusion(spike, safe)).toBe(0);
  });

  it('fully contains a tessellated circle', () => {
    const circle: Polygon = Array.from({ length: 128 }, (_, i) => {
      const a = (i / 128) * Math.PI * 2;
      return { x: 100 + 100 * Math.cos(a), y: 100 + 100 * Math.sin(a) };
    });
    const safe = simplifyOutlineSafe(circle, EPS);
    expect(maxUnsafeProtrusion(circle, safe)).toBe(0);
  });

  it.each([
    'Top_Plate_Sheet_Metal_Section_T_1.2mm.dxf',
    'Z_Frame 1_T_1.2mm.dxf',
    'Abstract Geometric Mosaic Bauhaus Pattern--Geometric-Bauhaus-Abstract-Pattern-Vector.dxf',
  ])('fully contains the real DXF-tessellated outline from %s', (fileName) => {
    const outline = loadOutline(fileName);
    const safe = simplifyOutlineSafe(outline, EPS);
    expect(maxUnsafeProtrusion(outline, safe)).toBe(0);
  });

  it('reduces vertex count on heavily-tessellated real geometry, not just grows it back to the original', () => {
    const outline = loadOutline('Abstract Geometric Mosaic Bauhaus Pattern--Geometric-Bauhaus-Abstract-Pattern-Vector.dxf');
    const safe = simplifyOutlineSafe(outline, EPS);
    expect(safe.length).toBeLessThan(outline.length);
  });
});
