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

  it('still completes normally without a listener', async () => {
    const result = await nestNFP(parts, sheet, { seed: 3, clock: () => 0, workLimits: { layouts: 2, compactionAttempts: 2 } });
    expect(result.placed).toBe(result.requested);
  }, 60000);
});
