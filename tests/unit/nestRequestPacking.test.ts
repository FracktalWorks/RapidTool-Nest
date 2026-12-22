import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { parseDXF } from '../../packages/nest-core/src/dxf/parser';
import { nestBLF } from '../../packages/nest-core/src/algorithms/nestBLF';
import { nestNFP } from '../../packages/nest-core/src/nfp/nestNFP';
import type { Part, SheetConfig } from '../../packages/nest-core/src/types';
import { packParts, unpackParts } from '../../src/features/nest/worker/protocol';
import { rectOutline, testPart } from './testParts';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
const FILES = ['Top_Plate_Sheet_Metal_Section_T_1.2mm.dxf', 'XY_Block_Sheetmetal LEFT_T_1.2mm.dxf', 'Z_Frame 1_T_1.2mm.dxf', 'XY_Tensioner_Nut_Holder QTY2.dxf'];

function fixtureParts(): Part[] {
  return FILES.flatMap((file) => parseDXF(fs.readFileSync(path.join(FIXTURES, file), 'utf8'), file).parts).map((p) => ({ ...p, quantity: 2 }));
}

/** What a worker received before packing: the parts as structured clone delivers them. */
const cloned = (parts: Part[]) => structuredClone(parts);
const packedThenCloned = (parts: Part[]) => unpackParts(structuredClone(packParts(parts)));

const sheet: SheetConfig = { width: 1219, height: 2438, spacing: 3, borderGap: 5, sheetCount: 3, bendClearance: 0 };

describe('nest request packing', () => {
  it('delivers exactly what structured clone of the parts did', () => {
    const shared = rectOutline(40, 30);
    const noHolesKey = testPart('no-holes-key', [{ x: -0, y: 0 }, { x: 10.000000000000002, y: 0 }, { x: 10, y: 1e-300 }], 1);
    delete noHolesKey.holes;
    const parts: Part[] = [
      ...fixtureParts(),
      noHolesKey,
      testPart('holes-undefined', rectOutline(20, 20), 1, 'free', undefined),
      testPart('holes-empty', rectOutline(20, 20), 1, [0], []),
      { ...testPart('shared-a', shared, 1, [0], [shared]), bendLines: [{ start: { x: 0, y: 15 }, end: { x: 40, y: 15 }, direction: 'up' }] },
      testPart('shared-b', shared, 3),
    ];
    expect(parts.some((p) => (p.holes?.length ?? 0) > 0)).toBe(true);

    const before = cloned(parts);
    const after = packedThenCloned(parts);
    expect(after).toStrictEqual(before);
    after.forEach((part, i) => {
      expect(Object.keys(part)).toEqual(Object.keys(before[i]));
      expect('holes' in part).toBe('holes' in before[i]);
    });
    expect(Object.is(after.find((p) => p.id === 'no-holes-key')!.outline[0].x, -0)).toBe(true);
    const [a, b] = ['shared-a', 'shared-b'].map((id) => after.find((p) => p.id === id)!);
    expect(a.outline).toBe(b.outline);
    expect(a.holes![0]).toBe(a.outline);
  });

  it('gives both engines the same layout as the parts sent unpacked', async () => {
    const parts = fixtureParts();
    expect(JSON.stringify(nestBLF(packedThenCloned(parts), sheet))).toBe(JSON.stringify(nestBLF(cloned(parts), sheet)));
    for (const seed of [undefined, 3]) {
      const options = { seed, clock: () => 0, workLimits: { layouts: 4, compactionAttempts: 6 } };
      const before = await nestNFP(cloned(parts), sheet, options);
      const after = await nestNFP(packedThenCloned(parts), sheet, options);
      expect(before.placed).toBe(before.requested);
      expect(JSON.stringify(after)).toBe(JSON.stringify(before));
    }
  }, 120000);
});
