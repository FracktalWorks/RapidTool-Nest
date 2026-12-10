import { describe, it, expect } from 'vitest';
import { nestNFP } from '../../packages/nest-core/src/nfp/nestNFP';
import type { NestStopReason, Part, SheetConfig } from '../../packages/nest-core/src/types';
import { rectOutline, testPart } from './testParts';

async function run(parts: Part[], sheet: SheetConfig, workLimits: { layouts: number; compactionAttempts: number }) {
  let reason: NestStopReason | null = null;
  const result = await nestNFP(parts, sheet, {
    clock: () => 0,
    workLimits,
    onFinish: (r) => {
      reason = r;
    },
  });
  return { result, reason: reason as NestStopReason | null };
}

describe('nestNFP stop reason', () => {
  it('reports time_limit when the work limit cuts the search short', async () => {
    const sheet = { width: 600, height: 1200, spacing: 3, borderGap: 5, sheetCount: 1, bendClearance: 0 } as SheetConfig;
    const parts = [testPart('a', rectOutline(150, 60), 4), testPart('b', rectOutline(80, 80), 4), testPart('c', rectOutline(220, 40), 3)];
    const { reason } = await run(parts, sheet, { layouts: 1, compactionAttempts: 1 });
    expect(reason).toBe('time_limit');
  });

  it('reports converged when every stage stops on its own', async () => {
    // The 800 mm part fixes the length, so compaction ends at its floor; the search then stops improving.
    const sheet = { width: 500, height: 1000, spacing: 3, borderGap: 5, sheetCount: 1, bendClearance: 0 } as SheetConfig;
    const parts = [testPart('tall', rectOutline(100, 800), 1, [0]), testPart('small', rectOutline(50, 50), 3)];
    const { reason } = await run(parts, sheet, { layouts: 200, compactionAttempts: 200 });
    expect(reason).toBe('converged');
  });
});
