import { describe, it, expect } from 'vitest';
import { calculateSheetRemnant, remnantAreaOfBoxes, stairArea, type RemnantRect, type SheetRemnant } from '../../packages/nest-core/src/remnant/remnant';
import type { NestSheet, Polygon, SheetConfig } from '../../packages/nest-core/src/types';

function rect(w: number, h: number): Polygon {
  return [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];
}

const SHEET: SheetConfig = { width: 1250, height: 2500, spacing: 3, borderGap: 5, sheetCount: 1, bendClearance: 0 } as SheetConfig;
const MARGIN = 5;

/** Places axis-aligned rectangles by their bottom-left corner (rotation 0 turns about the centroid, so x/y are the corner shift). */
function layout(rects: Array<{ id: string; w: number; h: number; x: number; y: number }>) {
  const outlines = new Map(rects.map((r) => [r.id, rect(r.w, r.h)]));
  const sheet: NestSheet = { placements: rects.map((r) => ({ partId: r.id, x: r.x, y: r.y, rotationDeg: 0 })) };
  const boxes = rects.map((r) => ({ minX: r.x, minY: r.y, maxX: r.x + r.w, maxY: r.y + r.h }));
  return { sheet, get: (id: string) => outlines.get(id), boxes };
}

function pieces(r: SheetRemnant): RemnantRect[] {
  return [r.primaryRemnant, r.secondaryRemnant].filter((p): p is RemnantRect => !!p);
}

/** Pieces stay on the sheet, clear of every part by the margin and of each other; no cut crosses a part. */
function expectSafe(r: SheetRemnant, boxes: Array<{ minX: number; minY: number; maxX: number; maxY: number }>) {
  const ps = pieces(r);
  for (const p of ps) {
    expect(p.x).toBeGreaterThanOrEqual(-1e-9);
    expect(p.y).toBeGreaterThanOrEqual(-1e-9);
    expect(p.x + p.width).toBeLessThanOrEqual(SHEET.width + 1e-9);
    expect(p.y + p.height).toBeLessThanOrEqual(SHEET.height + 1e-9);
    for (const b of boxes) {
      const apart = p.x >= b.maxX + MARGIN - 1e-9 || p.x + p.width <= b.minX - MARGIN + 1e-9 || p.y >= b.maxY + MARGIN - 1e-9 || p.y + p.height <= b.minY - MARGIN + 1e-9;
      expect(apart).toBe(true);
    }
  }
  if (ps.length === 2) {
    const [a, b] = ps;
    const apart = a.x >= b.x + b.width - 1e-9 || b.x >= a.x + a.width - 1e-9 || a.y >= b.y + b.height - 1e-9 || b.y >= a.y + a.height - 1e-9;
    expect(apart).toBe(true);
  }
  for (const c of r.cuts) {
    for (const b of boxes) {
      const crosses = c.x1 === c.x2
        ? c.x1 > b.minX && c.x1 < b.maxX && Math.max(c.y1, c.y2) > b.minY && Math.min(c.y1, c.y2) < b.maxY
        : c.y1 > b.minY && c.y1 < b.maxY && Math.max(c.x1, c.x2) > b.minX && Math.min(c.x1, c.x2) < b.maxX;
      expect(crosses).toBe(false);
    }
  }
}

