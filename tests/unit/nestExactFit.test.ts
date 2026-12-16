// A part exactly as tall (or wide) as the usable sheet: its feasible range is
// a line, which the precise engine's no-fit difference used to drop, so only
// the first copy — placed on the empty sheet — ever fit (#1507). A strip cut
// to the part height, or a coil as wide as a part is long, is a common shop
// setup. Both engines, both axes, checked on true outlines.
import { describe, it, expect } from 'vitest';
import { nestNFP } from '../../packages/nest-core/src/nfp/nestNFP';
import { nestBLF } from '../../packages/nest-core/src/algorithms/nestBLF';
import { CONTACT_TOLERANCE_MM, centroid, polygonsCollide, rotateAbout, translate } from '../../packages/nest-core/src/geometry/polygon';
import type { NestResult, Part, Polygon, SheetConfig } from '../../packages/nest-core/src/types';

function part(id: string, outline: Polygon, quantity: number, rotationAllowed: Part['rotationAllowed'] = [0]): Part {
  const xs = outline.map((p) => p.x);
  const ys = outline.map((p) => p.y);
  return { id, sourceFileName: id, outline, bbox: { width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) }, quantity, rotationAllowed };
}

const rect = (id: string, w: number, h: number, quantity: number, rotationAllowed?: Part['rotationAllowed']) =>
  part(id, [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }], quantity, rotationAllowed);

/** Placed true outlines, rotated about their centroid before translating — the convention every consumer uses. */
function placed(result: NestResult, parts: Part[]): Polygon[][] {
  const byId = new Map(parts.map((p) => [p.id, p]));
  return result.sheets.map((s) =>
    s.placements.map((pl) => {
      const p = byId.get(pl.partId)!;
      return translate(rotateAbout(p.outline, pl.rotationDeg, centroid(p.outline)), pl.x, pl.y);
    }),
  );
}

function expectSound(result: NestResult, parts: Part[], sheet: SheetConfig) {
  const tol = CONTACT_TOLERANCE_MM;
  for (const outlines of placed(result, parts)) {
    for (const o of outlines) {
      for (const p of o) {
        expect(p.x).toBeGreaterThanOrEqual(sheet.borderGap - tol);
        expect(p.y).toBeGreaterThanOrEqual(sheet.borderGap - tol);
        expect(p.x).toBeLessThanOrEqual(sheet.width - sheet.borderGap + tol);
        expect(p.y).toBeLessThanOrEqual(sheet.height - sheet.borderGap + tol);
      }
    }
    for (let i = 0; i < outlines.length; i++) {
      for (let j = i + 1; j < outlines.length; j++) expect(polygonsCollide(outlines[i], outlines[j], sheet.spacing - tol)).toBe(false);
    }
  }
}

const ENGINES = {
  nestNFP: (parts: Part[], sheet: SheetConfig) => nestNFP(parts, sheet, { seed: 1, clock: () => 0, workLimits: { layouts: 2, compactionAttempts: 5 } }),
  nestBLF: async (parts: Part[], sheet: SheetConfig) => nestBLF(parts, sheet),
};

describe.each(Object.entries(ENGINES))('%s: parts exactly as tall or wide as the usable sheet', (_name, nest) => {
  it('nests every copy side by side when the part fills the usable height', async () => {
    // Usable height: 210 − 2 × 5 = 200, the part's own height.
    const parts = [rect('plate', 300, 200, 3)];
    const sheet: SheetConfig = { width: 1000, height: 210, spacing: 3, borderGap: 5, sheetCount: 1 };
    const result = await nest(parts, sheet);
    expect(result.placed).toBe(3);
    expect(result.sheets).toHaveLength(1);
    expectSound(result, parts, sheet);
  });

  it('nests every copy one above another when the part fills the usable width', async () => {
    const parts = [rect('plate', 200, 300, 3)];
    const sheet: SheetConfig = { width: 210, height: 1000, spacing: 3, borderGap: 5, sheetCount: 1 };
    const result = await nest(parts, sheet);
    expect(result.placed).toBe(3);
    expect(result.sheets).toHaveLength(1);
    expectSound(result, parts, sheet);
  });

  it('turns a part to fill the usable height when its length matches it', async () => {
    // Only the 90° turn fits: 200 long, so it spans the 200 mm usable height standing up.
    const parts = [rect('bar', 200, 60, 4, [0, 90])];
    const sheet: SheetConfig = { width: 400, height: 210, spacing: 3, borderGap: 5, sheetCount: 1 };
    const result = await nest(parts, sheet);
    expect(result.placed).toBe(4);
    expectSound(result, parts, sheet);
  });

  it('nests a full-height part with slanted sides', async () => {
    // A trapezoid spanning the usable height: its no-fit edges are slanted, not axis-aligned.
    const parts = [part('trapezoid', [{ x: 0, y: 0 }, { x: 300, y: 0 }, { x: 250, y: 200 }, { x: 50, y: 200 }], 3)];
    const sheet: SheetConfig = { width: 1000, height: 210, spacing: 3, borderGap: 5, sheetCount: 1 };
    const result = await nest(parts, sheet);
    expect(result.placed).toBe(3);
    expectSound(result, parts, sheet);
  });

  it('nests an irregular full-height part beside smaller parts', async () => {
    // An L spanning the usable height, and small squares that fit around it.
    const l = part('L', [{ x: 0, y: 0 }, { x: 120, y: 0 }, { x: 120, y: 40 }, { x: 40, y: 40 }, { x: 40, y: 200 }, { x: 0, y: 200 }], 2);
    const parts = [l, rect('tab', 30, 30, 6)];
    const sheet: SheetConfig = { width: 400, height: 210, spacing: 3, borderGap: 5, sheetCount: 1 };
    const result = await nest(parts, sheet);
    expect(result.placed).toBe(8);
    expectSound(result, parts, sheet);
  });
});
