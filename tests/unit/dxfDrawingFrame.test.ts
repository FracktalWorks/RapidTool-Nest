// A drawing frame drawn round the parts on a plain layer (#1511): skipped
// with a warning when it carries a title block in a corner, while a real
// rectangular plate with cut-outs, notches, bend lines or a part nested in a
// cut-out reads exactly as before.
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

/** An A3 frame with a three-cell title block in its bottom-right corner, scaled by `s`. */
const frame = (layer: string, s = 1) => [
  rect(layer, 0, 0, 420 * s, 297 * s),
  rect(layer, 300 * s, 0, 360 * s, 20 * s),
  rect(layer, 360 * s, 0, 420 * s, 20 * s),
  rect(layer, 300 * s, 20 * s, 420 * s, 40 * s),
];

/** Three parts on layer "0", the first with a hole. */
const PARTS = [rect('0', 20, 100, 120, 200), circle('0', [70, 150], 10), rect('0', 150, 100, 250, 180), circle('0', [330, 200], 30)];

/** A 300×200 plate whose 200×100 cut-out holds a 100×50 part. */
const PLATE_WITH_PART_IN_HOLE = [rect('0', 0, 0, 300, 200), rect('0', 50, 50, 250, 150), rect('0', 100, 75, 200, 125)];

const frameWarnings = (warnings: string[]) => warnings.filter((w) => w.startsWith('Skipped a drawing frame'));
const holeCount = (parts: Part[]) => parts.reduce((n, p) => n + (p.holes?.length ?? 0), 0);
const sizes = (parts: Part[]) => parts.map((p) => `${p.bbox.width.toFixed(0)}x${p.bbox.height.toFixed(0)}`).sort();
const plate = (parts: Part[]) => parts.find((p) => p.bbox.width === 300 && p.bbox.height === 200);

describe('drawing frame round the parts', () => {
  it('skips a frame on layer "0" with a title block in its corner, and the parts come out with their holes', () => {
    const { parts, warnings } = parseDXF(dxf([...frame('0'), ...PARTS]), 'frame.dxf');
    expect(sizes(parts)).toEqual(['100x100', '100x80', '60x60']);
    expect(holeCount(parts)).toBe(1);
    expect(warnings).toEqual([
      'Skipped a drawing frame on layer "0": a 420.00×297.00mm rectangle with a title block in its corner, drawn round 3 outline(s) that were read as parts of their own. ' +
        'If the rectangle is a real part, put it on a layer of its own in your CAD software and set that layer to Outer in Layer Mapping.',
    ]);
  });

  it('names a frame on its own layer, and setting that layer to Outer keeps it as a part', () => {
    const entities = [...frame('FRAME'), ...PARTS];
    const skipped = parseDXF(dxf(entities), 'own-layer.dxf');
    expect(skipped.parts).toHaveLength(3);
    expect(frameWarnings(skipped.warnings)[0]).toMatch(/on layer "FRAME": .* If the rectangle is a real part, set layer "FRAME" to Outer in Layer Mapping\.$/);

    const kept = parseDXF(dxf(entities), 'own-layer.dxf', { FRAME: 'outer' });
    expect(frameWarnings(kept.warnings)).toEqual([]);
    expect(sizes(kept.parts)).toContain('420x297');
  });

  it('gives the frame size in millimetres for an inch file', () => {
    const inch = 1 / 25.4;
    const entities = [...frame('0', inch), rect('0', 20 * inch, 100 * inch, 120 * inch, 200 * inch), circle('0', [70 * inch, 150 * inch], 10 * inch)];
    const { parts, warnings } = parseDXF(dxf(entities, '9\n$INSUNITS\n70\n1'), 'inch.dxf');
    expect(parts).toHaveLength(1);
    expect(frameWarnings(warnings)[0]).toContain('a 420.00×297.00mm rectangle');
  });
});

describe('real parts that look like a frame are left alone', () => {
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
    expect(frameWarnings(warnings)).toEqual([]);
  });

  it('a plate with a part in its cut-out and four bend lines from its edge to relief holes', () => {
    const reliefs = [40, 110, 190, 260].flatMap((x) => [circle('0', [x, 190], 3), line('0', [x, 0], [x, 187])]);
    const { parts, warnings } = parseDXF(dxf([...PLATE_WITH_PART_IN_HOLE, ...reliefs]), 'reliefs.dxf');
    expect(sizes(parts)).toEqual(['100x50', '300x200']);
    expect(plate(parts)?.holes).toHaveLength(5);
    expect(frameWarnings(warnings)).toEqual([]);
  });

  it('a plate with a part in its cut-out and an L-shaped engraving from its edge', () => {
    const engraving = lwpolyline('0', [[0, 20], [30, 20], [30, 40]], false);
    const { parts, warnings } = parseDXF(dxf([...PLATE_WITH_PART_IN_HOLE, engraving]), 'engraved.dxf');
    expect(sizes(parts)).toEqual(['100x50', '300x200']);
    expect(plate(parts)?.holes).toHaveLength(1);
    expect(frameWarnings(warnings)).toEqual([]);
  });

  it('a plate with a part in its cut-out and a straight bend line right across it', () => {
    const { parts, warnings } = parseDXF(dxf([...PLATE_WITH_PART_IN_HOLE, circle('0', [150, 100], 10), line('0', [20, 0], [20, 200])]), 'bend.dxf');
    expect(sizes(parts)).toEqual(['100x50', '300x200']);
    expect(holeCount(parts)).toBe(2);
    expect(frameWarnings(warnings)).toEqual([]);
  });

  it('the outer edge of a border ring with a title block: the parts inside the inner border already come out on their own', () => {
    const titleBlock = [rect('0', 0, 0, 60, 6), rect('0', 60, 0, 120, 6), rect('0', 0, 6, 120, 12)];
    const { parts, warnings } = parseDXF(dxf([rect('0', 0, 0, 420, 297), ...titleBlock, rect('0', 15, 15, 405, 282), ...PARTS]), 'ring.dxf');
    expect(sizes(parts)).toEqual(['100x100', '100x80', '420x297', '60x60']);
    expect(frameWarnings(warnings)).toEqual([]);
  });

  it('a plate with a 50×50 grid of edge-sharing cut-outs and a part in one of them, in bounded time', () => {
    const grid: string[] = [];
    for (let i = 0; i < 50; i++) for (let j = 0; j < 50; j++) grid.push(rect('0', 10 + 10 * i, 10 + 10 * j, 20 + 10 * i, 20 + 10 * j));
    const t0 = Date.now();
    const { parts, warnings } = parseDXF(dxf([rect('0', 0, 0, 520, 520), ...grid, circle('0', [15, 15], 2)]), 'grid.dxf');
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(sizes(parts)).toEqual(['4x4', '520x520']);
    expect(holeCount(parts)).toBe(2500);
    expect(frameWarnings(warnings)).toEqual([]);
  });
});
