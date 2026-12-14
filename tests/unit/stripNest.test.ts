import { describe, it, expect } from 'vitest';
import { stripCutLength, stripLengthBound } from '../../packages/nest-core/src/algorithms/strip';
import { nestBLFAlong } from '../../packages/nest-core/src/algorithms/nestBLF';
import { nestNFP } from '../../packages/nest-core/src/nfp/nestNFP';
import { boundingBox, polygonsCollide, rotateAbout, centroid, CONTACT_TOLERANCE_MM } from '../../packages/nest-core/src/geometry/polygon';
import type { NestResult, Part, Polygon, SheetConfig } from '../../packages/nest-core/src/types';
import { rectOutline, testPart } from './testParts';

const strip = { height: 400, spacing: 3, borderGap: 5, bendClearance: 0 };

function placedOutlines(result: NestResult, parts: Part[]): Polygon[] {
  const byId = new Map(parts.map((p) => [p.id, p]));
  return result.sheets.flatMap((s) =>
    s.placements.map((pl) => {
      const part = byId.get(pl.partId)!;
      return rotateAbout(part.outline, pl.rotationDeg, centroid(part.outline)).map((q) => ({ x: q.x + pl.x, y: q.y + pl.y }));
    }),
  );
}

describe('stripLengthBound', () => {
  it('lays every instance end to end at its shortest extent along the strip that still fits across', () => {
    // 300×100 fits across 390 mm both ways: 100 mm along. 500×120 fits only lying down: 500 mm along.
    const parts = [testPart('a', rectOutline(300, 100), 3), testPart('b', rectOutline(500, 120), 2)];
    expect(stripLengthBound(parts, strip)).toBe(2 * 5 + 3 * (100 + 3) + 2 * (500 + 3));
  });

  it('uses only the rotations the part allows', () => {
    const fixed = [testPart('a', rectOutline(300, 100), 2, [0])];
    expect(stripLengthBound(fixed, strip)).toBe(2 * 5 + 2 * (300 + 3));
  });

  it('spaces parts by the bend clearance when it is the larger gap', () => {
    const parts = [testPart('a', rectOutline(300, 100), 2)];
    expect(stripLengthBound(parts, { ...strip, bendClearance: 20 })).toBe(2 * 5 + 2 * (100 + 20));
  });

  it('adds nothing for a part too wide for the strip in every rotation — the sheet-fit gate refuses it', () => {
    const parts = [testPart('a', rectOutline(300, 100), 1), testPart('wide', rectOutline(450, 450), 4)];
    expect(stripLengthBound(parts, strip)).toBe(2 * 5 + 100 + 3);
  });
});

describe('nesting a strip along its length', () => {
  const parts = [
    testPart('bar', rectOutline(220, 60), 8),
    testPart('plate', rectOutline(150, 150), 4),
    testPart('ell', [{ x: 0, y: 0 }, { x: 180, y: 0 }, { x: 180, y: 40 }, { x: 40, y: 40 }, { x: 40, y: 140 }, { x: 0, y: 140 }], 5),
  ];
  const sheet: SheetConfig = { ...strip, width: stripLengthBound(parts, strip), sheetCount: 1 };

  function expectOnStrip(result: NestResult) {
    expect(result.placed).toBe(result.requested);
    expect(result.sheets).toHaveLength(1);
    expect(result.squeezeAxis).toBe('width');
    const outlines = placedOutlines(result, parts);
    let maxX = 0;
    for (const o of outlines) {
      const bb = boundingBox(o);
      const minX = Math.min(...o.map((q) => q.x));
      const minY = Math.min(...o.map((q) => q.y));
      expect(minX).toBeGreaterThanOrEqual(sheet.borderGap - 1e-6);
      expect(minY).toBeGreaterThanOrEqual(sheet.borderGap - 1e-6);
      expect(minY + bb.height).toBeLessThanOrEqual(sheet.height - sheet.borderGap + 1e-6);
      maxX = Math.max(maxX, minX + bb.width);
    }
    for (let i = 0; i < outlines.length; i++) {
      // Flush contacts come off a 1 µm NFP grid and may fall short of the gap by the engine's own contact tolerance.
      for (let j = i + 1; j < outlines.length; j++) expect(polygonsCollide(outlines[i], outlines[j], sheet.spacing - CONTACT_TOLERANCE_MM)).toBe(false);
    }
    const cut = stripCutLength(result, parts, sheet);
    expect(cut).toBe(Math.ceil(maxX + Math.max(sheet.borderGap, sheet.spacing)));
    // The open length is only a cap: the layout packs inside it.
    expect(cut).toBeLessThan(sheet.width);
    return cut;
  }

  it('nestBLF packs the whole job onto one strip and the cut falls just past the layout', () => {
    expectOnStrip(nestBLFAlong('width', parts, sheet));
  });

  it('nestNFP packs the whole job onto one strip, no longer than BLF', async () => {
    const blfCut = stripCutLength(nestBLFAlong('width', parts, sheet), parts, sheet);
    const nfpCut = expectOnStrip(await nestNFP(parts, sheet, { squeezeAxis: 'width', timeBudgetMs: 3000 }));
    expect(nfpCut).toBeLessThanOrEqual(blfCut);
  });
});

describe('stripCutLength', () => {
  it('never runs past the strip and cuts a part gap past the layout when the margin is smaller', () => {
    const parts = [testPart('a', rectOutline(100, 50), 1)];
    const placed: NestResult = { sheets: [{ placements: [{ partId: 'a', x: 0, y: 0, rotationDeg: 0 }] }], requested: 1, placed: 1, squeezeAxis: 'width' };
    expect(stripCutLength(placed, parts, { width: 1000, height: 200, spacing: 4, borderGap: 0, sheetCount: 1 })).toBe(104);
    expect(stripCutLength(placed, parts, { width: 102, height: 200, spacing: 4, borderGap: 0, sheetCount: 1 })).toBe(102);
  });
});
