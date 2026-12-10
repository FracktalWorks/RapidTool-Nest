import { describe, it, expect } from 'vitest';
import { nestNFP } from '../../packages/nest-core/src/nfp/nestNFP';
import { centroid, convexHull, polygonContainsPolygon, polygonMinDistance, rotateAbout, translate } from '../../packages/nest-core/src/geometry/polygon';
import type { NestResult, Part, Polygon, SheetConfig } from '../../packages/nest-core/src/types';
import { testPart } from './testParts';

function rect(w: number, h: number): Polygon {
  return [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];
}

function arc(cx: number, cy: number, r: number, fromDeg: number, toDeg: number, segments = 8): Polygon {
  return Array.from({ length: segments + 1 }, (_, k) => {
    const a = ((fromDeg + ((toDeg - fromDeg) * k) / segments) * Math.PI) / 180;
    return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
  });
}

function part(id: string, outline: Polygon, quantity: number, holes?: Polygon[]): Part {
  return testPart(id, outline, quantity, undefined, holes);
}

function placedOutlines(result: NestResult, parts: Part[]) {
  const byId = new Map(parts.map((p) => [p.id, p]));
  return result.sheets.flatMap((s, sheet) => s.placements.map((pl) => {
    const p = byId.get(pl.partId)!;
    return { pl, sheet, outline: translate(rotateAbout(p.outline, pl.rotationDeg, centroid(p.outline)), pl.x, pl.y) };
  }));
}

describe('nestNFP fills holes and pockets by exact placement', () => {
  it('puts the small parts inside a U whose pocket has rounded corners', async () => {
    // 460×409 U with a 285 mm wide, 285 mm deep pocket, inner corners rounded r = 15.
    const u: Polygon = [
      { x: 0, y: 0 }, { x: 460, y: 0 }, { x: 460, y: 409 }, { x: 372.5, y: 409 },
      ...arc(357.5, 139, 15, 0, -90), ...arc(102.5, 139, 15, -90, -180),
      { x: 87.5, y: 409 }, { x: 0, y: 409 },
    ];
    const parts = [
      part('u', u, 1),
      part('long', rect(510, 26), 2),
      part('wide', rect(261, 33), 3),
      part('bar', rect(124, 15), 8),
      part('bar2', rect(120, 15), 4),
    ];
    const sheet = { width: 1250, height: 2500, spacing: 3, borderGap: 5, sheetCount: 1, bendClearance: 0 } as SheetConfig;
    const result = await nestNFP(parts, sheet, { seed: 1, clock: () => 0, workLimits: { layouts: 3, compactionAttempts: 10 } });

    expect(result.placed).toBe(result.requested);
    const all = placedOutlines(result, parts);
    const uPlaced = all.find((a) => a.pl.partId === 'u')!;
    const hull = convexHull(uPlaced.outline);
    const small = all.filter((a) => a.pl.partId === 'bar' || a.pl.partId === 'bar2');
    expect(small).toHaveLength(12);
    for (const s of small) expect(polygonContainsPolygon(hull, s.outline)).toBe(true);
    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) expect(polygonMinDistance(all[i].outline, all[j].outline)).toBeGreaterThanOrEqual(3 - 0.01);
    }
  }, 60000);
});
