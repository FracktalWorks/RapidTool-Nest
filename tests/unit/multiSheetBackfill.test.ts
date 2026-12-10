import { describe, it, expect } from 'vitest';
import { backfillTopIntoHoles } from '../../packages/nest-core/src/nfp/holes';
import { buildNfpPlacedInstance, getBaseSimplifiedOutline, type NfpSheetState } from '../../packages/nest-core/src/nfp/nfpCommon';
import { nfpEpsilonForSpacing } from '../../packages/nest-core/src/nfp/safeSimplify';
import type { Part, Placement, Polygon, SheetConfig } from '../../packages/nest-core/src/types';

function square(x: number, y: number, size: number): Polygon {
  return [{ x, y }, { x: x + size, y }, { x: x + size, y: y + size }, { x, y: y + size }];
}

const frame: Part = {
  id: 'frame',
  sourceFileName: 'frame.dxf',
  outline: square(0, 0, 300),
  holes: [square(50, 50, 200)],
  quantity: 1,
  rotationAllowed: [0],
} as Part;
const tab: Part = { id: 'tab', sourceFileName: 'tab.dxf', outline: square(0, 0, 50), quantity: 2, rotationAllowed: [0] } as Part;
const smallFrame: Part = {
  id: 'smallFrame',
  sourceFileName: 'small-frame.dxf',
  outline: square(0, 0, 150),
  holes: [square(25, 25, 100)],
  quantity: 1,
  rotationAllowed: [0],
} as Part;
const parts = [frame, tab, smallFrame];
const sheet: SheetConfig = { width: 400, height: 400, spacing: 3, borderGap: 0, sheetCount: 3, bendClearance: 0 } as SheetConfig;
const epsilon = nfpEpsilonForSpacing(sheet.spacing);

function sheetWith(...entries: Array<[Part, number, number, string?]>): NfpSheetState {
  const cache = new Map<string, Polygon>();
  const placements: Placement[] = entries.map(([part, x, y, hostId]) => ({ partId: part.id, x, y, rotationDeg: 0, ...(hostId ? { nestedInHoleOfPartId: hostId } : {}) }));
  const placed = entries.map(([part, x, y]) =>
    buildNfpPlacedInstance(part.id, 0, x, y, part.outline, getBaseSimplifiedOutline(part, epsilon, cache), false, false));
  return { placements, placed };
}

function backfill(sheets: NfpSheetState[]): void {
  backfillTopIntoHoles(sheets, new Map(), parts, sheet, epsilon, new Map(), false);
}

describe('nestNFP cross-sheet hole backfill', () => {
  it('pulls a lone part from Sheet 2 into an empty cut-out on Sheet 1, emptying Sheet 2', () => {
    const sheets = [sheetWith([frame, 0, 0]), sheetWith([tab, 0, 0])];
    backfill(sheets);

    expect(sheets[1].placements).toHaveLength(0);
    expect(sheets.filter((s) => s.placements.length > 0)).toHaveLength(1);
    const [child, host] = sheets[0].placements;
    expect(host.partId).toBe('frame');
    expect(child.partId).toBe('tab');
    expect(child.nestedInHoleOfPartId).toBe('frame');
    expect(child.x).toBeGreaterThanOrEqual(50);
    expect(child.y).toBeGreaterThanOrEqual(50);
    expect(child.x + 50).toBeLessThanOrEqual(250);
    expect(child.y + 50).toBeLessThanOrEqual(250);
  });

  it('fills a cut-out on Sheet 2 from Sheet 3, never from an earlier sheet', () => {
    const sheets = [sheetWith([tab, 0, 0]), sheetWith([frame, 0, 0]), sheetWith([tab, 0, 0])];
    backfill(sheets);

    expect(sheets[0].placements.map((p) => p.partId)).toEqual(['tab']);
    expect(sheets[1].placements.map((p) => p.partId)).toEqual(['tab', 'frame']);
    expect(sheets[1].placements[0].nestedInHoleOfPartId).toBe('frame');
    expect(sheets[2].placements).toHaveLength(0);
  });

  it('never moves a host that already carries a part in its cut-out', () => {
    const sheets = [sheetWith([frame, 0, 0]), sheetWith([tab, 50, 50, 'smallFrame'], [smallFrame, 0, 0])];
    backfill(sheets);

    expect(sheets[0].placements.map((p) => p.partId)).toEqual(['frame']);
    expect(sheets[1].placements.map((p) => p.partId)).toEqual(['tab', 'smallFrame']);
    expect(sheets[1].placements[0].nestedInHoleOfPartId).toBe('smallFrame');
  });
});
