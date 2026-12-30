import { afterEach, describe, it, expect } from 'vitest';
import { calculateJobMetrics, calculateSheetMetrics } from '../../src/utils/nestMetrics';
import { geometryCache } from '../../src/stores/geometryCache';
import type { NestResult, NestSheet, SheetConfig } from '../../packages/nest-core/src/types';
import { rectOutline } from './testParts';

const sheetConfig: SheetConfig = { width: 1250, height: 2500, spacing: 3, borderGap: 5, sheetCount: 1, bendClearance: 0 };
// One tall part with a low band of parts 3 mm beside it (tests/unit/remnant.test.ts): on the machine the
// second piece steps down over the band; on a shear there's no room between the parts to step.
const sheet: NestSheet = {
  placements: [
    { partId: 'tall', x: 5, y: 5, rotationDeg: 0 },
    { partId: 'band', x: 468, y: 5, rotationDeg: 0 },
  ],
};

function setParts() {
  geometryCache.set('tall', rectOutline(460, 409));
  geometryCache.set('band', rectOutline(650, 97));
}

/** A shear cut runs straight through: from one sheet edge to the other, or from an earlier cut to a sheet edge. */
function straightThrough(cut: { x1: number; y1: number; x2: number; y2: number }) {
  if (cut.x1 === cut.x2) return Math.min(cut.y1, cut.y2) === 0 || Math.max(cut.y1, cut.y2) === sheetConfig.height;
  return Math.min(cut.x1, cut.x2) === 0 || Math.max(cut.x1, cut.x2) === sheetConfig.width;
}

describe('remnants cut on a shear', () => {
  afterEach(() => geometryCache.clear());

  it('calculateSheetMetrics cuts the remnant with straight through-cuts only when asked', () => {
    setParts();
    const machine = calculateSheetMetrics(sheet, 0, sheetConfig, undefined, false).remnant!;
    const shear = calculateSheetMetrics(sheet, 0, sheetConfig, undefined, true).remnant!;
    expect(machine.cuts.every(straightThrough)).toBe(false);
    expect(shear.cuts.length).toBeGreaterThan(0);
    expect(shear.cuts.every(straightThrough)).toBe(true);
    expect(shear.totalRemnantAreaMM2).toBeLessThan(machine.totalRemnantAreaMM2);
  });

  it('calculateJobMetrics passes the setting to every sheet', () => {
    setParts();
    const result: NestResult = { sheets: [sheet, sheet], requested: 4, placed: 4, failureReason: null };
    const shear = calculateJobMetrics(result, sheetConfig, true)!;
    const machine = calculateJobMetrics(result, sheetConfig, false)!;
    for (const s of shear.sheets) expect(s.remnant!.cuts.every(straightThrough)).toBe(true);
    expect(shear.overallRemnantPct).toBeLessThan(machine.overallRemnantPct);
  });
});
