import { describe, it, expect } from 'vitest';
import { nestNFP } from '../../packages/nest-core/src/nfp/nestNFP';
import { remnantAreaOfBoxes, type RemnantBox } from '../../packages/nest-core/src/remnant/remnant';
import { centroid, polygonsCollide, rotateAbout } from '../../packages/nest-core/src/geometry/polygon';
import type { Part, Point, SheetConfig } from '../../packages/nest-core/src/types';
import { testPart } from './testParts';

const ALL = [0, 90, 180, 270];

function rounded(w: number, h: number, r: number): Point[] {
  const pts: Point[] = [];
  const corners: Array<[number, number, number]> = [[w - r, r, -90], [w - r, h - r, 0], [r, h - r, 90], [r, r, 180]];
  for (const [cx, cy, a0] of corners) {
    for (let i = 0; i <= 6; i++) {
      const a = ((a0 + (90 * i) / 6) * Math.PI) / 180;
      pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
    }
  }
  return pts;
}

function part(id: string, outline: Point[], quantity: number): Part {
  return testPart(id, outline, quantity, ALL);
}

// A U whose 409 mm height fixes the used length, with strips that fit its pocket
// and two long bars plus short strips that don't and go beside it.
const U: Point[] = [
  { x: 30, y: 0 }, { x: 430, y: 0 }, { x: 460, y: 30 }, { x: 460, y: 409 }, { x: 375, y: 409 },
  { x: 375, y: 125 }, { x: 85, y: 125 }, { x: 85, y: 409 }, { x: 0, y: 409 }, { x: 0, y: 30 },
];
const L: Point[] = [{ x: 0, y: 0 }, { x: 66, y: 0 }, { x: 66, y: 18 }, { x: 16.5, y: 18 }, { x: 16.5, y: 72 }, { x: 0, y: 72 }];
const parts: Part[] = [
  part('u', U, 1),
  part('bar', rounded(510, 25, 10), 2),
  part('bracket', L, 6),
  part('wide', rounded(260, 30, 5), 3),
  part('cap', rounded(265, 28, 10), 1),
  part('strip', rounded(125, 14, 6), 8),
  part('slat', rounded(120, 12, 5), 4),
];
const sheet: SheetConfig = { width: 1250, height: 2500, spacing: 3, borderGap: 5, sheetCount: 1, bendClearance: 0 } as SheetConfig;

describe('nestNFP settles the last sheet for its offcut', () => {
  it('packs the parts beside a part that fixes the length low, freeing the stepped remnant above them', async () => {
    const result = await nestNFP(parts, sheet, { clock: () => 0, workLimits: { layouts: 3, compactionAttempts: 40 } });
    expect(result.placed).toBe(result.requested);
    expect(result.sheets).toHaveLength(1);

    const byId = new Map(parts.map((p) => [p.id, p]));
    const outlines = result.sheets[0].placements.map((pl) => {
      const outline = byId.get(pl.partId)!.outline;
      return rotateAbout(outline, pl.rotationDeg, centroid(outline)).map((q) => ({ x: q.x + pl.x, y: q.y + pl.y }));
    });
    // Every part the settle pass moved still clears every other by the spacing.
    for (let i = 0; i < outlines.length; i++) {
      for (let j = i + 1; j < outlines.length; j++) expect(polygonsCollide(outlines[i], outlines[j], sheet.spacing - 0.01)).toBe(false);
    }
    const boxes: RemnantBox[] = outlines.map((placed) => {
      return {
        minX: Math.min(...placed.map((q) => q.x)),
        minY: Math.min(...placed.map((q) => q.y)),
        maxX: Math.max(...placed.map((q) => q.x)),
        maxY: Math.max(...placed.map((q) => q.y)),
      };
    });
    const usedLength = Math.max(...boxes.map((b) => b.maxY));
    const uRight = Math.max(...boxes.filter((b) => b.maxY >= usedLength - 1).map((b) => b.maxX));
    const besideBand = Math.max(...boxes.filter((b) => b.minX >= uRight).map((b) => b.maxY));

    expect(usedLength).toBeLessThan(420);
    // Two bars stacked (2 × 25 + 3) with the strips beside them; strung out they reach 125 mm.
    expect(besideBand).toBeLessThan(75);
    expect(remnantAreaOfBoxes(boxes, sheet)).toBeGreaterThan(2.86e6);
  }, 60_000);
});
