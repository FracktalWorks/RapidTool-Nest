import { describe, it, expect } from 'vitest';
import { nestNFP } from '../../packages/nest-core/src/nfp/nestNFP';
import { centroid, polygonContainsPolygon, polygonMinDistance, rotateAbout, translate } from '../../packages/nest-core/src/geometry/polygon';
import type { NestResult, Part, Placement, Polygon, SheetConfig } from '../../packages/nest-core/src/types';
import { testPart } from './testParts';

function rect(w: number, h: number, x = 0, y = 0): Polygon {
  return [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
}

function part(id: string, outline: Polygon, quantity: number, holes?: Polygon[]): Part {
  return testPart(id, outline, quantity, undefined, holes);
}

/** Counter-clockwise arc from `fromDeg` to `toDeg` about (cx, cy), one vertex per 10°. */
function arc(cx: number, cy: number, r: number, fromDeg: number, toDeg: number): Polygon {
  const points: Polygon = [];
  for (let d = fromDeg; d <= toDeg; d += 10) points.push({ x: cx + r * Math.cos((d * Math.PI) / 180), y: cy + r * Math.sin((d * Math.PI) / 180) });
  return points;
}

function placedOutlines(result: NestResult, parts: Part[]): Array<{ pl: Placement; outline: Polygon }> {
  const byId = new Map(parts.map((p) => [p.id, p]));
  return result.sheets.flatMap((s) => s.placements.map((pl) => {
    const outline = byId.get(pl.partId)!.outline;
    return { pl, outline: translate(rotateAbout(outline, pl.rotationDeg, centroid(outline)), pl.x, pl.y) };
  }));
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
  // A 230×130 hole in a 300×200 plate, corners rounded r = 12: the shelf packer, trying only the corner, fits nothing.
  const r = 12;
  const roundedHole: Polygon = [
    ...arc(35 + r, 35 + r, r, 180, 270), ...arc(265 - r, 35 + r, r, 270, 360),
    ...arc(265 - r, 165 - r, r, 0, 90), ...arc(35 + r, 165 - r, r, 90, 180),
  ];

  it('fills a hole with rounded corners when nothing fits beside its host', async () => {
    const hole = roundedHole;
    const parts = [part('plate', rect(300, 200), 1, [hole]), part('tab', rect(60, 25), 6)];
    const sheet = { width: 310, height: 210, spacing: 3, borderGap: 5, sheetCount: 1, bendClearance: 0 } as SheetConfig;
    const result = await nestNFP(parts, sheet, { seed: 1, clock: () => 0, workLimits: { layouts: 2, compactionAttempts: 5 } });

    expect(result.placed).toBe(result.requested);
    const placements = result.sheets[0].placements;
    const hostIdx = placements.findIndex((pl) => pl.partId === 'plate');
    const all = placedOutlines(result, parts);
    const plate = all.find((a) => a.pl.partId === 'plate')!;
    const holeWorld = translate(rotateAbout(hole, plate.pl.rotationDeg, centroid(parts[0].outline)), plate.pl.x, plate.pl.y);
    placements.forEach((pl, i) => {
      if (pl.partId !== 'tab') return;
      expect(pl.nestedInHoleOfPartId).toBe('plate');
      expect(i).toBeLessThan(hostIdx);
    });
    for (const t of all.filter((a) => a.pl.partId === 'tab')) {
      expect(polygonContainsPolygon(holeWorld, t.outline)).toBe(true);
      expect(polygonMinDistance(holeWorld, t.outline)).toBeGreaterThanOrEqual(3 - 0.01);
    }
  }, 60000);
  it('fills the rounded holes of two hosts of the same part without overlap', async () => {
    // Room for the two plates side by side and nothing else: all twelve tabs must go into the holes.
    // 1 mm over the plates' height: a part exactly as tall as the usable sheet places only once (#1507).
    const parts = [part('plate', rect(300, 200), 2, [roundedHole]), part('tab', rect(60, 25), 12)];
    const sheet = { width: 620, height: 211, spacing: 3, borderGap: 5, sheetCount: 1, bendClearance: 0 } as SheetConfig;
    const result = await nestNFP(parts, sheet, { seed: 1, clock: () => 0, workLimits: { layouts: 2, compactionAttempts: 5 } });

    expect(result.placed).toBe(result.requested);
    const all = placedOutlines(result, parts);
    const holes = all.filter((a) => a.pl.partId === 'plate')
      .map((a) => translate(rotateAbout(roundedHole, a.pl.rotationDeg, centroid(parts[0].outline)), a.pl.x, a.pl.y));
    const tabs = all.filter((a) => a.pl.partId === 'tab');
    expect(holes).toHaveLength(2);
    expect(tabs).toHaveLength(12);
    for (const t of tabs) {
      expect(t.pl.nestedInHoleOfPartId).toBe('plate');
      const hole = holes.find((h) => polygonContainsPolygon(h, t.outline));
      expect(hole).toBeDefined();
      expect(polygonMinDistance(hole!, t.outline)).toBeGreaterThanOrEqual(3 - 0.01);
    }
    for (let i = 0; i < tabs.length; i++) {
      for (let j = i + 1; j < tabs.length; j++) expect(polygonMinDistance(tabs[i].outline, tabs[j].outline)).toBeGreaterThanOrEqual(3 - 0.01);
    }
  }, 60000);
});
