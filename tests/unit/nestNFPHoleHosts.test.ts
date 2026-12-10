import { describe, it, expect } from 'vitest';
import { nestNFP } from '../../packages/nest-core/src/nfp/nestNFP';
import { centroid, polygonContainsPolygon, polygonMinDistance, rotateAbout, translate } from '../../packages/nest-core/src/geometry/polygon';
import type { Part, Polygon, SheetConfig } from '../../packages/nest-core/src/types';
import { testPart } from './testParts';

function rect(w: number, h: number, x = 0, y = 0): Polygon {
  return [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
}

function part(id: string, outline: Polygon, quantity: number, holes?: Polygon[]): Part {
  return testPart(id, outline, quantity, undefined, holes);
}

describe('nestNFP compaction with hole-nested parts', () => {
  it('keeps every hole-nested part inside its host as compaction turns and moves the host', async () => {
    // Chosen so compaction turns hosts carrying tabs: probed at several hundred group turns on this seed.
    const hole = rect(300, 90, 50, 35);
    const bracket: Polygon = [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 60 }, { x: 60, y: 60 }, { x: 60, y: 200 }, { x: 0, y: 200 }];
    const parts = [part('plate', rect(400, 160), 4, [hole]), part('tab', rect(90, 30), 16), part('bracket', bracket, 6)];
    const sheet = { width: 700, height: 900, spacing: 3, borderGap: 5, sheetCount: 4, bendClearance: 0 } as SheetConfig;
    const result = await nestNFP(parts, sheet, { seed: 1, clock: () => 0, workLimits: { layouts: 6, compactionAttempts: 120 } });

    expect(result.placed).toBe(result.requested);
    const byId = new Map(parts.map((p) => [p.id, p]));
    let nested = 0;
    for (const s of result.sheets) {
      const pl = s.placements;
      const world = (i: number, poly: Polygon) => translate(rotateAbout(poly, pl[i].rotationDeg, centroid(byId.get(pl[i].partId)!.outline)), pl[i].x, pl[i].y);
      // A hole-nested part is cut just before its host: the next placement that isn't nested itself.
      const hostOf = new Map<number, number>();
      pl.forEach((p, i) => {
        if (!p.nestedInHoleOfPartId) return;
        for (let j = i + 1; j < pl.length; j++) {
          if (!pl[j].nestedInHoleOfPartId) {
            hostOf.set(i, j);
            break;
          }
        }
      });
      // Every nested part is cut before some host: none trails the sheet's placements.
      expect(hostOf.size).toBe(pl.filter((p) => p.nestedInHoleOfPartId).length);
      const outlines = pl.map((p, i) => world(i, byId.get(p.partId)!.outline));
      for (const [c, h] of hostOf) {
        nested++;
        const holeWorld = world(h, hole);
        expect(polygonContainsPolygon(holeWorld, outlines[c])).toBe(true);
        expect(polygonMinDistance(holeWorld, outlines[c])).toBeGreaterThanOrEqual(3 - 0.01);
      }
      for (let i = 0; i < pl.length; i++) {
        for (let j = i + 1; j < pl.length; j++) {
          if (hostOf.get(i) === j || hostOf.get(j) === i) continue;
          expect(polygonMinDistance(outlines[i], outlines[j])).toBeGreaterThanOrEqual(3 - 0.01);
        }
      }
    }
    expect(nested).toBeGreaterThan(0);
  }, 120000);
});
