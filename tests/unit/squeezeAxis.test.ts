import { describe, it, expect } from 'vitest';
import { nestBLF, nestBLFAlong } from '../../packages/nest-core/src/algorithms/nestBLF';
import { nestNFP } from '../../packages/nest-core/src/nfp/nestNFP';
import { compareNestResultCosts, nestResultCost, type NestResultCost } from '../../packages/nest-core/src/algorithms/resultCost';
import { centroid, polygonsCollide, rotateAbout } from '../../packages/nest-core/src/geometry/polygon';
import type { NestResult, Part, Polygon, SheetConfig } from '../../packages/nest-core/src/types';
import { rectOutline, testPart } from './testParts';

const portrait: SheetConfig = { width: 1000, height: 2000, spacing: 3, borderGap: 5, sheetCount: 10, bendClearance: 0 };
const landscape: SheetConfig = { ...portrait, width: 2000, height: 1000 };

function placedOutlines(result: NestResult, parts: Part[], sheetIndex: number): Polygon[] {
  const byId = new Map(parts.map((p) => [p.id, p]));
  return result.sheets[sheetIndex].placements.map((pl) => {
    const part = byId.get(pl.partId)!;
    return rotateAbout(part.outline, pl.rotationDeg, centroid(part.outline)).map((q) => ({ x: q.x + pl.x, y: q.y + pl.y }));
  });
}

/** Every placement inside the sheet, clear of every other, at a rotation its part allows. */
function expectValid(result: NestResult, parts: Part[], sheet: SheetConfig) {
  const byId = new Map(parts.map((p) => [p.id, p]));
  result.sheets.forEach((s, si) => {
    for (const pl of s.placements) {
      const allowed = byId.get(pl.partId)!.rotationAllowed;
      if (allowed !== 'free') expect(allowed).toContain(pl.rotationDeg);
    }
    const outlines = placedOutlines(result, parts, si);
    for (const o of outlines) {
      for (const q of o) {
        expect(q.x).toBeGreaterThanOrEqual(-1e-6);
        expect(q.y).toBeGreaterThanOrEqual(-1e-6);
        expect(q.x).toBeLessThanOrEqual(sheet.width + 1e-6);
        expect(q.y).toBeLessThanOrEqual(sheet.height + 1e-6);
      }
    }
    for (let i = 0; i < outlines.length; i++) {
      for (let j = i + 1; j < outlines.length; j++) expect(polygonsCollide(outlines[i], outlines[j], sheet.spacing)).toBe(false);
    }
  });
}

/** An L with no symmetry, so a wrong rotation or mirror in the quarter-turn mapping shows up as a collision or an out-of-sheet point. */
const lOutline: Polygon = [{ x: 0, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 80 }, { x: 90, y: 80 }, { x: 90, y: 450 }, { x: 0, y: 450 }];

describe('nestBLF squeeze axis', () => {
  it('maps a nest packed along the width back onto the real sheet exactly', () => {
    const sheet = portrait;
    const parts = [testPart('l', lOutline, 9, [0]), testPart('l2', lOutline, 5, [90, 180]), testPart('r', rectOutline(220, 130), 6)];
    for (const s of [sheet, { ...sheet, width: 2000, height: 1000 }]) {
      const result = nestBLFAlong('width', parts, s);
      expect(result.squeezeAxis).toBe('width');
      expect(result.placed).toBe(20);
      expectValid(result, parts, s);
    }
  });

  it('packs along the width when that fits the job on fewer sheets', () => {
    const parts = [testPart('a', rectOutline(250, 900), 4, [0]), testPart('b', rectOutline(400, 300), 4, [0])];
    const alongHeight = nestBLFAlong('height', parts, portrait);
    const alongWidth = nestBLFAlong('width', parts, portrait);
    expect(alongHeight.sheets.length).toBe(2);
    expect(alongWidth.sheets.length).toBe(1);
    const result = nestBLF(parts, portrait);
    expect(result.squeezeAxis).toBe('width');
    expect(result.sheets.length).toBe(1);
    expectValid(result, parts, portrait);
  });

  it('packs along the height when that fits the job on fewer sheets', () => {
    const parts = [testPart('a', rectOutline(400, 600), 4, [0]), testPart('b', rectOutline(600, 100), 4, [0])];
    expect(nestBLFAlong('height', parts, portrait).sheets.length).toBe(1);
    expect(nestBLFAlong('width', parts, portrait).sheets.length).toBe(2);
    const result = nestBLF(parts, portrait);
    expect(result.squeezeAxis).toBe('height');
    expect(result.sheets.length).toBe(1);
    expectValid(result, parts, portrait);
  });

  it('chooses on a landscape sheet the same way', () => {
    // The portrait jobs above turned a quarter turn: each part's allowed rotations turn with the sheet.
    const widthJob = [testPart('a', rectOutline(250, 900), 4, [90]), testPart('b', rectOutline(400, 300), 4, [90])];
    const heightJob = [testPart('a', rectOutline(400, 600), 4, [90]), testPart('b', rectOutline(600, 100), 4, [90])];
    const w = nestBLF(widthJob, landscape);
    const h = nestBLF(heightJob, landscape);
    expect(w.sheets.length).toBe(1);
    expect(h.sheets.length).toBe(1);
    expect(w.squeezeAxis).toBe('height');
    expect(h.squeezeAxis).toBe('width');
    expectValid(w, widthJob, landscape);
    expectValid(h, heightJob, landscape);
  });

  it('packs along the width when both leave the same offcut', () => {
    const parts = [testPart('a', rectOutline(300, 200), 1)];
    const costs = (['height', 'width'] as const).map((axis) => nestResultCost(nestBLFAlong(axis, parts, portrait), parts, portrait));
    expect(costs[0].offcutArea).toBeCloseTo(costs[1].offcutArea, 0);
    expect(nestBLF(parts, portrait).squeezeAxis).toBe('width');
  });
});

