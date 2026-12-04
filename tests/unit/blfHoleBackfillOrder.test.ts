import { describe, it, expect } from 'vitest';
import { backfillHolesOnSheet, nestBLF, type SheetState } from '../../packages/nest-core/src/algorithms/nestBLF';
import { pointInPolygon, translate } from '../../packages/nest-core/src/geometry/polygon';
import type { Part, Placement, Polygon, SheetConfig } from '../../packages/nest-core/src/types';

function square(x: number, y: number, size: number): Polygon {
  return [{ x, y }, { x: x + size, y }, { x: x + size, y: y + size }, { x, y: y + size }];
}

const frame = { id: 'frame', sourceFileName: 'frame.dxf', outline: square(0, 0, 300), holes: [square(50, 50, 200)], quantity: 1, rotationAllowed: [0] } as Part;
const smallFrame = { id: 'smallFrame', sourceFileName: 'small-frame.dxf', outline: square(0, 0, 150), holes: [square(25, 25, 100)], quantity: 2, rotationAllowed: [0] } as Part;
const tab = { id: 'tab', sourceFileName: 'tab.dxf', outline: square(0, 0, 40), quantity: 12, rotationAllowed: [0] } as Part;
const parts = [frame, smallFrame, tab];
const byId = new Map(parts.map((p) => [p.id, p]));

// Sheet sizes that drive the rescue pass (frames holding tabs) and the
// backfill pass (a smaller frame relocated into a bigger one's cut-out) in
// different combinations.
const sheets: Array<[number, number]> = [[400, 320], [500, 320], [460, 460], [620, 320], [460, 620]];

function expectEveryNestedPartInsideItsHost(placements: Placement[], byPartId: Map<string, Part>): void {
  placements.forEach((child, i) => {
    if (!child.nestedInHoleOfPartId) return;
    const host = placements.slice(i + 1).find((p) => !p.nestedInHoleOfPartId);
    expect(host, `nested ${child.partId} at index ${i} has no host after it`).toBeDefined();
    expect(host!.partId).toBe(child.nestedInHoleOfPartId);
    const holes = (byPartId.get(host!.partId)!.holes ?? []).map((h) => translate(h, host!.x, host!.y));
    const outline = translate(byPartId.get(child.partId)!.outline, child.x, child.y);
    expect(holes.some((hole) => outline.every((pt) => pointInPolygon(pt, hole)))).toBe(true);
  });
}

describe('nestBLF hole backfill keeps every nested part with its host', () => {
  it.each(sheets)('on a %i × %i sheet, each nested part sits inside the cut-out of the host cut right after it', (width, height) => {
    const sheet = { width, height, spacing: 3, borderGap: 0, sheetCount: 1, bendClearance: 0 } as SheetConfig;
    const result = nestBLF(parts, sheet);
    const placements = result.sheets.flatMap((s) => s.placements);
    expect(placements).toHaveLength(result.placed);
    const counts = new Map<string, number>();
    for (const p of placements) counts.set(p.partId, (counts.get(p.partId) ?? 0) + 1);
    for (const part of parts) expect(counts.get(part.id) ?? 0).toBeLessThanOrEqual(part.quantity);

    for (const { placements: onSheet } of result.sheets) expectEveryNestedPartInsideItsHost(onSheet, byId);
  });
});

describe('backfillHolesOnSheet', () => {
  // The big cut-out fits exactly one small frame and nothing beside it, so the
  // tab can only go into a small frame's cut-out — the same backfill pass then
  // both relocates "a small frame" and offers a small frame as a host.
  const bigFrame = { id: 'bigFrame', sourceFileName: 'big-frame.dxf', outline: square(0, 0, 300), holes: [square(70, 70, 160)], quantity: 1, rotationAllowed: [0] } as Part;
  const jobParts = [bigFrame, smallFrame, tab];
  const jobById = new Map(jobParts.map((p) => [p.id, p]));
  const sheet = { width: 700, height: 400, spacing: 3, borderGap: 0, sheetCount: 1, bendClearance: 0 } as SheetConfig;

  function sheetWith(entries: Array<[Part, number, number]>): SheetState {
    const placements: Placement[] = entries.map(([part, x, y]) => ({ partId: part.id, x, y, rotationDeg: 0 }));
    const placed = entries.map(([part, x, y]) => {
      const outline = translate(part.outline, x, y);
      const size = Math.max(...part.outline.map((p) => p.x));
      return { rect: { x, y, width: size, height: size }, hull: outline, outline, hasBendLines: false };
    });
    return { placements, placed, columns: [{ xStart: 0, width: sheet.width, shelves: [], splitAttempted: true }] } as SheetState;
  }

  it.each([
    ['tab after both small frames', [[bigFrame, 0, 0], [smallFrame, 310, 0], [smallFrame, 470, 0], [tab, 630, 0]]],
    ['small frames after the tab', [[bigFrame, 0, 0], [tab, 630, 0], [smallFrame, 310, 0], [smallFrame, 470, 0]]],
  ] as Array<[string, Array<[Part, number, number]>]>)('never removes a small frame that was just given the tab (%s)', (_label, entries) => {
    const state = sheetWith(entries);
    backfillHolesOnSheet(state, undefined, jobParts, sheet);
    const counts = new Map<string, number>();
    for (const p of state.placements) counts.set(p.partId, (counts.get(p.partId) ?? 0) + 1);
    expect(counts.get('smallFrame')).toBe(2);
    expect(counts.get('tab')).toBe(1);
    expect(state.placements.some((p) => p.nestedInHoleOfPartId)).toBe(true);
    expectEveryNestedPartInsideItsHost(state.placements, jobById);
  });

  it('never removes a small frame that already carries a rescued part, or the one just given the tab', () => {
    // The first small frame already holds a tab from the rescue pass, so it
    // isn't offered as a host; the second one is. Neither copy may be the one
    // removed when "a small frame" is relocated into the big cut-out.
    const state = sheetWith([[bigFrame, 0, 0], [tab, 340, 30], [smallFrame, 310, 0], [smallFrame, 470, 0], [tab, 630, 0]]);
    state.placements[1].nestedInHoleOfPartId = 'smallFrame';
    backfillHolesOnSheet(state, new Set([state.placements[2]]), jobParts, sheet);
    const counts = new Map<string, number>();
    for (const p of state.placements) counts.set(p.partId, (counts.get(p.partId) ?? 0) + 1);
    expect(counts.get('smallFrame')).toBe(2);
    expect(counts.get('tab')).toBe(2);
    expectEveryNestedPartInsideItsHost(state.placements, jobById);
  });
});
