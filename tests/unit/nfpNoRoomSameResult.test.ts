import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Part, Polygon, SheetConfig } from '../../packages/nest-core/src/types';

const PLACEMENT = '../../packages/nest-core/src/nfp/placement';

function rect(id: string, w: number, h: number, quantity: number): Part {
  const outline: Polygon = [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];
  return { id, sourceFileName: id, outline, bbox: { width: w, height: h }, quantity, rotationAllowed: [0, 90] };
}

const parts: Part[] = [rect('plate', 90, 70, 8), rect('bar', 140, 20, 6), rect('tab', 30, 25, 20)];
const sheet: SheetConfig = { width: 150, height: 150, spacing: 2, borderGap: 0, sheetCount: 20, bendClearance: 0 };

/** Runs a whole nest with `findBestFit` wrapped: counted, and with its `onNoRoom` argument kept or dropped. */
async function nestWith(keepNoRoom: boolean) {
  vi.resetModules();
  let calls = 0;
  vi.doMock(PLACEMENT, async (importActual) => {
    const actual = await importActual<typeof import('../../packages/nest-core/src/nfp/placement')>();
    return {
      ...actual,
      findBestFit: (...args: Parameters<typeof actual.findBestFit>) => {
        calls++;
        if (!keepNoRoom) args[10] = undefined;
        return actual.findBestFit(...args);
      },
    };
  });
  const { nestNFP } = await import('../../packages/nest-core/src/nfp/nestNFP');
  const result = await nestNFP(parts, sheet, { seed: 1, clock: () => 0, workLimits: { layouts: 2, compactionAttempts: 2 } });
  return { result, calls };
}

// `runOneNfpPass` skips a sheet for a part once `findBestFit` reported no room there. A sheet only gains parts during a pass, so the skip must never change a layout — only how many calls it takes.
describe('no-room skip', () => {
  afterEach(() => {
    vi.doUnmock(PLACEMENT);
    vi.resetModules();
  });

  it('gives the same multi-sheet layout as trying every sheet, in fewer calls', async () => {
    const withSkip = await nestWith(true);
    const without = await nestWith(false);
    expect(withSkip.result.sheets.length).toBeGreaterThan(2);
    expect(withSkip.result.placed).toBe(withSkip.result.requested);
    expect(JSON.stringify(withSkip.result)).toBe(JSON.stringify(without.result));
    expect(withSkip.calls).toBeLessThan(without.calls);
  }, 120_000);
});
