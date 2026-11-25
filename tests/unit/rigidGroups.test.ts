import { describe, it, expect } from 'vitest';
import { collapseRigidGroups, type NestablePart } from '../../src/utils/rigidGroups';
import { centroid, rotateAbout, translate } from '../../packages/nest-core/src/geometry/polygon';
import type { NestResult, Placement, Polygon } from '../../packages/nest-core/src/types';

const rect = (x: number, y: number, w: number, h: number): Polygon => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
];
const part = (id: string, outline: Polygon, extra: Partial<NestablePart> = {}): NestablePart => ({
  id,
  sourceFileName: extra.groupId ?? id,
  outline,
  bbox: { width: 0, height: 0 },
  quantity: 1,
  rotationAllowed: [0, 90, 180, 270],
  ...extra,
});
// Same transform writer.ts / Viewport2D apply to a placement.
const place = (outline: Polygon, pl: Placement) => translate(rotateAbout(outline, pl.rotationDeg, centroid(outline)), pl.x, pl.y);

describe('collapseRigidGroups', () => {
  const host = part('host', rect(0, 0, 300, 300), { groupId: 'sheet.dxf', holes: [rect(50, 50, 200, 200)] });
  const inner = part('inner', rect(60, 60, 100, 40), { groupId: 'sheet.dxf' });
  const loose = part('loose', rect(0, 0, 20, 20));

  it('hands the engine one proxy per group, sized to the whole block', () => {
    const { nestParts } = collapseRigidGroups([host, inner, loose]);
    expect(nestParts.map((p) => p.id).sort()).toEqual(['loose', 'rigid-group:sheet.dxf']);
    const proxy = nestParts.find((p) => p.groupId === undefined && p.id.startsWith('rigid-group:'))!;
    expect(proxy.bbox).toEqual({ width: 300, height: 300 });
  });

  it('moves and rotates every member exactly as the proxy, keeping cut order', () => {
    const { nestParts, expand } = collapseRigidGroups([host, inner, loose]);
    const proxy = nestParts.find((p) => p.id.startsWith('rigid-group:'))!;
    const proxyPlacement: Placement = { partId: proxy.id, x: 500, y: 40, rotationDeg: 90 };
    const engine: NestResult = {
      sheets: [{ placements: [{ partId: 'loose', x: 0, y: 0, rotationDeg: 0 }, proxyPlacement] }],
      requested: 2,
      placed: 2,
      failureReason: null,
    };
    const out = expand(engine);
    expect(out.requested).toBe(3);
    expect(out.placed).toBe(3);

    const ids = out.sheets[0].placements.map((p) => p.partId);
    expect(ids.indexOf('inner')).toBeLessThan(ids.indexOf('host'));
    expect(out.sheets[0].placements.find((p) => p.partId === 'inner')!.nestedInHoleOfPartId).toBe('host');

    const pivot = centroid(proxy.outline);
    for (const member of [host, inner]) {
      const pl = out.sheets[0].placements.find((p) => p.partId === member.id)!;
      const expected = translate(rotateAbout(member.outline, 90, pivot), 500, 40);
      const actual = place(member.outline, pl);
      actual.forEach((pt, i) => {
        expect(pt.x).toBeCloseTo(expected[i].x, 6);
        expect(pt.y).toBeCloseTo(expected[i].y, 6);
      });
    }
  });

  it('is a no-op when nothing is grouped', () => {
    const parts = [loose];
    const { nestParts, expand } = collapseRigidGroups(parts);
    expect(nestParts).toBe(parts);
    const r: NestResult = { sheets: [], requested: 1, placed: 0, failureReason: 'no_solution' };
    expect(expand(r)).toBe(r);
  });
});

describe('collapseRigidGroups with diverging members', () => {
  it('never cuts a member more often than its own quantity asks', () => {
    const a = part('a', rect(0, 0, 50, 50), { groupId: 'g', quantity: 2 });
    const b = part('b', rect(100, 0, 50, 50), { groupId: 'g', quantity: 1, rotationAllowed: [0, 180] });
    const { nestParts, expand } = collapseRigidGroups([a, b]);
    expect(nestParts[0].quantity).toBe(1);
    expect(nestParts[0].rotationAllowed).toEqual([0, 180]);
    const out = expand({
      sheets: [{ placements: [{ partId: nestParts[0].id, x: 0, y: 0, rotationDeg: 0 }] }],
      requested: 1,
      placed: 1,
      failureReason: null,
    });
    expect(out.placed).toBe(2);
    expect(out.requested).toBe(2);
  });
});
