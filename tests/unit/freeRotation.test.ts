import { describe, it, expect } from 'vitest';
import { candidateRotations, tightestFitAngle } from '../../packages/nest-core/src/algorithms/placementUtils';
import { nestBLF } from '../../packages/nest-core/src/algorithms/nestBLF';
import { nestNFP } from '../../packages/nest-core/src/nfp/nestNFP';
import { boundingBox, centroid, polygonsCollide, rotateAbout } from '../../packages/nest-core/src/geometry/polygon';
import type { NestResult, Part, Polygon, SheetConfig } from '../../packages/nest-core/src/types';
import { rectOutline, testPart } from './testParts';

function tilted(outline: Polygon, deg: number): Polygon {
  return rotateAbout(outline, deg, centroid(outline));
}

function placedOutlines(result: NestResult, parts: Part[]): Polygon[] {
  const byId = new Map(parts.map((p) => [p.id, p]));
  return result.sheets.flatMap((s) =>
    s.placements.map((pl) => {
      const part = byId.get(pl.partId)!;
      return tilted(part.outline, pl.rotationDeg).map((q) => ({ x: q.x + pl.x, y: q.y + pl.y }));
    }),
  );
}

/** Inside the sheet, clear of each other, and at an angle the part's own candidate set holds — including after `nestBLF` maps a turned-sheet layout back. */
function expectValid(result: NestResult, parts: Part[], sheet: SheetConfig) {
  const byId = new Map(parts.map((p) => [p.id, p]));
  for (const pl of result.sheets.flatMap((s) => s.placements)) {
    const allowed = candidateRotations(byId.get(pl.partId)!);
    const offBy = (deg: number) => Math.abs((((pl.rotationDeg - deg) % 360) + 540) % 360 - 180);
    expect(Math.min(...allowed.map(offBy))).toBeLessThan(1e-9);
  }
  const outlines = placedOutlines(result, parts);
  for (const o of outlines) {
    const bb = boundingBox(o);
    const min = o.reduce((m, q) => ({ x: Math.min(m.x, q.x), y: Math.min(m.y, q.y) }), { x: Infinity, y: Infinity });
    expect(min.x).toBeGreaterThanOrEqual(-1e-6);
    expect(min.y).toBeGreaterThanOrEqual(-1e-6);
    expect(min.x + bb.width).toBeLessThanOrEqual(sheet.width + 1e-6);
    expect(min.y + bb.height).toBeLessThanOrEqual(sheet.height + 1e-6);
  }
  for (let i = 0; i < outlines.length; i++) {
    for (let j = i + 1; j < outlines.length; j++) expect(polygonsCollide(outlines[i], outlines[j], sheet.spacing)).toBe(false);
  }
}

describe('tightestFitAngle', () => {
  it('finds the turn that squares up a rectangle drawn at a tilt', () => {
    const drawn = tilted(rectOutline(200, 40), 30);
    const fit = tightestFitAngle(drawn);
    expect(fit.area).toBeCloseTo(200 * 40, 6);
    const squared = boundingBox(tilted(drawn, fit.angleDeg));
    expect(squared.width * squared.height).toBeCloseTo(200 * 40, 6);
  });

  it('reports no turn for a part already square to the axes', () => {
    expect(tightestFitAngle(rectOutline(200, 40)).angleDeg).toBe(0);
  });
});

describe("candidateRotations for rotationAllowed: 'free'", () => {
  it('is the four right angles for a part drawn square — never a grid of steps', () => {
    expect(candidateRotations(testPart('strip', rectOutline(1988, 52), 1, 'free'))).toEqual([0, 90, 180, 270]);
  });

  it('adds the four turns of the square-up angle for a part drawn at a tilt', () => {
    const rotations = candidateRotations(testPart('t', tilted(rectOutline(200, 40), 30), 1, 'free'));
    expect(rotations).toHaveLength(8);
    expect(rotations.slice(0, 4)).toEqual([0, 90, 180, 270]);
    for (const deg of rotations.slice(4)) {
      const bb = boundingBox(tilted(tilted(rectOutline(200, 40), 30), deg));
      expect(bb.width * bb.height).toBeCloseTo(200 * 40, 3);
    }
  });

  it('leaves a fixed rotation set exactly as given', () => {
    expect(candidateRotations(testPart('f', tilted(rectOutline(200, 40), 30), 1, [0, 180]))).toEqual([0, 180]);
  });
});

describe('a part drawn at a tilt', () => {
  // Strips drawn at 45° fit one or two to the sheet; squared up, six fit side by side.
  const sheet: SheetConfig = { width: 300, height: 300, spacing: 3, borderGap: 0, sheetCount: 1, bendClearance: 0 };
  const job = (rotationAllowed: Part['rotationAllowed']) => [testPart('strip', tilted(rectOutline(280, 40), 45), 6, rotationAllowed)];

  it('nestNFP squares it up only when rotation is free', async () => {
    const right = await nestNFP(job([0, 90, 180, 270]), sheet, { timeBudgetMs: 2000 });
    const freeParts = job('free');
    const free = await nestNFP(freeParts, sheet, { timeBudgetMs: 2000 });
    expect(right.placed).toBeLessThan(6);
    expect(free.placed).toBe(6);
    expectValid(free, freeParts, sheet);
  }, 60_000);

  it('nestBLF squares it up only when rotation is free', () => {
    const freeParts = job('free');
    expect(nestBLF(job([0, 90, 180, 270]), sheet).placed).toBe(1);
    const free = nestBLF(freeParts, sheet);
    expect(free.placed).toBe(6);
    expectValid(free, freeParts, sheet);
  });
});
