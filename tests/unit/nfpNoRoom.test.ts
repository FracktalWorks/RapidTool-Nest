import { beforeAll, describe, expect, it } from 'vitest';
import type { Part, Polygon, SheetConfig } from '../../packages/nest-core/src/types';
import { expandInstancesRaw, usableSheetConfig } from '../../packages/nest-core/src/algorithms/placementUtils';
import { ensureClipper2ModuleLoaded } from '../../packages/nest-core/src/nfp/clipper2Interop';
import { NfpCache } from '../../packages/nest-core/src/nfp/nfpConstruct';
import { commitPlacement, getBaseSimplifiedOutline, type NfpSheetState } from '../../packages/nest-core/src/nfp/nfpCommon';
import { findBestFit } from '../../packages/nest-core/src/nfp/placement';
import { nfpEpsilonForSpacing } from '../../packages/nest-core/src/nfp/safeSimplify';

function rect(id: string, w: number, h: number): Part {
  const outline: Polygon = [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];
  return { id, sourceFileName: id, outline, bbox: { width: w, height: h }, quantity: 1, rotationAllowed: [0, 90] };
}

// `nfpPass` skips a sheet for every later copy of a part once `onNoRoom` fires there, so it must fire only when no rotation has any room at all.
describe('findBestFit onNoRoom', () => {
  beforeAll(async () => {
    await ensureClipper2ModuleLoaded();
  });

  const sheet: SheetConfig = usableSheetConfig({ width: 100, height: 100, spacing: 0, borderGap: 0, sheetCount: 1, bendClearance: 0 });
  const epsilon = nfpEpsilonForSpacing(0);

  function sheetWithPlate() {
    const cache = new Map<string, Polygon>();
    const nfpCache = new NfpCache();
    const plate = rect('plate', 100, 60);
    const state: NfpSheetState = { placed: [], placements: [] };
    const [plateInstance] = expandInstancesRaw([plate]);
    const fit = findBestFit(state, plateInstance, plate, sheet, epsilon, cache, nfpCache, false, false);
    expect(fit).not.toBeNull();
    commitPlacement(state, plateInstance, fit!, getBaseSimplifiedOutline(plate, epsilon, cache));
    return { state, cache, nfpCache };
  }

  it('fires when the part fits nowhere on the sheet in any rotation', () => {
    const { state, cache, nfpCache } = sheetWithPlate();
    const block = rect('block', 50, 50);
    let calls = 0;
    const fit = findBestFit(state, expandInstancesRaw([block])[0], block, sheet, epsilon, cache, nfpCache, false, false, undefined, () => calls++);
    expect(fit).toBeNull();
    expect(calls).toBe(1);
  });

  it('does not fire when the part fits', () => {
    const { state, cache, nfpCache } = sheetWithPlate();
    const tab = rect('tab', 30, 30);
    let calls = 0;
    const fit = findBestFit(state, expandInstancesRaw([tab])[0], tab, sheet, epsilon, cache, nfpCache, false, false, undefined, () => calls++);
    expect(fit).not.toBeNull();
    expect(calls).toBe(0);
  });
});
