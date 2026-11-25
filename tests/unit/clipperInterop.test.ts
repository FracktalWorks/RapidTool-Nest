import { describe, it, expect } from 'vitest';
import {
  toIntPoints,
  fromIntPoints,
  offsetPolygonOutwardMiter,
  minkowskiSumRaw,
  unionPolygons,
  differencePolygons,
  CLIPPER_SCALE,
} from '../../packages/nest-core/src/nfp/clipperInterop';
import { area } from '../../packages/nest-core/src/geometry/polygon';

describe('clipperInterop', () => {
  it('loads clipper-lib and runs a trivial offset + Minkowski-sum round trip', () => {
    const square = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
    const grown = offsetPolygonOutwardMiter(square, 1);
    expect(grown.length).toBeGreaterThan(0);
    expect(Math.min(...grown.map((p) => p.x))).toBeLessThan(0);
    expect(minkowskiSumRaw(square, square).length).toBeGreaterThan(0);
  });

  it('round-trips a polygon through toIntPoints/fromIntPoints without drift', () => {
    const square = [{ x: 1.5, y: 2.5 }, { x: 11.5, y: 2.5 }, { x: 11.5, y: 12.5 }, { x: 1.5, y: 12.5 }];
    const roundTripped = fromIntPoints(toIntPoints(square, CLIPPER_SCALE), CLIPPER_SCALE);
    for (let i = 0; i < square.length; i++) {
      expect(roundTripped[i].x).toBeCloseTo(square[i].x, 6);
      expect(roundTripped[i].y).toBeCloseTo(square[i].y, 6);
    }
  });

  it('offsetPolygonOutwardMiter grows a square outward by exactly deltaMm per side', () => {
    const square = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
    const grown = offsetPolygonOutwardMiter(square, 2);
    const xs = grown.map((p) => p.x);
    const ys = grown.map((p) => p.y);
    expect(Math.min(...xs)).toBeCloseTo(-2, 3);
    expect(Math.max(...xs)).toBeCloseTo(12, 3);
    expect(Math.min(...ys)).toBeCloseTo(-2, 3);
    expect(Math.max(...ys)).toBeCloseTo(12, 3);
  });

  it('minkowskiSumRaw of two unit squares produces a non-empty result containing the origin-touching region', () => {
    const square = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
    const result = minkowskiSumRaw(square, square);
    expect(result.length).toBeGreaterThan(0);
    // NFP(square, square) for two unit squares is itself a 2x2 square from (-1,-1) to (1,1).
    const allPoints = result.flat();
    const xs = allPoints.map((p) => p.x);
    const ys = allPoints.map((p) => p.y);
    expect(Math.min(...xs)).toBeCloseTo(-1, 3);
    expect(Math.max(...xs)).toBeCloseTo(1, 3);
    expect(Math.min(...ys)).toBeCloseTo(-1, 3);
    expect(Math.max(...ys)).toBeCloseTo(1, 3);
  });

  it('unionPolygons combines two overlapping squares into one region with the expected total area', () => {
    const a = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]; // area 100
    const b = [{ x: 5, y: 5 }, { x: 15, y: 5 }, { x: 15, y: 15 }, { x: 5, y: 15 }]; // area 100, overlapping a by a 5x5=25 square
    const result = unionPolygons([a, b]);
    const totalArea = result.reduce((sum, p) => sum + Math.abs(area(p)), 0);
    expect(totalArea).toBeCloseTo(100 + 100 - 25, 2);
  });

  it('differencePolygons carves a clip region out of a subject, leaving the correct remaining area', () => {
    const subject = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]; // area 100
    const clip = [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }, { x: 0, y: 4 }]; // area 16, fully inside subject's corner
    const result = differencePolygons([subject], [clip]);
    const totalArea = result.reduce((sum, p) => sum + Math.abs(area(p)), 0);
    expect(totalArea).toBeCloseTo(100 - 16, 2);
  });

  it('differencePolygons with an empty clip returns the subject unchanged', () => {
    const subject = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
    const result = differencePolygons([subject], []);
    const totalArea = result.reduce((sum, p) => sum + Math.abs(area(p)), 0);
    expect(totalArea).toBeCloseTo(100, 2);
  });
});
