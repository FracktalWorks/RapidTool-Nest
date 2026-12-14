import { describe, it, expect } from 'vitest';
import type { NestResult } from '@rapidtool/nest-core';
import { estimateRequiredSheets, recommendSheetSize, type SheetSizeOption } from '../../src/utils/sheetCalculation';
import type { PartMeta } from '../../src/stores/nestStore';
import type { SheetState } from '../../src/stores/sheetStore';

describe('estimateRequiredSheets', () => {
  const dummySheet: SheetState = {
    stockMode: 'sheet',
    stripWidth: 1250,
    stripLength: null,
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

describe('recommendSheetSize', () => {
  const presets: SheetSizeOption[] = [
    { id: '600x1200', name: '600 × 1200 mm', width: 600, height: 1200 },
    { id: '1000x2000', name: '1000 × 2000 mm', width: 1000, height: 2000 },
    { id: '1250x2500', name: '1250 × 2500 mm', width: 1250, height: 2500 },
  ];

  // Regression: an earlier version only checked the largest-by-max-dimension
  // part against the area budget, so this exact pair (small sliver + a
  // square too wide for the smallest preset) was wrongly approved for
  // 600x1200 even though the 650x650 part can't fit a 600mm-usable-width
  // sheet in ANY rotation.
  it('rejects a preset that fits the total area and the largest part but not every part', () => {
    const parts: PartMeta[] = [
      { id: 'sliver', sourceFileName: 'sliver.dxf', quantity: 1, bbox: { width: 1150, height: 20 }, rotationAllowed: [0, 90, 180, 270] },
      { id: 'square', sourceFileName: 'square.dxf', quantity: 1, bbox: { width: 650, height: 650 }, rotationAllowed: [0, 90, 180, 270] },
    ];
    const rec = recommendSheetSize(parts, 0, 0, presets);
    expect(rec?.presetId).not.toBe('600x1200');
    expect(rec?.presetId).toBe('1000x2000');
  });

  // Regression: an earlier version used a generic "fits in some rotation"
  // bbox check regardless of the part's own `rotationAllowed`, so a part
  // locked to 0 degrees that only fits when rotated 90 was wrongly approved.
  it('respects a part locked to a single rotation angle', () => {
    const lockedAt0: PartMeta = { id: 'locked', sourceFileName: 'locked.dxf', quantity: 1, bbox: { width: 500, height: 100 }, rotationAllowed: [0] };
    // 600x1200's usable area (no border gap) is 600x1200 — 500x100 fits at 0
    // degrees directly, so this one should still be approved.
    const recFits = recommendSheetSize([lockedAt0], 0, 0, [{ id: 'tall', name: 'tall', width: 600, height: 1200 }]);
    expect(recFits?.presetId).toBe('tall');

    // A preset only wide enough if the part were rotated 90 — but rotation
    // is locked to 0, so it must be rejected even though the bbox-swapped
    // orientation (100x500) would fit.
    const lockedWide: PartMeta = { id: 'locked-wide', sourceFileName: 'locked-wide.dxf', quantity: 1, bbox: { width: 500, height: 100 }, rotationAllowed: [0] };
    const recRejects = recommendSheetSize([lockedWide], 0, 0, [{ id: 'narrow', name: 'narrow', width: 200, height: 600 }]);
    expect(recRejects).toBeNull();
  });

  it('returns null when there is nothing to size for (empty list, or every quantity is 0)', () => {
    expect(recommendSheetSize([], 3, 5, presets)).toBeNull();
    const zeroQty: PartMeta[] = [
      { id: 'p1', sourceFileName: 'p1.dxf', quantity: 0, bbox: { width: 100, height: 100 }, rotationAllowed: [0, 90, 180, 270] },
    ];
    expect(recommendSheetSize(zeroQty, 3, 5, presets)).toBeNull();
  });

  it('returns null when given no presets to choose from', () => {
    const parts: PartMeta[] = [
      { id: 'p1', sourceFileName: 'p1.dxf', quantity: 1, bbox: { width: 100, height: 100 }, rotationAllowed: [0, 90, 180, 270] },
    ];
    expect(recommendSheetSize(parts, 3, 5, [])).toBeNull();
  });

  it('returns null (not a false positive) when no preset is big enough for the job', () => {
    // A part bigger than every available preset's usable area in any rotation.
    const hugePart: PartMeta[] = [
      { id: 'huge', sourceFileName: 'huge.dxf', quantity: 1, bbox: { width: 2000, height: 2000 }, rotationAllowed: [0, 90, 180, 270] },
    ];
    expect(recommendSheetSize(hugePart, 0, 0, presets)).toBeNull();
  });

  it('accepts a preset whose usable area exactly equals the required (post-efficiency) area (boundary, not off-by-one)', () => {
    // 130x100 footprint area (spacing=0) = 13,000mm²; required usable area is
    // that divided by PACKING_EFFICIENCY (0.65) = 20,000mm² exactly. A preset
    // with usable area of EXACTLY 20,000mm² (200x100, borderGap=0) must still
    // be accepted — the area check is `usableArea < required` (strict), so a
    // zero-deficit exact match is a pass, not a rejection.
    const exact: PartMeta[] = [
      { id: 'exact', sourceFileName: 'exact.dxf', quantity: 1, bbox: { width: 130, height: 100 }, rotationAllowed: [0, 90, 180, 270] },
    ];
    const rec = recommendSheetSize(exact, 0, 0, [{ id: 'snug', name: 'snug', width: 200, height: 100 }]);
    expect(rec?.presetId).toBe('snug');
  });

  it('picks the smallest-area preset when multiple presets all fit', () => {
    const small: PartMeta[] = [
      { id: 'small', sourceFileName: 'small.dxf', quantity: 1, bbox: { width: 50, height: 50 }, rotationAllowed: [0, 90, 180, 270] },
    ];
    // All three default `presets` fit a 50x50 part comfortably — must pick
    // the smallest by area (600x1200), not the first or last in the list.
    const rec = recommendSheetSize(small, 3, 5, presets);
    expect(rec?.presetId).toBe('600x1200');
  });
});
