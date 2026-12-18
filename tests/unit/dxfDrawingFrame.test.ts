// A drawing frame drawn round the parts on a plain layer (#1511): skipped
// with a warning when it carries a title block or margin lines, while a real
// rectangular plate with cut-outs, or with a part nested in a cut-out, reads
// exactly as before.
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

/** Three parts on layer "0", the first with a hole. */
const PARTS = [rect('0', 20, 100, 120, 200), circle('0', [70, 150], 10), rect('0', 150, 100, 250, 180), circle('0', [330, 200], 30)];

const frameWarnings = (warnings: string[]) => warnings.filter((w) => w.startsWith('Skipped a drawing frame'));
const holeCount = (parts: Part[]) => parts.reduce((n, p) => n + (p.holes?.length ?? 0), 0);
const sizes = (parts: Part[]) => parts.map((p) => `${p.bbox.width.toFixed(0)}x${p.bbox.height.toFixed(0)}`).sort();

describe('drawing frame round the parts', () => {
  it('skips a frame on layer "0" with a title-block cell, and the parts come out with their holes', () => {
    const { parts, warnings } = parseDXF(dxf([rect('0', 0, 0, 420, 297), rect('0', 300, 0, 420, 40), ...PARTS]), 'frame.dxf');
    expect(sizes(parts)).toEqual(['100x100', '100x80', '60x60']);
    expect(holeCount(parts)).toBe(1);
    expect(warnings).toEqual([
      'Skipped a drawing frame on layer "0": a 420.00×297.00mm rectangle with a title block or margin lines along its edge, drawn round 3 outline(s) that were read as parts of their own. ' +
        'If the rectangle is a real part, put it on a layer of its own in your CAD software and set that layer to Outer in Layer Mapping.',
    ]);
  });

  it('skips a frame whose title block is drawn with lines from its edge', () => {
    const titleBlock = [lwpolyline('0', [[420, 40], [300, 40], [300, 0]], false), line('0', [360, 0], [360, 40])];
    const { parts, warnings } = parseDXF(dxf([rect('0', 0, 0, 420, 297), ...titleBlock, ...PARTS]), 'frame-lines.dxf');
    expect(sizes(parts)).toEqual(['100x100', '100x80', '60x60']);
    expect(holeCount(parts)).toBe(1);
    expect(frameWarnings(warnings)).toHaveLength(1);
  });

  it('skips a frame with a row of margin ticks along its edge', () => {
    const ticks = [100, 200, 300, 400].map((x) => line('0', [x, 297], [x, 287]));
    const { parts, warnings } = parseDXF(dxf([rect('0', 0, 0, 420, 297), ...ticks, ...PARTS]), 'frame-ticks.dxf');
    expect(sizes(parts)).toEqual(['100x100', '100x80', '60x60']);
    expect(frameWarnings(warnings)).toHaveLength(1);
  });

  it('names a frame on its own layer, and setting that layer to Outer keeps it as a part', () => {
    const entities = [rect('FRAME', 0, 0, 420, 297), rect('FRAME', 300, 0, 420, 40), ...PARTS];
    const skipped = parseDXF(dxf(entities), 'own-layer.dxf');
    expect(skipped.parts).toHaveLength(3);
    expect(frameWarnings(skipped.warnings)[0]).toMatch(/on layer "FRAME": .* If the rectangle is a real part, set layer "FRAME" to Outer in Layer Mapping\.$/);

    const kept = parseDXF(dxf(entities), 'own-layer.dxf', { FRAME: 'outer' });
    expect(frameWarnings(kept.warnings)).toEqual([]);
    expect(sizes(kept.parts)).toContain('420x297');
  });

  it('gives the frame size in millimetres for an inch file', () => {
    const inch = (v: number) => v / 25.4;
    const entities = [
      rect('0', 0, 0, inch(420), inch(297)),
      rect('0', inch(300), 0, inch(420), inch(40)),
      rect('0', inch(20), inch(100), inch(120), inch(200)),
      circle('0', [inch(70), inch(150)], inch(10)),
    ];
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

  it('a plate with a part nested in its cut-out, and a bend line right across it', () => {
    const entities = [rect('0', 0, 0, 300, 200), rect('0', 50, 50, 250, 150), rect('0', 100, 75, 200, 125), circle('0', [150, 100], 10), line('0', [20, 0], [20, 200])];
    const { parts, warnings } = parseDXF(dxf(entities), 'part-in-hole.dxf');
    expect(sizes(parts)).toEqual(['100x50', '300x200']);
    expect(holeCount(parts)).toBe(2);
    expect(frameWarnings(warnings)).toEqual([]);
  });

  it('a plate with a part nested in its cut-out, and a bend line from its edge to a relief hole', () => {
    const entities = [rect('0', 0, 0, 300, 200), rect('0', 50, 50, 250, 150), rect('0', 100, 75, 200, 125), circle('0', [20, 190], 3), line('0', [20, 0], [20, 187])];
    const { parts, warnings } = parseDXF(dxf(entities), 'bend-to-relief.dxf');
    expect(sizes(parts)).toEqual(['100x50', '300x200']);
    expect(holeCount(parts)).toBe(2);
    expect(frameWarnings(warnings)).toEqual([]);
  });

  it('the outer edge of a border ring: the parts inside the inner border already come out on their own', () => {
    const entities = [rect('0', 0, 0, 420, 297), rect('0', 10, 10, 410, 287), line('0', [210, 0], [210, 10]), ...PARTS];
    const { parts, warnings } = parseDXF(dxf(entities), 'ring.dxf');
    expect(sizes(parts)).toEqual(['100x100', '100x80', '420x297', '60x60']);
    expect(holeCount(parts)).toBe(2);
    expect(frameWarnings(warnings)).toEqual([]);
  });
});