describe('compareNestResultCosts across squeeze axes', () => {
  const cost = (over: Partial<NestResultCost>): NestResultCost => ({
    placed: 10, sheets: 1, squeezeAxis: 'height', usedLength: 500, offcutArea: 1e6, stairArea: 0, usedAcross: 900, ...over,
  });

  it('ranks by offcut, not used length, when the axes differ', () => {
    const shortHeight = cost({ squeezeAxis: 'height', usedLength: 400, offcutArea: 1.0e6 });
    const longWidth = cost({ squeezeAxis: 'width', usedLength: 900, offcutArea: 1.2e6 });
    expect(compareNestResultCosts(longWidth, shortHeight)).toBeLessThan(0);
    expect(compareNestResultCosts(shortHeight, longWidth)).toBeGreaterThan(0);
  });

  it('prefers the width on an offcut tie', () => {
    const h = cost({ squeezeAxis: 'height', offcutArea: 1e6 });
    const w = cost({ squeezeAxis: 'width', offcutArea: 1e6 + 50 });
    expect(compareNestResultCosts(w, h)).toBeLessThan(0);
    expect(compareNestResultCosts(h, w)).toBeGreaterThan(0);
  });

  it('still puts fewer sheets first', () => {
    expect(compareNestResultCosts(cost({ squeezeAxis: 'height', sheets: 1, offcutArea: 0 }), cost({ squeezeAxis: 'width', sheets: 2, offcutArea: 2e6 }))).toBeLessThan(0);
  });
});

describe('nestNFP squeeze axis', () => {
  const work = { clock: () => 0, workLimits: { layouts: 5, compactionAttempts: 20 } };
  const narrowParts = [testPart('a', rectOutline(250, 900), 4, [0]), testPart('b', rectOutline(400, 300), 4, [0])];
  const wideParts = [testPart('a', rectOutline(600, 800), 3, [0, 90])];

  /** Nests along both axes and returns them best first, as `runNestInWorker` ranks its searches. */
  async function ranked(parts: Part[], sheet: SheetConfig) {
    const runs = await Promise.all((['height', 'width'] as const).map(async (squeezeAxis) => {
      const result = await nestNFP(parts, sheet, { ...work, squeezeAxis });
      return { result, cost: nestResultCost(result, parts, sheet) };
    }));
    return runs.sort((a, b) => compareNestResultCosts(a.cost, b.cost));
  }

  it('packs along the axis it is given', async () => {
    for (const sheet of [portrait, landscape]) {
      for (const squeezeAxis of ['height', 'width'] as const) {
        const result = await nestNFP(narrowParts, sheet, { ...work, squeezeAxis });
        expect(result.squeezeAxis).toBe(squeezeAxis);
        expectValid(result, narrowParts, sheet);
      }
    }
    expect((await nestNFP(narrowParts, landscape, work)).squeezeAxis).toBe('width');
    expect((await nestNFP(narrowParts, portrait, work)).squeezeAxis).toBe('height');
  }, 60_000);

  it('keeps the width on a portrait sheet when it leaves the larger offcut', async () => {
    const [best, other] = await ranked(narrowParts, portrait);
    expect(best.result.squeezeAxis).toBe('width');
    expect(best.cost.sheets).toBe(other.cost.sheets);
    expect(best.cost.offcutArea).toBeGreaterThan(other.cost.offcutArea + 1e5);
  }, 60_000);

  it('keeps the height on a portrait sheet when it needs fewer sheets', async () => {
    const [best, other] = await ranked(wideParts, portrait);
    expect(best.result.squeezeAxis).toBe('height');
    expect(best.cost.sheets).toBe(1);
    expect(other.cost.sheets).toBe(2);
  }, 60_000);

  it('keeps the width on a landscape sheet when it needs fewer sheets', async () => {
    const [best, other] = await ranked(wideParts, landscape);
    expect(best.result.squeezeAxis).toBe('width');
    expect(best.cost.sheets).toBe(1);
    expect(other.cost.sheets).toBe(2);
  }, 60_000);

  it('keeps the height on a landscape sheet when it leaves the larger offcut', async () => {
    const [best, other] = await ranked(narrowParts, landscape);
    expect(best.result.squeezeAxis).toBe('height');
    expect(best.cost.sheets).toBe(other.cost.sheets);
    expect(best.cost.offcutArea).toBeGreaterThan(other.cost.offcutArea + 1e4);
  }, 60_000);
});
