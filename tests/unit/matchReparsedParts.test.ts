// A re-parse used to give every part of a file the last part's settings: 1, 1, 50 came back as 50, 50, 50.
import { describe, it, expect } from 'vitest';
import { parseDXF, type LayerOverrides, type DxfLengthUnit, type Polygon } from '@rapidtool/nest-core';
import { matchReparsedParts, reparseScale, type PreviousPart } from '@/features/import/utils/matchReparsedParts';
import { ingestParsedParts } from '@/features/import/utils/ingestParsedParts';

type Pt = [number, number];

function lwpolyline(layer: string, pts: Pt[]): string {
  const coords = pts.map(([x, y]) => `10\n${x}\n20\n${y}`).join('\n');
  return `0\nLWPOLYLINE\n8\n${layer}\n90\n${pts.length}\n70\n1\n${coords}`;
}

function square(x: number, y: number, size: number): Pt[] {
  return [[x, y], [x + size, y], [x + size, y + size], [x, y + size]];
}

// Three squares on PARTS, a fourth on EXTRA between them in parse order.
const DXF = [
  '0\nSECTION\n2\nENTITIES',
  lwpolyline('PARTS', square(0, 0, 10)),
  lwpolyline('EXTRA', square(100, 0, 40)),
  lwpolyline('PARTS', square(200, 0, 20)),
  lwpolyline('PARTS', square(300, 0, 30)),
  '0\nENDSEC\n0\nEOF\n',
].join('\n');