describe('calculateSheetRemnant', () => {
  // One tall part with a low band of parts 3 mm beside it — the shape of a U panel with its strips.
  const tallAndBand = layout([
    { id: 'tall', w: 460, h: 409, x: 5, y: 5 },
    { id: 'band', w: 650, h: 97, x: 468, y: 5 },
  ]);

  it('steps the second piece down over the low parts when the machine cuts the remnant', () => {
    const r = calculateSheetRemnant(tallAndBand.sheet, 0, SHEET, tallAndBand.get, 0)!;
    expect(r.primaryRemnant).toMatchObject({ x: 0, y: 419, width: 1250, height: 2081 });
    expect(r.secondaryRemnant).toMatchObject({ x: 470, y: 107, width: 780, height: 312 });
    expect(r.totalRemnantAreaMM2).toBeCloseTo(1250 * 2081 + 780 * 312);
    expectSafe(r, tallAndBand.boxes);
  });

  it('keeps every cut straight through on a shear, where 3 mm between parts leaves no room to step', () => {
    const machine = calculateSheetRemnant(tallAndBand.sheet, 0, SHEET, tallAndBand.get, 0)!;
    const shear = calculateSheetRemnant(tallAndBand.sheet, 0, SHEET, tallAndBand.get, 0, true)!;
    expect(shear.totalRemnantAreaMM2).toBeLessThan(machine.totalRemnantAreaMM2);
    expectSafe(shear, tallAndBand.boxes);
    // Every shear cut spans the whole piece it cuts: from a sheet edge, or from an earlier cut, to the other.
    for (const c of shear.cuts) {
      const spansHeight = c.x1 === c.x2 && (Math.min(c.y1, c.y2) === 0 || Math.max(c.y1, c.y2) === SHEET.height);
      const spansWidth = c.y1 === c.y2 && (Math.min(c.x1, c.x2) === 0 || Math.max(c.x1, c.x2) === SHEET.width);
      expect(spansHeight || spansWidth).toBe(true);
    }
  });

  it('steps on a shear too when the gap between the parts takes the margin on both sides', () => {
    const wideGap = layout([
      { id: 'tall', w: 460, h: 409, x: 5, y: 5 },
      { id: 'band', w: 600, h: 97, x: 520, y: 5 },
    ]);
    const shear = calculateSheetRemnant(wideGap.sheet, 0, SHEET, wideGap.get, 0, true)!;
    expect(shear.secondaryRemnant).toMatchObject({ y: 107, height: 312 });
    expectSafe(shear, wideGap.boxes);
  });

  it('frees a full-height piece first when that leaves at least as much — a vertical cut on a tie', () => {
    const column = layout([{ id: 'col', w: 400, h: 2000, x: 5, y: 5 }]);
    const r = calculateSheetRemnant(column.sheet, 0, SHEET, column.get, 0)!;
    // Across first: 1250×490 + 840×2010; down first: 840×2500 + 410×490 — the same area.
    expect(r.totalRemnantAreaMM2).toBeCloseTo(840 * 2500 + 410 * 490);
    expect(r.primaryRemnant).toMatchObject({ x: 410, y: 0, width: 840, height: 2500 });
    expect(r.cuts[0]).toMatchObject({ x1: 410, x2: 410 });
    expectSafe(r, column.boxes);
  });

  it('returns the whole sheet when nothing is placed', () => {
    const r = calculateSheetRemnant({ placements: [] }, 0, SHEET, () => undefined, 0)!;
    expect(r.primaryRemnant).toMatchObject({ width: 1250, height: 2500 });
    expect(r.secondaryRemnant).toBeNull();
    expect(r.cuts).toHaveLength(0);
  });
});

describe('remnantAreaOfBoxes', () => {
  it('gives the area calculateSheetRemnant cuts, from the parts\' boxes alone', () => {
    const l = layout([
      { id: 'tall', w: 460, h: 410, x: 0, y: 0 },
      { id: 'bar', w: 510, h: 25, x: 470, y: 0 },
      { id: 'bar2', w: 510, h: 25, x: 470, y: 30 },
      { id: 'clip', w: 60, h: 60, x: 990, y: 0 },
    ]);
    const r = calculateSheetRemnant(l.sheet, 0, SHEET, l.get, 0)!;
    expect(remnantAreaOfBoxes(l.boxes, SHEET)).toBeCloseTo(r.totalRemnantAreaMM2);
    expect(remnantAreaOfBoxes(l.boxes, SHEET, true)).toBeCloseTo(calculateSheetRemnant(l.sheet, 0, SHEET, l.get, 0, true)!.totalRemnantAreaMM2);
  });

  it('counts an empty sheet whole', () => {
    expect(remnantAreaOfBoxes([], SHEET)).toBe(SHEET.width * SHEET.height);
  });
});

describe('stairArea', () => {
  it('is the union of the rectangles from the origin to each part\'s far corner', () => {
    // [0,460]×[0,410] ∪ [0,980]×[0,55]: 460 × 410 + (980 − 460) × 55.
    const boxes = [
      { minX: 0, minY: 0, maxX: 460, maxY: 410 },
      { minX: 470, minY: 0, maxX: 980, maxY: 25 },
      { minX: 470, minY: 30, maxX: 980, maxY: 55 },
      { minX: 100, minY: 100, maxX: 300, maxY: 300 },
    ];
    expect(stairArea(boxes)).toBeCloseTo(460 * 410 + 520 * 55);
  });

  it('drops when a part beside a tall one settles lower, though the two remnant pieces may not change', () => {
    const tall = { minX: 0, minY: 0, maxX: 460, maxY: 410 };
    const floating = { minX: 470, minY: 60, maxX: 980, maxY: 85 };
    const settled = { minX: 470, minY: 0, maxX: 980, maxY: 25 };
    expect(stairArea([tall, settled])).toBeLessThan(stairArea([tall, floating]));
  });
});
