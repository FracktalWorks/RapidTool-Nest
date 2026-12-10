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

type Placements = NestResult['sheets'][number]['placements'];

function result(placements: Placements, requested = 2): NestResult {
  return { sheets: [{ placements }], requested, placed: placements.length, failureReason: null };
}

function multiSheet(...sheets: Placements[]): NestResult {
  const placed = sheets.reduce((n, s) => n + s.length, 0);
  return { sheets: sheets.map((placements) => ({ placements })), requested: placed, placed, failureReason: null };
}

describe('nestResultCost', () => {
  it('measures used length on the rotated true outline along the long axis, and the extent across the other', () => {
    // Rotating 90° about the centroid (50, 10) makes the bar span x = 40..60, y = -40..60.
    const r = result([{ partId: 'bar', x: 0, y: 100, rotationDeg: 90 }], 1);
    expect(nestResultCost(r, [bar], portrait).usedLength).toBeCloseTo(160);
    expect(nestResultCost(r, [bar], portrait).usedAcross).toBeCloseTo(60);
    // Landscape sheet: the long axis is x.
    expect(nestResultCost(r, [bar], landscape).usedLength).toBeCloseTo(60);
    expect(nestResultCost(r, [bar], landscape).usedAcross).toBeCloseTo(160);
  });

  it('measures the last sheet only — a full first sheet no longer hides how much of the last one is used', () => {
    const r = multiSheet(
      [{ partId: 'bar', x: 0, y: 900, rotationDeg: 0 }],
      [{ partId: 'bar', x: 0, y: 50, rotationDeg: 0 }],
    );
    expect(nestResultCost(r, [bar], portrait).usedLength).toBeCloseTo(70);
  });
});

describe('compareNestResultCosts', () => {
  it('ranks more placed first, then fewer sheets, then shorter used length', () => {
    const short = nestResultCost(result([{ partId: 'bar', x: 0, y: 0, rotationDeg: 0 }, { partId: 'bar', x: 0, y: 30, rotationDeg: 0 }]), [bar], portrait);
    const long = nestResultCost(result([{ partId: 'bar', x: 0, y: 0, rotationDeg: 0 }, { partId: 'bar', x: 0, y: 300, rotationDeg: 0 }]), [bar], portrait);
    const partial = nestResultCost(result([{ partId: 'bar', x: 0, y: 0, rotationDeg: 0 }]), [bar], portrait);
    expect(compareNestResultCosts(short, long)).toBeLessThan(0);
    expect(compareNestResultCosts(long, partial)).toBeLessThan(0);
    expect(compareNestResultCosts({ ...short, sheets: 2 }, { ...long, sheets: 1 })).toBeGreaterThan(0);
  });

  it('ranks the layout kept together above the one strung over the sheet', () => {
    const together = nestResultCost(result([{ partId: 'bar', x: 0, y: 0, rotationDeg: 0 }, { partId: 'bar', x: 0, y: 30, rotationDeg: 0 }]), [bar], portrait);
    // Half a millimetre shorter, but the second bar blocks the full-height piece beside the first.
    const strung = nestResultCost(result([{ partId: 'bar', x: 0, y: 0, rotationDeg: 0 }, { partId: 'bar', x: 380, y: 29.5, rotationDeg: 0 }]), [bar], portrait);
    expect(compareNestResultCosts(together, strung)).toBeLessThan(0);
    expect(compareNestResultCosts(strung, together)).toBeGreaterThan(0);
  });

  it('lets a used length shorter by more than the tie band win, even leaving a smaller offcut', () => {
    const wideShort = nestResultCost(result([{ partId: 'bar', x: 0, y: 0, rotationDeg: 0 }, { partId: 'bar', x: 380, y: 0, rotationDeg: 0 }]), [bar], portrait);
    const narrowLong = nestResultCost(result([{ partId: 'bar', x: 0, y: 0, rotationDeg: 0 }, { partId: 'bar', x: 0, y: 30, rotationDeg: 0 }]), [bar], portrait);
    // Cut margin 5 mm. Side by side: one piece above, 500 × 975. Stacked: 395 × 1000 beside, 105 × 945 above.
    expect(wideShort.offcutArea).toBeCloseTo(487_500);
    expect(narrowLong.offcutArea).toBeCloseTo(494_225);
    expect(compareNestResultCosts(wideShort, narrowLong)).toBeLessThan(0);
  });

  it('within the length band, ranks by the offcut, then the stair area, then the extent across', () => {
    const low = nestResultCost(result([{ partId: 'bar', x: 0, y: 0, rotationDeg: 0 }, { partId: 'bar', x: 0, y: 30, rotationDeg: 0 }]), [bar], portrait);
    expect(compareNestResultCosts({ ...low, offcutArea: low.offcutArea + 500, usedLength: low.usedLength + 0.5, usedAcross: low.usedAcross + 100 }, low)).toBeLessThan(0);
    expect(compareNestResultCosts({ ...low, stairArea: low.stairArea - 500, usedAcross: low.usedAcross + 100 }, low)).toBeLessThan(0);
    expect(compareNestResultCosts({ ...low, offcutArea: low.offcutArea + 50, usedAcross: low.usedAcross - 1 }, low)).toBeLessThan(0);
  });

  it('compares multi-sheet layouts by their last sheet', () => {
    const shortLast = nestResultCost(multiSheet([{ partId: 'bar', x: 0, y: 900, rotationDeg: 0 }], [{ partId: 'bar', x: 0, y: 50, rotationDeg: 0 }]), [bar], portrait);
    const longLast = nestResultCost(multiSheet([{ partId: 'bar', x: 0, y: 0, rotationDeg: 0 }], [{ partId: 'bar', x: 0, y: 400, rotationDeg: 0 }]), [bar], portrait);
    expect(compareNestResultCosts(shortLast, longLast)).toBeLessThan(0);
  });
});
