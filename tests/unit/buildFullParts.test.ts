// Regression coverage for buildFullParts's join (PartMeta + the three
// Invariant-2 caches) — the thing nest-core's own tests can never exercise,
// since they construct Part objects directly.
import { describe, it, expect, beforeEach } from 'vitest';
import { buildFullParts } from '../../src/stores/buildFullParts';
import { geometryCache } from '../../src/stores/geometryCache';
import { holesCache } from '../../src/stores/holesCache';
import { bendLinesCache } from '../../src/stores/bendLinesCache';
import type { PartMeta } from '../../src/stores/nestStore';

describe('buildFullParts', () => {
  beforeEach(() => {
    geometryCache.clear();
    holesCache.clear();
    bendLinesCache.clear();
  });

  it('includes holes and bendLines from their caches, not just outline', () => {
    const meta: PartMeta = {
      id: 'p1',
      sourceFileName: 'plate.dxf',
      bbox: { width: 100, height: 100 },
      quantity: 1,
      rotationAllowed: [0],
    };
    const outline = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
    const holes = [[{ x: 25, y: 25 }, { x: 75, y: 25 }, { x: 75, y: 75 }, { x: 25, y: 75 }]];
    const bendLines = [{ start: { x: 0, y: 50 }, end: { x: 100, y: 50 } }];

    geometryCache.set(meta.id, outline);
    holesCache.set(meta.id, holes);
    bendLinesCache.set(meta.id, bendLines);

    const [full] = buildFullParts([meta]);

    expect(full.outline).toEqual(outline);
    expect(full.holes).toEqual(holes);
    expect(full.bendLines).toEqual(bendLines);
  });

  it('leaves holes/bendLines undefined (not a crash, not a fake empty array) for a part with neither', () => {
    const meta: PartMeta = {
      id: 'p2',
      sourceFileName: 'bracket.dxf',
      bbox: { width: 50, height: 50 },
      quantity: 1,
      rotationAllowed: [0, 90, 180, 270],
    };
    geometryCache.set(meta.id, [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }, { x: 0, y: 50 }]);

    const [full] = buildFullParts([meta]);

    expect(full.holes).toBeUndefined();
    expect(full.bendLines).toBeUndefined();
  });

  it('falls back to an empty outline for a part missing from geometryCache, rather than throwing', () => {
    const meta: PartMeta = {
      id: 'missing',
      sourceFileName: 'ghost.dxf',
      bbox: { width: 10, height: 10 },
      quantity: 1,
      rotationAllowed: [0],
    };

    const [full] = buildFullParts([meta]);

    expect(full.outline).toEqual([]);
  });
});
