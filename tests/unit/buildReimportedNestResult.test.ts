import { describe, it, expect } from 'vitest';
import { buildReimportedNestResult } from '../../src/utils/buildReimportedNestResult';
import type { PartEntry } from '../../src/features/import/utils/ingestParsedParts';
import type { Polygon } from '../../packages/nest-core/src/types';

const rect = (x: number, y: number, w: number, h: number): Polygon => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
];

const entry = (id: string, outline: Polygon, holes?: Polygon[], quantity = 1): PartEntry => ({
  meta: { id, sourceFileName: 'nest-sheet-1.dxf', bbox: { width: 0, height: 0 }, quantity, rotationAllowed: [0] },
  outline,
  holes,
});

describe('buildReimportedNestResult', () => {
  it('gives every part an identity placement, one sheet per file', () => {
    const r = buildReimportedNestResult([
      [entry('a', rect(10, 10, 100, 50)), entry('b', rect(200, 10, 40, 40))],
      [entry('c', rect(0, 0, 30, 30))],
    ]);
    expect(r.sheets).toHaveLength(2);
    expect(r.placed).toBe(3);
    expect(r.requested).toBe(3);
    expect(r.failureReason).toBeNull();
    for (const s of r.sheets) {
      for (const p of s.placements) expect([p.x, p.y, p.rotationDeg]).toEqual([0, 0, 0]);
    }
  });

  it('marks a part sitting in another part\'s hole and orders it before its host', () => {
    const host = entry('host', rect(0, 0, 300, 300), [rect(50, 50, 200, 200)]);
    const inner = entry('inner', rect(60, 60, 100, 100));
    const loose = entry('loose', rect(400, 0, 20, 20));
    const [sheet] = buildReimportedNestResult([[host, loose, inner]]).sheets;
    const ids = sheet.placements.map((p) => p.partId);
    const innerPl = sheet.placements.find((p) => p.partId === 'inner')!;
    expect(innerPl.nestedInHoleOfPartId).toBe('host');
    expect(ids.indexOf('inner')).toBeLessThan(ids.indexOf('host'));
    expect(sheet.placements.find((p) => p.partId === 'loose')!.nestedInHoleOfPartId).toBeUndefined();
    expect(sheet.placements.find((p) => p.partId === 'host')!.nestedInHoleOfPartId).toBeUndefined();
  });

  it('does not treat a part beside a hole (overlapping only its bbox) as nested', () => {
    const host = entry('host', rect(0, 0, 300, 300), [rect(50, 50, 200, 200)]);
    const outside = entry('outside', rect(310, 60, 50, 50));
    const [sheet] = buildReimportedNestResult([[host, outside]]).sheets;
    expect(sheet.placements.every((p) => p.nestedInHoleOfPartId === undefined)).toBe(true);
  });
});
