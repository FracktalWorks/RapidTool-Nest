// A drawing frame drawn round the parts on a plain layer (#1511). One the
// size of a drawing sheet with a title block in its corner is skipped; a
// rectangle that only looks like one keeps today's geometry and gets a
// warning, and real plates with cut-outs, notches, reliefs, tabs, bend lines
// or a part nested in a cut-out read exactly as before.
import { describe, it, expect } from 'vitest';
import { parseDXF } from '@rapidtool/nest-core';
import type { Part } from '@rapidtool/nest-core';

type Pt = [number, number];

const line = (layer: string, [x1, y1]: Pt, [x2, y2]: Pt) => `0\nLINE\n8\n${layer}\n10\n${x1}\n20\n${y1}\n11\n${x2}\n21\n${y2}`;
const circle = (layer: string, [x, y]: Pt, r: number) => `0\nCIRCLE\n8\n${layer}\n10\n${x}\n20\n${y}\n40\n${r}`;

function lwpolyline(layer: string, pts: Pt[], closed = true): string {
  return `0\nLWPOLYLINE\n8\n${layer}\n90\n${pts.length}\n70\n${closed ? 1 : 0}\n${pts.map(([x, y]) => `10\n${x}\n20\n${y}`).join('\n')}`;
}

const rect = (layer: string, x0: number, y0: number, x1: number, y1: number) => lwpolyline(layer, [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);

function dxf(entities: string[], header = ''): string {
  return [
    ...(header ? [`0\nSECTION\n2\nHEADER\n${header}\n0\nENDSEC`] : []),
    '0\nSECTION\n2\nENTITIES',
    ...entities,
    '0\nENDSEC\n0\nEOF\n',
  ].join('\n');
}

/** A `w`×`h` frame with a three-cell title block in its bottom-right corner, everything scaled by `s`. */
const frame = (layer: string, w: number, h: number, s = 1) => [
  rect(layer, 0, 0, w * s, h * s),
  rect(layer, (w - 120) * s, 0, (w - 60) * s, 20 * s),
  rect(layer, (w - 60) * s, 0, w * s, 20 * s),
  rect(layer, (w - 120) * s, 20 * s, w * s, 40 * s),
];

/** Three parts on layer "0", the first with a hole. */
const PARTS = [rect('0', 20, 100, 120, 200), circle('0', [70, 150], 10), rect('0', 150, 100, 250, 180), circle('0', [330, 200], 30)];

/** A 300×200 plate whose 200×100 cut-out holds a 100×50 part. */
const PLATE_WITH_PART_IN_HOLE = [rect('0', 0, 0, 300, 200), rect('0', 50, 50, 250, 150), rect('0', 100, 75, 200, 125)];

const skipWarnings = (warnings: string[]) => warnings.filter((w) => w.startsWith('Skipped a drawing frame'));
const possibleFrameWarnings = (warnings: string[]) => warnings.filter((w) => w.includes('are read as holes but have holes of their own'));
const holeCount = (parts: Part[]) => parts.reduce((n, p) => n + (p.holes?.length ?? 0), 0);
const sizes = (parts: Part[]) => parts.map((p) => `${p.bbox.width.toFixed(0)}x${p.bbox.height.toFixed(0)}`).sort();
const plate = (parts: Part[]) => parts.find((p) => p.bbox.width === 300 && p.bbox.height === 200);

describe('a drawing-sheet frame round the parts is skipped', () => {
  it('an A3 landscape frame on layer "0" with a title block in its corner: the parts come out with their holes', () => {
    const { parts, warnings } = parseDXF(dxf([...frame('0', 420, 297), ...PARTS]), 'frame.dxf');
    expect(sizes(parts)).toEqual(['100x100', '100x80', '60x60']);
    expect(holeCount(parts)).toBe(1);
    expect(warnings).toEqual([
      'Skipped a drawing frame on layer "0": a 420.00×297.00mm (A3 sheet) rectangle with a title block in its corner, drawn round 3 outline(s) that were read as parts of their own. ' +
        'If the rectangle is a real part, put it on a layer of its own in your CAD software and set that layer to Outer in Layer Mapping.',
    ]);
  });

  it('an A3 portrait frame', () => {
    const portraitParts = [rect('0', 20, 100, 120, 200), circle('0', [70, 150], 10), rect('0', 150, 100, 250, 180), circle('0', [150, 300], 30)];
    const { parts, warnings } = parseDXF(dxf([...frame('0', 297, 420), ...portraitParts]), 'portrait.dxf');
    expect(sizes(parts)).toEqual(['100x100', '100x80', '60x60']);
    expect(holeCount(parts)).toBe(1);
    expect(skipWarnings(warnings)[0]).toContain('a 297.00×420.00mm (A3 sheet) rectangle');
  });

  it('names a frame on its own layer, and setting that layer to Outer keeps it as a part', () => {
    const entities = [...frame('FRAME', 420, 297), ...PARTS];
    const skipped = parseDXF(dxf(entities), 'own-layer.dxf');
    expect(skipped.parts).toHaveLength(3);
    expect(skipWarnings(skipped.warnings)[0]).toMatch(/on layer "FRAME": .* If the rectangle is a real part, set layer "FRAME" to Outer in Layer Mapping\.$/);

    const kept = parseDXF(dxf(entities), 'own-layer.dxf', { FRAME: 'outer' });
    expect(skipWarnings(kept.warnings)).toEqual([]);
    expect(sizes(kept.parts)).toContain('420x297');
  });

  it('matches the sheet size in millimetres for an inch file', () => {
    const inch = 1 / 25.4;
    const entities = [...frame('0', 420, 297, inch), rect('0', 20 * inch, 100 * inch, 120 * inch, 200 * inch), circle('0', [70 * inch, 150 * inch], 10 * inch)];
    const { parts, warnings } = parseDXF(dxf(entities, '9\n$INSUNITS\n70\n1'), 'inch.dxf');
    expect(parts).toHaveLength(1);
    expect(skipWarnings(warnings)[0]).toContain('a 420.00×297.00mm (A3 sheet) rectangle');
  });
});

describe('a frame-like rectangle of any other size keeps its geometry and gets a warning', () => {
  it('a 300×200 rectangle with a title block in its corner round a part with a hole', () => {
    const entities = [...frame('0', 300, 200), rect('0', 20, 100, 120, 180), circle('0', [70, 140], 10)];
    const { parts, warnings } = parseDXF(dxf(entities), 'not-a-sheet.dxf');
    expect(sizes(parts)).toEqual(['20x20', '300x200']);
    expect(plate(parts)?.holes).toHaveLength(4);
    expect(warnings).toEqual([
      'A 300.00×200.00mm rectangle on layer "0" holds 1 outline(s) that are read as holes but have holes of their own. ' +
        'If it is a drawing frame or title block, put it on a layer of its own in your CAD software and set that layer to Ignore in Layer Mapping; if it is a real part, nothing needs doing.',
    ]);
  });

  const cornerCases: [string, string[], number][] = [
    ['three cut-outs tiling a 40×40 corner block', [rect('0', 0, 0, 20, 20), rect('0', 20, 0, 40, 20), rect('0', 0, 20, 40, 40)], 4],
    ['a 2×2 grid of corner reliefs', [rect('0', 0, 0, 10, 10), rect('0', 10, 0, 20, 10), rect('0', 0, 10, 10, 20), rect('0', 10, 10, 20, 20)], 5],
    ['three stacked edge tabs at a corner', [rect('0', 0, 0, 12, 15), rect('0', 0, 15, 12, 30), rect('0', 0, 30, 12, 45)], 4],
  ];
  it.each(cornerCases)('a plate with a part in its cut-out and %s', (_, corner, plateHoles) => {
    const { parts, warnings } = parseDXF(dxf([...PLATE_WITH_PART_IN_HOLE, ...corner]), 'corner.dxf');
    expect(sizes(parts)).toEqual(['100x50', '300x200']);
    expect(plate(parts)?.holes).toHaveLength(plateHoles);
    expect(skipWarnings(warnings)).toEqual([]);
    expect(possibleFrameWarnings(warnings)).toHaveLength(1);
  });
});

describe('real parts that look like a frame are left alone, with no warning', () => {
  it('a rectangular plate with three rectangular cut-outs', () => {
    const { parts, warnings } = parseDXF(dxf([rect('0', 0, 0, 300, 200), rect('0', 20, 20, 80, 80), rect('0', 120, 20, 180, 80), rect('0', 220, 20, 280, 80)]), 'plate.dxf');
    expect(parts).toHaveLength(1);
    expect(holeCount(parts)).toBe(3);
    expect(warnings).toEqual([]);
  });

  it('a plate with a part in its cut-out and a notch drawn as a rectangle on its edge', () => {
    const { parts, warnings } = parseDXF(dxf([...PLATE_WITH_PART_IN_HOLE, rect('0', 0, 90, 30, 110)]), 'notch.dxf');
    expect(sizes(parts)).toEqual(['100x50', '300x200']);
    expect(plate(parts)?.holes).toHaveLength(2);
    expect(warnings).toEqual([]);
  });

  it('a plate with a part in its cut-out and four bend lines from its edge to relief holes', () => {
    const reliefs = [40, 110, 190, 260].flatMap((x) => [circle('0', [x, 190], 3), line('0', [x, 0], [x, 187])]);
    const { parts, warnings } = parseDXF(dxf([...PLATE_WITH_PART_IN_HOLE, ...reliefs]), 'reliefs.dxf');
    expect(sizes(parts)).toEqual(['100x50', '300x200']);
    expect(plate(parts)?.holes).toHaveLength(5);
    expect(skipWarnings(warnings)).toEqual([]);
    expect(possibleFrameWarnings(warnings)).toEqual([]);
  });

  it('a plate with a part in its cut-out and an L-shaped engraving from its edge', () => {
    const engraving = lwpolyline('0', [[0, 20], [30, 20], [30, 40]], false);
    const { parts, warnings } = parseDXF(dxf([...PLATE_WITH_PART_IN_HOLE, engraving]), 'engraved.dxf');
    expect(sizes(parts)).toEqual(['100x50', '300x200']);
    expect(plate(parts)?.holes).toHaveLength(1);
    expect(skipWarnings(warnings)).toEqual([]);
    expect(possibleFrameWarnings(warnings)).toEqual([]);
  });

  it('a plate with a part in its cut-out and a straight bend line right across it', () => {
    const { parts, warnings } = parseDXF(dxf([...PLATE_WITH_PART_IN_HOLE, circle('0', [150, 100], 10), line('0', [20, 0], [20, 200])]), 'bend.dxf');
    expect(sizes(parts)).toEqual(['100x50', '300x200']);
    expect(holeCount(parts)).toBe(2);
    expect(skipWarnings(warnings)).toEqual([]);
    expect(possibleFrameWarnings(warnings)).toEqual([]);
  });

  it('the outer edge of an A3 border ring with a title block: the parts inside the inner border already come out on their own', () => {
    const titleBlock = [rect('0', 0, 0, 60, 6), rect('0', 60, 0, 120, 6), rect('0', 0, 6, 120, 12)];
    const { parts, warnings } = parseDXF(dxf([rect('0', 0, 0, 420, 297), ...titleBlock, rect('0', 15, 15, 405, 282), ...PARTS]), 'ring.dxf');
    expect(sizes(parts)).toEqual(['100x100', '100x80', '420x297', '60x60']);
    expect(skipWarnings(warnings)).toEqual([]);
    expect(possibleFrameWarnings(warnings)).toEqual([]);
  });

  it('a plate with a 50×50 grid of edge-sharing cut-outs and a part in one of them, in bounded time', () => {
    const grid: string[] = [];
    for (let i = 0; i < 50; i++) for (let j = 0; j < 50; j++) grid.push(rect('0', 10 + 10 * i, 10 + 10 * j, 20 + 10 * i, 20 + 10 * j));
    const t0 = Date.now();
    const { parts, warnings } = parseDXF(dxf([rect('0', 0, 0, 520, 520), ...grid, circle('0', [15, 15], 2)]), 'grid.dxf');
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(sizes(parts)).toEqual(['4x4', '520x520']);
    expect(holeCount(parts)).toBe(2500);
    expect(skipWarnings(warnings)).toEqual([]);
    expect(possibleFrameWarnings(warnings)).toEqual([]);
  });
});
