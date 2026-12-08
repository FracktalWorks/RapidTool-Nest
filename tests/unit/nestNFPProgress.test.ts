import { describe, it, expect } from 'vitest';
import { nestNFP } from '../../packages/nest-core/src/nfp/nestNFP';
import { nestResultCost, compareNestResultCosts } from '../../packages/nest-core/src/algorithms/resultCost';
import type { NestResult, Part, SheetConfig } from '../../packages/nest-core/src/types';

function rect(id: string, w: number, h: number, quantity: number): Part {
  return { id, name: id, outline: [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }], quantity, rotationAllowed: [0, 90] } as Part;
}

const parts = [rect('a', 150, 60, 3), rect('b', 80, 80, 4), rect('c', 200, 40, 2)];
const sheet: SheetConfig = { width: 400, height: 1000, spacing: 3, borderGap: 5, sheetCount: 1, bendClearance: 0 } as SheetConfig;

describe('nestNFP onImprovement', () => {
  it('reports complete layouts while searching, and the final result is never worse than any report', async () => {
    const reports: NestResult[] = [];
    const final = await nestNFP(parts, sheet, {
      seed: 3,
      clock: () => 0,
      workLimits: { layouts: 4, compactionAttempts: 8 },
      onImprovement: (r) => reports.push(r),
    });

    expect(reports.length).toBeGreaterThan(0);
    for (const r of reports) {
      expect(r.placed).toBe(r.requested);
      expect(r.sheets.flatMap((s) => s.placements)).toHaveLength(r.placed);
      expect(r.failureReason).toBeNull();
    }
    const finalCost = nestResultCost(final, parts, sheet);
    for (const r of reports) expect(compareNestResultCosts(finalCost, nestResultCost(r, parts, sheet))).toBeLessThanOrEqual(0);
  }, 60000);

  it('only reports a layout that beats the last one when one tall part fixes the used length', async () => {
    // A U with an open 285×285 pocket sets the length from the first layout on;
    // the strips can go beside it or into the pocket, which only the extent across tells apart.
    const u: Part = {
      id: 'u',
      name: 'u',
      outline: [
        { x: 0, y: 0 }, { x: 460, y: 0 }, { x: 460, y: 409 }, { x: 372.5, y: 409 },
        { x: 372.5, y: 124 }, { x: 87.5, y: 124 }, { x: 87.5, y: 409 }, { x: 0, y: 409 },
      ],
      quantity: 1,
      rotationAllowed: [0, 90, 180, 270],
    } as Part;
    const strips = [rect('s510', 510, 26, 1), rect('s265', 265, 30, 1), rect('s261', 261, 33, 1), rect('s124', 124, 15, 1), rect('s120', 120, 15, 1)];
    const job = [u, ...strips];
    const shopSheet: SheetConfig = { width: 1250, height: 2500, spacing: 3, borderGap: 5, sheetCount: 1, bendClearance: 0 } as SheetConfig;
    const reports: NestResult[] = [];
    const final = await nestNFP(job, shopSheet, {
      seed: 1,
      timeBudgetMs: 4000,
      onImprovement: (r) => reports.push(r),
    });

    const costs = reports.map((r) => nestResultCost(r, job, shopSheet));
    for (let i = 1; i < costs.length; i++) expect(compareNestResultCosts(costs[i], costs[i - 1])).toBeLessThan(0);
    const finalCost = nestResultCost(final, job, shopSheet);
    for (const c of costs) expect(compareNestResultCosts(finalCost, c)).toBeLessThanOrEqual(0);
    expect(finalCost.usedLength).toBeCloseTo(414, 0);
  }, 60000);

  it('on a multi-sheet job, reports only improvements, returns one at least as good, and draws every part it counts', async () => {
    const job = [rect('a', 150, 60, 14), rect('b', 80, 80, 8), rect('c', 200, 40, 6)];
    const small: SheetConfig = { width: 400, height: 600, spacing: 3, borderGap: 5, sheetCount: 3, bendClearance: 0 } as SheetConfig;
    const reports: NestResult[] = [];
    const final = await nestNFP(job, small, { seed: 2, timeBudgetMs: 4000, onImprovement: (r) => reports.push(r) });

    expect(final.sheets.length).toBeGreaterThan(1);
    for (const r of [...reports, final]) expect(r.sheets.flatMap((s) => s.placements)).toHaveLength(r.placed);
    const costs = reports.map((r) => nestResultCost(r, job, small));
    for (let i = 1; i < costs.length; i++) expect(compareNestResultCosts(costs[i], costs[i - 1])).toBeLessThan(0);
    const finalCost = nestResultCost(final, job, small);
    for (const c of costs) expect(compareNestResultCosts(finalCost, c)).toBeLessThanOrEqual(0);
  }, 60000);

  it('still completes normally without a listener', async () => {
    const result = await nestNFP(parts, sheet, { seed: 3, clock: () => 0, workLimits: { layouts: 2, compactionAttempts: 2 } });
    expect(result.placed).toBe(result.requested);
  }, 60000);
});
