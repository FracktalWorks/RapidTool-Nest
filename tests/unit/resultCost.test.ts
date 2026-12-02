import { describe, it, expect } from 'vitest';
import { nestResultCost, compareNestResultCosts } from '../../packages/nest-core/src/algorithms/resultCost';
import type { NestResult, Part, SheetConfig } from '../../packages/nest-core/src/types';

const bar: Part = {
  id: 'bar',
  name: 'bar',
  outline: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 20 }, { x: 0, y: 20 }],
  quantity: 2,
  rotationAllowed: [0, 90],
} as Part;

const portrait: SheetConfig = { width: 500, height: 1000, spacing: 3, borderGap: 5, sheetCount: 1 } as SheetConfig;
const landscape: SheetConfig = { ...portrait, width: 1000, height: 500 };

function result(placements: NestResult['sheets'][number]['placements'], requested = 2): NestResult {
  return { sheets: [{ placements }], requested, placed: placements.length, failureReason: null };
}

describe('nestResultCost', () => {
  it('measures used length on the rotated true outline along the long axis', () => {
    // Rotating 90° about the centroid (50, 10) makes the bar span y = -40..60.
    const r = result([{ partId: 'bar', x: 0, y: 100, rotationDeg: 90 }], 1);
    expect(nestResultCost(r, [bar], portrait).usedLength).toBeCloseTo(160);
    // Landscape sheet: the long axis is x, and the rotated bar spans x = 40..60.
    expect(nestResultCost(r, [bar], landscape).usedLength).toBeCloseTo(60);
  });

  it('ranks more placed first, then fewer sheets, then shorter used length', () => {
    const short = nestResultCost(result([{ partId: 'bar', x: 0, y: 0, rotationDeg: 0 }, { partId: 'bar', x: 0, y: 30, rotationDeg: 0 }]), [bar], portrait);
    const long = nestResultCost(result([{ partId: 'bar', x: 0, y: 0, rotationDeg: 0 }, { partId: 'bar', x: 0, y: 300, rotationDeg: 0 }]), [bar], portrait);
    const partial = nestResultCost(result([{ partId: 'bar', x: 0, y: 0, rotationDeg: 0 }]), [bar], portrait);
    expect(compareNestResultCosts(short, long)).toBeLessThan(0);
    expect(compareNestResultCosts(long, partial)).toBeLessThan(0);
    expect(compareNestResultCosts({ ...short, sheets: 2 }, { ...long, sheets: 1 })).toBeGreaterThan(0);
  });
});
