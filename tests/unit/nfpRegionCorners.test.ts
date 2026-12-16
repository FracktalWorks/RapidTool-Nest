import { beforeAll, describe, expect, it } from 'vitest';
import type { Part, Polygon, SheetConfig } from '../../packages/nest-core/src/types';
import { expandInstancesRaw, usableSheetConfig } from '../../packages/nest-core/src/algorithms/placementUtils';
import { ensureClipper2ModuleLoaded } from '../../packages/nest-core/src/nfp/clipper2Interop';
import { NfpCache } from '../../packages/nest-core/src/nfp/nfpConstruct';
import { commitPlacement, getBaseSimplifiedOutline, type NfpSheetState } from '../../packages/nest-core/src/nfp/nfpCommon';
import { findBestFit } from '../../packages/nest-core/src/nfp/placement';
import { nfpEpsilonForSpacing } from '../../packages/nest-core/src/nfp/safeSimplify';

function part(id: string, outline: Polygon, rotationAllowed: number[]): Part {
  const xs = outline.map((p) => p.x);
  const ys = outline.map((p) => p.y);
  return { id, sourceFileName: id, outline, bbox: { width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) }, quantity: 1, rotationAllowed };
}

// A plate whose top edge rises a hundredth of a millimetre leaves a clean,
// convex gap above it with a slanted bottom edge. A ray-cast inside test calls
// every corner of that gap outside, so the gap must still offer its corners.
describe('findBestFit region corners (#1508)', () => {
  beforeAll(async () => {
    await ensureClipper2ModuleLoaded();
  });

  // A 100 mm square sheet holding a 100 mm wide plate whose top edge runs from
  // y = 60 on the left to 60 + rise on the right; returns where a 40 x 30 block goes.
  function placeBlockAbovePlate(rise: number, spacing: number) {
    const sheet: SheetConfig = usableSheetConfig({ width: 100, height: 100, spacing, borderGap: 0, sheetCount: 1, bendClearance: 0 });
    const epsilon = nfpEpsilonForSpacing(spacing);
    const cache = new Map<string, Polygon>();
    const nfpCache = new NfpCache();
    const plate = part('plate', [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 60 + rise }, { x: 0, y: 60 }], [0]);
    const state: NfpSheetState = { placed: [], placements: [] };
    const [plateInstance] = expandInstancesRaw([plate]);
    const plateFit = findBestFit(state, plateInstance, plate, sheet, epsilon, cache, nfpCache, false, false);
    expect(plateFit).not.toBeNull();
    expect(Math.abs(plateFit!.x) + Math.abs(plateFit!.y)).toBe(0);
    commitPlacement(state, plateInstance, plateFit!, getBaseSimplifiedOutline(plate, epsilon, cache));
    const block = part('block', [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 30 }, { x: 0, y: 30 }], [0]);
    const fit = findBestFit(state, expandInstancesRaw([block])[0], block, sheet, epsilon, cache, nfpCache, false, false);
    return fit && block.outline.map((p) => ({ x: p.x + fit.x, y: p.y + fit.y }));
  }

  function expectAbovePlate(placed: { x: number; y: number }[] | null, rise: number, spacing: number) {
    expect(placed).not.toBeNull();
    for (const p of placed!) {
      expect(p.y).toBeGreaterThanOrEqual(60 + (rise * p.x) / 100 + spacing - 1e-3);
      expect(p.x).toBeGreaterThanOrEqual(-1e-6);
      expect(p.x).toBeLessThanOrEqual(100 + 1e-6);
      expect(p.y).toBeLessThanOrEqual(100 + 1e-6);
    }
  }

  it('places a part in a gap whose bottom edge is slightly slanted', () => {
    expectAbovePlate(placeBlockAbovePlate(0.01, 0), 0.01, 0);
  });

  it('keeps the spacing from the slanted edge', () => {
    expectAbovePlate(placeBlockAbovePlate(0.01, 3), 0.01, 3);
  });

  it('leaves the position the search finds on a level edge unchanged', () => {
    const placed = placeBlockAbovePlate(0, 0);
    expect(placed).not.toBeNull();
    expect(placed![0].x).toBeCloseTo(0, 6);
    expect(placed![0].y).toBeCloseTo(60, 6);
  });
});
