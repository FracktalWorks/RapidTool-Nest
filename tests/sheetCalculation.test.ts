import { describe, it, expect } from 'vitest';
import type { NestResult } from '@rapidtool/nest-core';
import { estimateRequiredSheets } from '../src/utils/sheetCalculation';
import type { PartMeta } from '../src/stores/nestStore';
import type { SheetState } from '../src/stores/sheetStore';

describe('estimateRequiredSheets', () => {
  const dummySheet: SheetState = {
    width: 1000,
    height: 2000,
    spacing: 3,
    borderGap: 5,
    sheetCount: 1,
  };

  const dummyParts: PartMeta[] = [
    {
      id: 'p1',
      sourceFileName: 'part1.dxf',
      quantity: 10,
      bbox: { width: 600, height: 120 },
      rotationAllowed: [0, 90, 180, 270],
    },
    {
      id: 'p2',
      sourceFileName: 'part2.dxf',
      quantity: 60,
      bbox: { width: 600, height: 120 },
      rotationAllowed: [0, 90, 180, 270],
    },
  ];

  it('calculates required sheets empirically based on partial NestResult', () => {
    // 13 placed out of 70 on 1 sheet (exact scenario from user screenshot)
    const partialResult: NestResult = {
      sheets: [{ placements: Array(13).fill({ partId: 'p1', x: 0, y: 0, rotationDeg: 0 }) }],
      requested: 70,
      placed: 13,
      failureReason: null,
    };

    const needed = estimateRequiredSheets(dummyParts, dummySheet, partialResult);
    // 70 / 13 = 5.38 => 6 sheets
    expect(needed).toBe(6);
  });

  it('returns current sheet count if all parts were placed', () => {
    const fullResult: NestResult = {
      sheets: [{ placements: Array(10).fill({ partId: 'p1', x: 0, y: 0, rotationDeg: 0 }) }],
      requested: 10,
      placed: 10,
      failureReason: null,
    };

    const needed = estimateRequiredSheets(dummyParts.slice(0, 1), dummySheet, fullResult);
    expect(needed).toBe(1);
  });

  it('estimates sheets geometrically when no nest result exists', () => {
    // 70 parts of 603x123mm = ~74,169 mm2 per part * 70 = ~5,191,830 mm2
    // usable sheet = 990 x 1990 = 1,970,100 mm2 * 0.65 packing = 1,280,565 mm2
    // 5,191,830 / 1,280,565 = ~4.05 => 5 sheets
    const needed = estimateRequiredSheets(dummyParts, dummySheet, null);
    expect(needed).toBeGreaterThanOrEqual(4);
    expect(needed).toBeLessThanOrEqual(7);
  });

  it('returns at least 1 sheet if parts list is empty or quantities are 0', () => {
    expect(estimateRequiredSheets([], dummySheet, null)).toBe(1);
  });
});
