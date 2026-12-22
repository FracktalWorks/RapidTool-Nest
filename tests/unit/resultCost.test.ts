import { describe, it, expect } from 'vitest';
import { nestResultCost, compareNestResultCosts, type NestResultCost } from '../../packages/nest-core/src/algorithms/resultCost';
import { mulberry32 } from '../../packages/nest-core/src/nfp/sequenceSearch';
import { closeCosts, nearBandCosts } from './costSamples';
import type { NestResult, SheetConfig } from '../../packages/nest-core/src/types';
import { rectOutline, testPart } from './testParts';

const bar = testPart('bar', rectOutline(100, 20), 2, [0, 90]);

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

  it('in the same 1 mm length bucket, ranks by the offcut, then the stair area, then the extent across', () => {
    const low = nestResultCost(result([{ partId: 'bar', x: 0, y: 0, rotationDeg: 0 }, { partId: 'bar', x: 0, y: 30, rotationDeg: 0 }]), [bar], portrait);
    expect(compareNestResultCosts({ ...low, offcutArea: low.offcutArea + 500, usedLength: low.usedLength + 0.4, usedAcross: low.usedAcross + 100 }, low)).toBeLessThan(0);
    // The bucket is centred on the whole-millimetre length: 0.6 mm longer is the next one, and length decides.
    expect(compareNestResultCosts({ ...low, offcutArea: low.offcutArea + 500, usedLength: low.usedLength + 0.6 }, low)).toBeGreaterThan(0);
    expect(compareNestResultCosts({ ...low, stairArea: low.stairArea - 500, usedAcross: low.usedAcross + 100 }, low)).toBeLessThan(0);
    expect(compareNestResultCosts({ ...low, offcutArea: low.offcutArea + 20, usedAcross: low.usedAcross - 1 }, low)).toBeLessThan(0);
    expect(compareNestResultCosts({ ...low, offcutArea: low.offcutArea - 20, usedAcross: low.usedAcross - 1 }, low)).toBeLessThan(0);
  });

  it('compares multi-sheet layouts by their last sheet', () => {
    const shortLast = nestResultCost(multiSheet([{ partId: 'bar', x: 0, y: 900, rotationDeg: 0 }], [{ partId: 'bar', x: 0, y: 50, rotationDeg: 0 }]), [bar], portrait);
    const longLast = nestResultCost(multiSheet([{ partId: 'bar', x: 0, y: 0, rotationDeg: 0 }], [{ partId: 'bar', x: 0, y: 400, rotationDeg: 0 }]), [bar], portrait);
    expect(compareNestResultCosts(shortLast, longLast)).toBeLessThan(0);
  });
});

describe('compareNestResultCosts order', () => {
  const sign = (a: NestResultCost, b: NestResultCost) => Math.sign(compareNestResultCosts(a, b));
  const permutations = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];

  /** Violations of each strict-weak-order property over `count` triples. */
  function violations(sample: (rand: () => number) => NestResultCost[], count: number) {
    const rand = mulberry32(1535);
    const found = { irreflexivity: 0, asymmetry: 0, transitivity: 0, incomparability: 0 };
    for (let n = 0; n < count; n++) {
      const t = sample(rand);
      for (const x of t) if (sign(x, x) !== 0) found.irreflexivity++;
      for (const [i, j] of [[0, 1], [1, 2], [0, 2]]) if (sign(t[i], t[j]) !== -sign(t[j], t[i])) found.asymmetry++;
      for (const [i, j, k] of permutations) {
        const ij = sign(t[i], t[j]);
        const jk = sign(t[j], t[k]);
        const ik = sign(t[i], t[k]);
        if (ij < 0 && jk < 0 && ik >= 0) found.transitivity++;
        if (ij === 0 && jk === 0 && ik !== 0) found.incomparability++;
      }
    }
    return found;
  }
  const none = { irreflexivity: 0, asymmetry: 0, transitivity: 0, incomparability: 0 };

  it('is a strict weak order on layouts packed along one axis, at a real sheet\'s magnitudes', () => {
    expect(violations((rand) => closeCosts(rand, 3), 50_000)).toEqual(none);
    expect(violations((rand) => closeCosts(rand, 3, 'width'), 20_000)).toEqual(none);
  });

  it('is a strict weak order on values a step apart around the tie bands', () => {
    expect(violations((rand) => nearBandCosts(rand, 3), 50_000)).toEqual(none);
  });

  it('ranks three layouts that each beat the next inside a 1 mm band in one order', () => {
    const base: NestResultCost = { placed: 30, sheets: 1, squeezeAxis: 'height', usedLength: 600.2, offcutArea: 1_000_000, stairArea: 0, usedAcross: 900 };
    const layouts = [base, { ...base, usedLength: 601.0, offcutArea: 1_002_000 }, { ...base, usedLength: 601.8, offcutArea: 1_004_000 }];
    const orders = permutations.map((p) => p.map((i) => layouts[i]).sort(compareNestResultCosts));
    for (const order of orders) expect(order).toEqual(orders[0]);
  });
});