function rect(x0: number, y0: number, x1: number, y1: number): Polygon {
  return [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
}

function settingsBySize(entries: ReturnType<typeof ingestParsedParts>['entries']) {
  return Object.fromEntries(entries.map((e) => [e.meta.bbox.width, { quantity: e.meta.quantity, rotationAllowed: e.meta.rotationAllowed }]));
}

/** What `reparseAllFiles` does for one file: snapshot each part's settings with its outline, re-parse, match. */
function reparse(
  previous: ReturnType<typeof ingestParsedParts>['entries'],
  overrides: LayerOverrides,
  units?: { before: DxfLengthUnit; after: DxfLengthUnit },
) {
  const snapshot: PreviousPart[] = previous.map((e) => ({ outline: e.outline, quantity: e.meta.quantity, rotationAllowed: e.meta.rotationAllowed }));
  const { parts, warnings } = parseDXF(DXF, 'brackets.dxf', overrides, { units: units?.after });
  const scale = reparseScale(units?.before, units?.after);
  if (scale === null) throw new Error('unknown units change');
  const kept = matchReparsedParts(snapshot, parts.map((p) => p.outline), scale);
  return ingestParsedParts('brackets.dxf', parts, warnings, (_, i) => kept[i]).entries;
}

function firstImport() {
  const { parts, warnings } = parseDXF(DXF, 'brackets.dxf');
  const { entries } = ingestParsedParts('brackets.dxf', parts, warnings);
  expect(entries.map((e) => e.meta.bbox.width).sort((a, b) => a - b)).toEqual([10, 20, 30, 40]);
  const set = (size: number, quantity: number, rotationAllowed: number[] | 'free' = [0, 90, 180, 270]) => {
    const e = entries.find((x) => x.meta.bbox.width === size)!;
    e.meta = { ...e.meta, quantity, rotationAllowed };
  };
  set(10, 1, [0]);
  set(20, 1, 'free');
  set(30, 50);
  set(40, 7);
  return entries;
}

describe('re-parse keeps each part its own quantity and rotation', () => {
  it('a file whose parts were set to 1, 1, 50 (and 7) comes back that way through Apply Layer Rules', () => {
    const after = settingsBySize(reparse(firstImport(), {}));
    expect(after).toEqual({
      10: { quantity: 1, rotationAllowed: [0] },
      20: { quantity: 1, rotationAllowed: 'free' },
      30: { quantity: 50, rotationAllowed: [0, 90, 180, 270] },
      40: { quantity: 7, rotationAllowed: [0, 90, 180, 270] },
    });
  });

  it('a layer rule that removes a part keeps every other part its own settings, though their order shifted', () => {
    const after = settingsBySize(reparse(firstImport(), { EXTRA: 'ignore' }));
    expect(after).toEqual({
      10: { quantity: 1, rotationAllowed: [0] },
      20: { quantity: 1, rotationAllowed: 'free' },
      30: { quantity: 50, rotationAllowed: [0, 90, 180, 270] },
    });
  });

  it('a part a layer rule brings back gets the default, the others keep theirs', () => {
    const removed = reparse(firstImport(), { EXTRA: 'ignore' });
    const after = settingsBySize(reparse(removed, {}));
    expect(after[40]).toEqual({ quantity: 1, rotationAllowed: [0, 90, 180, 270] });
    expect(after[30].quantity).toBe(50);
    expect(after[20].rotationAllowed).toBe('free');
    expect(after[10].rotationAllowed).toEqual([0]);
  });

  it('choosing the file’s units scales every outline and still keeps each part its own settings', () => {
    const entries = reparse(firstImport(), {}, { before: 'mm', after: 'in' });
    expect(entries.map((e) => e.meta.bbox.width).sort((a, b) => a - b)).toEqual([254, 508, 762, 1016].map((w) => expect.closeTo(w, 6)));
    const quantityBySize = Object.fromEntries(entries.map((e) => [Math.round(e.meta.bbox.width / 25.4), e.meta.quantity]));
    expect(quantityBySize).toEqual({ 10: 1, 20: 1, 30: 50, 40: 7 });
  });
});

describe('matchReparsedParts', () => {
  const prev = (outline: Polygon, quantity: number): PreviousPart => ({ outline, quantity, rotationAllowed: [0] });

  it('leaves a part with no match at the default', () => {
    expect(matchReparsedParts([prev(rect(0, 0, 10, 10), 5)], [rect(0, 0, 10, 10), rect(50, 0, 60, 10)])).toEqual([
      { quantity: 5, rotationAllowed: [0] },
      undefined,
    ]);
  });

  it('matches on where the part sits, not only its size: two same-size parts keep their own settings', () => {
    const previous = [prev(rect(0, 0, 10, 10), 3), prev(rect(20, 0, 30, 10), 9)];
    expect(matchReparsedParts(previous, [rect(20, 0, 30, 10), rect(0, 0, 10, 10)]).map((s) => s?.quantity)).toEqual([9, 3]);
  });

  it('pairs parts with identical extents in order, each previous part used once', () => {
    const previous = [prev(rect(0, 0, 10, 10), 2), prev(rect(0, 0, 10, 10), 4)];
    expect(matchReparsedParts(previous, [rect(0, 0, 10, 10), rect(0, 0, 10, 10), rect(0, 0, 10, 10)]).map((s) => s?.quantity)).toEqual([2, 4, undefined]);
  });

  it('does not match an unscaled outline after a units change', () => {
    expect(matchReparsedParts([prev(rect(0, 0, 10, 10), 5)], [rect(0, 0, 10, 10)], 10)).toEqual([undefined]);
    expect(matchReparsedParts([prev(rect(0, 0, 10, 10), 5)], [rect(0, 0, 100, 100)], 10)[0]?.quantity).toBe(5);
  });
});

describe('reparseScale', () => {
  it('is the ratio of the two units’ millimetres', () => {
    expect(reparseScale('mm', 'cm')).toBe(10);
    expect(reparseScale('in', 'mm')).toBeCloseTo(1 / 25.4, 12);
  });

  it('is 1 when the units did not change, including a stated unit outside the list (both undefined)', () => {
    expect(reparseScale('in', 'in')).toBe(1);
    expect(reparseScale(undefined, undefined)).toBe(1);
  });

  it('is unknown (null) when only one side is a known unit, so nothing is matched rather than guessed', () => {
    expect(reparseScale(undefined, 'mm')).toBeNull();
    expect(reparseScale('mm', undefined)).toBeNull();
  });
});
