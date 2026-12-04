import { describe, it, expect, beforeAll } from 'vitest';
import { nestNFP } from '../../packages/nest-core/src/nfp/nestNFP';
import { ensureClipper2ModuleLoaded, overlapWiderThan2 } from '../../packages/nest-core/src/nfp/clipper2Interop';
import { CONTACT_TOLERANCE_MM, polygonMinDistance, polygonsCollide, rotateAbout, centroid, translate } from '../../packages/nest-core/src/geometry/polygon';
import type { NestResult, Part, Polygon, SheetConfig } from '../../packages/nest-core/src/types';

beforeAll(async () => {
  await ensureClipper2ModuleLoaded();
});

function rect(x: number, y: number, w: number, h: number): Polygon {
  return [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
}

function part(id: string, outline: Polygon, quantity = 1): Part {
  return { id, sourceFileName: `${id}.dxf`, outline, quantity, rotationAllowed: [0] } as Part;
}

function sheet(width: number, height: number, spacing: number): SheetConfig {
  return { width, height, spacing, borderGap: 0, sheetCount: 1, bendClearance: 0 } as SheetConfig;
}

function placedOutlines(result: NestResult, parts: Part[]): Polygon[] {
  const byId = new Map(parts.map((p) => [p.id, p]));
  return result.sheets.flatMap((s) => s.placements.map((pl) => {
    const outline = byId.get(pl.partId)!.outline;
    return translate(rotateAbout(outline, pl.rotationDeg, centroid(outline)), pl.x, pl.y);
  }));
}

describe('overlapWiderThan2', () => {
  const tol = CONTACT_TOLERANCE_MM;
  const a = rect(0, 0, 10, 10);

  it('is false for outlines that only touch or are apart, and for a micron-thin sliver', () => {
    expect(overlapWiderThan2(a, rect(10, 0, 10, 10), tol)).toBe(false);
    expect(overlapWiderThan2(a, rect(30, 0, 10, 10), tol)).toBe(false);
    expect(overlapWiderThan2(a, rect(10 - 0.001, 0, 10, 10), tol)).toBe(false);
  });

  it('is true for a real overlap, including a shallow corner and a thin deep needle', () => {
    expect(overlapWiderThan2(a, rect(9, 0, 10, 10), tol)).toBe(true);
    // A diamond's 90° corner poking 4 µm into the square: averaging area over
    // perimeter reads this triangle as ~1.7 µm wide, but a 3.3 µm disc fits in it.
    const diamond: Polygon = [{ x: 9.996, y: 5 }, { x: 14.996, y: 0 }, { x: 19.996, y: 5 }, { x: 14.996, y: 10 }];
    expect(overlapWiderThan2(a, diamond, tol)).toBe(true);
    // A spike 5 µm wide where it enters the square, tapering to a point 5 mm inside.
    const needle: Polygon = [{ x: 15, y: 4.995 }, { x: 5, y: 5 }, { x: 15, y: 5.005 }];
    expect(overlapWiderThan2(a, needle, tol)).toBe(true);
  });
});

describe('nestNFP contact tolerance', () => {
  const options = { clock: () => 0, workLimits: { layouts: 2, compactionAttempts: 0 } };

  // Slanted sides: neighbours touch along a slanted edge, so their bounding
  // boxes overlap and only the exact outline check can tell touching from
  // overlapping. A row of n is 10n + 5 long when every pair touches.
  const slant: Polygon = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 15, y: 10 }, { x: 5, y: 10 }];

  it('at zero spacing places parts edge to edge (touching is a shared cut, not an overlap)', async () => {
    // 45 mm for four only if they touch (0.5 mm to spare in all).
    const parts = [part('slant', slant, 4)];
    const result = await nestNFP(parts, sheet(45.5, 15, 0), options);
    expect(result.placed).toBe(4);
    const outlines = placedOutlines(result, parts);
    for (let i = 0; i < outlines.length; i++) {
      for (let j = i + 1; j < outlines.length; j++) expect(overlapWiderThan2(outlines[i], outlines[j], CONTACT_TOLERANCE_MM)).toBe(false);
    }
  });

  it('at zero spacing still refuses a real overlap', async () => {
    // Room for three touching (35 mm), not four (45 mm): the fourth must stay unplaced rather than overlap.
    const parts = [part('slant', slant, 4)];
    const result = await nestNFP(parts, sheet(40, 15, 0), options);
    expect(result.placed).toBe(3);
  });

  it('with spacing packs slanted parts at the clearance, within CONTACT_TOLERANCE_MM of it', async () => {
    // Neighbours face each other across slanted edges, so the NFP vertex that
    // puts them exactly 3 mm apart is off the 1 µm grid; the row only fits at
    // (about) that clearance: 3 × 10 + 5 + 2 × 3·√125/10 ≈ 41.708 mm.
    const parts = [part('slant', slant, 3)];
    const result = await nestNFP(parts, sheet(41.71, 15, 3), options);
    expect(result.placed).toBe(3);
    const outlines = placedOutlines(result, parts);
    for (let i = 0; i < outlines.length; i++) {
      for (let j = i + 1; j < outlines.length; j++) {
        expect(polygonsCollide(outlines[i], outlines[j], 3 - CONTACT_TOLERANCE_MM)).toBe(false);
        expect(polygonMinDistance(outlines[i], outlines[j])).toBeGreaterThan(3 - CONTACT_TOLERANCE_MM);
      }
    }
  });
});
