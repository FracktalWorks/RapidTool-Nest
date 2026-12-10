import { describe, it, expect } from 'vitest';
import { nestNFP } from '../../packages/nest-core/src/nfp/nestNFP';
import type { Part, SheetConfig } from '../../packages/nest-core/src/types';
import { rectOutline, testPart } from './testParts';

function rect(id: string, w: number, h: number, quantity: number): Part {
  return testPart(id, rectOutline(w, h), quantity, [0, 90]);
}

const L = testPart('L', [{ x: 0, y: 0 }, { x: 120, y: 0 }, { x: 120, y: 40 }, { x: 40, y: 40 }, { x: 40, y: 120 }, { x: 0, y: 120 }], 3);

const parts = [rect('a', 150, 60, 3), rect('b', 80, 80, 4), L];
const sheet: SheetConfig = { width: 400, height: 1000, spacing: 3, borderGap: 5, sheetCount: 1, bendClearance: 0 } as SheetConfig;

describe('nestNFP reproducible benchmark mode', () => {
  it('gives the identical layout for the same seed and work limits when the clock is frozen', async () => {
    const options = { seed: 7, clock: () => 0, workLimits: { layouts: 4, compactionAttempts: 6 } };
    const first = await nestNFP(parts, sheet, options);
    const second = await nestNFP(parts, sheet, options);
    expect(first.placed).toBe(first.requested);
    expect(second).toEqual(first);
  }, 60000);
});
