import { afterEach, describe, it, expect } from 'vitest';
import { calculateSheetMetrics } from '../../src/utils/nestMetrics';
import { geometryCache } from '../../src/stores/geometryCache';
import type { NestSheet, SheetConfig } from '../../packages/nest-core/src/types';
import { rectOutline } from './testParts';

const sheetConfig: SheetConfig = { width: 1000, height: 2000, spacing: 3, borderGap: 5, sheetCount: 1, bendClearance: 0 };
// A 300 × 1900 strip at the left edge: packed along the width, it leaves a full-height offcut on the right.
const sheet: NestSheet = { placements: [{ partId: 'strip', x: 5, y: 5, rotationDeg: 0 }] };

describe('calculateSheetMetrics used length', () => {
  afterEach(() => geometryCache.clear());

  it('measures along the axis the result says it was packed along', () => {
    geometryCache.set('strip', rectOutline(300, 1900));
    expect(calculateSheetMetrics(sheet, 0, sheetConfig, 'width', false).usedLengthMM).toBeLessThan(400);
    expect(calculateSheetMetrics(sheet, 0, sheetConfig, 'height', false).usedLengthMM).toBeGreaterThan(1900);
  });

  it('reads the axis from the remnant when the result has none (a re-imported layout)', () => {
    geometryCache.set('strip', rectOutline(300, 1900));
    expect(calculateSheetMetrics(sheet, 0, sheetConfig, undefined, false).usedLengthMM).toBeLessThan(400);
  });
});
