import { describe, it, expect, beforeAll } from 'vitest';
import { ensureClipper2ModuleLoaded, unionPolygons2, differencePolygons2 } from '../../packages/nest-core/src/nfp/clipper2Interop';
import { area } from '../../packages/nest-core/src/geometry/polygon';

// Mirrors tests/unit/clipperInterop.test.ts's unionPolygons/differencePolygons cases
// exactly, against the clipper2-wasm replacements that migrated
// `findBestFit`'s (`nfp/placement.ts`) hot path — same inputs, same expected areas, confirming fill-rule
// and empty-clip parity between the two engines.
beforeAll(async () => {
  await ensureClipper2ModuleLoaded();
});

describe('clipper2Interop', () => {
  it('unionPolygons2 combines two overlapping squares into one region with the expected total area', () => {
    const a = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]; // area 100
    const b = [{ x: 5, y: 5 }, { x: 15, y: 5 }, { x: 15, y: 15 }, { x: 5, y: 15 }]; // area 100, overlapping a by a 5x5=25 square
    const result = unionPolygons2([a, b]);
    const totalArea = result.reduce((sum, p) => sum + Math.abs(area(p)), 0);
    expect(totalArea).toBeCloseTo(100 + 100 - 25, 2);
  });

  it('differencePolygons2 carves a clip region out of a subject, leaving the correct remaining area', () => {
    const subject = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]; // area 100
    const clip = [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }, { x: 0, y: 4 }]; // area 16, fully inside subject's corner
    const result = differencePolygons2([subject], [clip]);
    const totalArea = result.reduce((sum, p) => sum + Math.abs(area(p)), 0);
    expect(totalArea).toBeCloseTo(100 - 16, 2);
  });

  it('differencePolygons2 with an empty clip returns the subject unchanged', () => {
    const subject = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
    const result = differencePolygons2([subject], []);
    expect(result.length).toBe(1);
    const totalArea = result.reduce((sum, p) => sum + Math.abs(area(p)), 0);
    expect(totalArea).toBeCloseTo(100, 2);
    const xs = result[0].map((p) => p.x);
    const ys = result[0].map((p) => p.y);
    expect(Math.min(...xs)).toBeCloseTo(0, 6);
    expect(Math.max(...xs)).toBeCloseTo(10, 6);
    expect(Math.min(...ys)).toBeCloseTo(0, 6);
    expect(Math.max(...ys)).toBeCloseTo(10, 6);
  });

  // Documents this module's deliberate departure from `clipperInterop.ts`'s
  // trust-the-caller winding convention (see `toPaths64`'s own comment in
  // clipper2Interop.ts): every input path is re-wound positive before use,
  // so a negative-wound inner ring fills instead of subtracting as a hole.
  it('unionPolygons2 normalizes winding — a CW-wound inner ring fills rather than cancels like a trusted hole would', () => {
    const outerCCW = [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 }]; // area +400
    const innerCW = [{ x: 5, y: 5 }, { x: 5, y: 15 }, { x: 15, y: 15 }, { x: 15, y: 5 }]; // area -100 (CW)
    expect(area(outerCCW)).toBeGreaterThan(0);
    expect(area(innerCW)).toBeLessThan(0);
    const result = unionPolygons2([outerCCW, innerCW]);
    const totalArea = result.reduce((sum, p) => sum + Math.abs(area(p)), 0);
    // If winding were trusted (clipperInterop.ts's own unionPolygons), the
    // negative-wound inner ring would carve out a 100-area hole, leaving 300.
    // This module re-winds both paths positive first, so the inner ring
    // fills instead — the full 400.
    expect(totalArea).toBeCloseTo(400, 2);
  });

  it('differencePolygons2 with an empty subject returns empty', () => {
    expect(differencePolygons2([], [])).toEqual([]);
  });

  it('unionPolygons2 of zero paths returns empty', () => {
    expect(unionPolygons2([])).toEqual([]);
  });

  // Regression for the "capped U-frame" bug: a U-shaped NFP path plus a
  // neighbor's lid-bar NFP path that together close into a ring must leave
  // their enclosed pocket feasible — `differencePolygons2` must be called
  // directly on the RAW (never pre-unioned) forbidden paths. Pre-unioning
  // first silently seals the pocket shut, because `unionPolygons2`'s own
  // (legitimately negative-wound) hole path gets re-wound positive the
  // moment it's fed back into `differencePolygons2`'s `clip` argument,
  // turning the hole into a second solid forbidden shape.
  it('differencePolygons2 preserves an enclosed pocket formed by a U-shape + a capping lid bar, single-pass', () => {
    const U = [
      { x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 40 }, { x: 30, y: 40 },
      { x: 30, y: 10 }, { x: 10, y: 10 }, { x: 10, y: 40 }, { x: 0, y: 40 },
    ];
    const lid = [
      { x: 5, y: 38 }, { x: 35, y: 38 }, { x: 35, y: 45 }, { x: 5, y: 45 },
    ];
    const sheetRect = [
      { x: -20, y: -20 }, { x: 60, y: -20 }, { x: 60, y: 60 }, { x: -20, y: 60 },
    ];
    const pocketAreaExpected = 20 * 28; // enclosed region: x in [10,30], y in [10,38]

    const feasibleSinglePass = differencePolygons2([sheetRect], [U, lid]);
    const hasPocketSinglePass = feasibleSinglePass.some((p) => Math.abs(Math.abs(area(p)) - pocketAreaExpected) < 5);
    expect(hasPocketSinglePass).toBe(true); // the actual call shape findBestFit must use
  });
});
