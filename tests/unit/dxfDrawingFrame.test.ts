// A drawing frame drawn round the parts on a plain layer (#1511) is only
// reported: a real blank with corner reliefs or tabs and a part in a cut-out
// has the same geometry, so nothing is ever skipped. Every fixture here keeps
// exactly the geometry the parser gave before frame detection (pinned in
// MAIN_GEOMETRY), and the frame-like ones carry the warning.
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
const PLATE = [rect('0', 0, 0, 300, 200), rect('0', 50, 50, 250, 150), rect('0', 100, 75, 200, 125)];

/** Three cut-outs tiling a 40×40 corner block, and a 2×2 grid of corner reliefs. */
const TILES = [rect('0', 0, 0, 20, 20), rect('0', 20, 0, 40, 20), rect('0', 0, 20, 40, 40)];
const GRID = [rect('0', 0, 0, 10, 10), rect('0', 10, 0, 20, 10), rect('0', 0, 10, 10, 20), rect('0', 10, 10, 20, 20)];

/** A sheet-sized blank whose cut-out holds a 70×60 part. */
const blank = (w: number, h: number) => [rect('0', 0, 0, w, h), rect('0', 40, 80, 170, 200), rect('0', 70, 110, 140, 170)];

const FIXTURES: Record<string, string[]> = {
  notch: [...PLATE, rect('0', 0, 90, 30, 110)],
  reliefLines: [...PLATE, ...[40, 110, 190, 260].flatMap((x) => [circle('0', [x, 190], 3), line('0', [x, 0], [x, 187])])],
  engraving: [...PLATE, lwpolyline('0', [[0, 20], [30, 20], [30, 40]], false)],
  cornerTiles: [...PLATE, ...TILES],
  cornerReliefs: [...PLATE, ...GRID],
  edgeTabs: [...PLATE, rect('0', 0, 0, 12, 15), rect('0', 0, 15, 12, 30), rect('0', 0, 30, 12, 45)],
  a4Tiles: [...blank(210, 297), ...TILES],
  a4Grid: [...blank(210, 297), ...GRID],
  ansiATiles: [...blank(215.9, 279.4), ...TILES],
  ansiAGrid: [...blank(215.9, 279.4), ...GRID],
  a3Frame: [...frame('0', 420, 297), ...PARTS],
};

/** Each part as `width×height`, outline vertex count and hole vertex counts, from the parser before frame detection. */
const MAIN_GEOMETRY: Record<string, string[]> = {
  notch: ['100.00x50.00 o4 h[]', '300.00x200.00 o4 h[4,4]'],
  reliefLines: ['100.00x50.00 o4 h[]', '300.00x200.00 o4 h[4,72,72,72,72]'],
  engraving: ['100.00x50.00 o4 h[]', '300.00x200.00 o4 h[4]'],
  cornerTiles: ['100.00x50.00 o4 h[]', '300.00x200.00 o4 h[4,4,4,4]'],
  cornerReliefs: ['100.00x50.00 o4 h[]', '300.00x200.00 o4 h[4,4,4,4,4]'],
  edgeTabs: ['100.00x50.00 o4 h[]', '300.00x200.00 o4 h[4,4,4,4]'],
  a4Tiles: ['210.00x297.00 o4 h[4,4,4,4]', '70.00x60.00 o4 h[]'],
  a4Grid: ['210.00x297.00 o4 h[4,4,4,4,4]', '70.00x60.00 o4 h[]'],
  ansiATiles: ['215.90x279.40 o4 h[4,4,4,4]', '70.00x60.00 o4 h[]'],
  ansiAGrid: ['215.90x279.40 o4 h[4,4,4,4,4]', '70.00x60.00 o4 h[]'],
  a3Frame: ['20.00x20.00 o72 h[]', '420.00x297.00 o4 h[4,4,4,4,4,72]'],
};

const FRAME_LIKE = new Set(['cornerTiles', 'cornerReliefs', 'edgeTabs', 'a4Tiles', 'a4Grid', 'ansiATiles', 'ansiAGrid', 'a3Frame']);

const geometry = (parts: Part[]) =>
  parts.map((p) => `${p.bbox.width.toFixed(2)}x${p.bbox.height.toFixed(2)} o${p.outline.length} h[${(p.holes ?? []).map((h) => h.length).sort((a, b) => a - b).join(',')}]`).sort();
const frameWarnings = (warnings: string[]) => warnings.filter((w) => w.includes('like a drawing frame'));
const holeCount = (parts: Part[]) => parts.reduce((n, p) => n + (p.holes?.length ?? 0), 0);

describe('frame detection never changes geometry', () => {
  it.each(Object.keys(FIXTURES))('%s', (name) => {
    const { parts, warnings } = parseDXF(dxf(FIXTURES[name]), `${name}.dxf`);
    expect(geometry(parts)).toEqual(MAIN_GEOMETRY[name]);
    expect(frameWarnings(warnings)).toHaveLength(FRAME_LIKE.has(name) ? 1 : 0);
  });
});

describe('the frame warning', () => {
  it('says what the user sees and how to ignore a frame that shares its layer with the parts', () => {
    const { warnings } = parseDXF(dxf(FIXTURES.a3Frame), 'frame.dxf');
    expect(warnings).toEqual([
      'A 420.00×297.00mm rectangle on layer "0" has 1 cut-out(s) with a part inside and a block of cells in its corner, like a drawing frame. ' +
        'If it is a frame, put it on a layer of its own in your CAD software and set that layer to Ignore in Layer Mapping; if it is a real part, nothing needs doing.',
    ]);
  });

  it('names a frame on its own layer, and setting that layer to Ignore leaves the parts with their holes', () => {
    const entities = [...frame('FRAME', 420, 297), ...PARTS];
    const warned = parseDXF(dxf(entities), 'own-layer.dxf');
    expect(frameWarnings(warned.warnings)[0]).toMatch(/on layer "FRAME" .* If it is a frame, set layer "FRAME" to Ignore in Layer Mapping; if it is a real part, nothing needs doing\.$/);

    const ignored = parseDXF(dxf(entities), 'own-layer.dxf', { FRAME: 'ignore' });
    expect(ignored.parts.map((p) => `${p.bbox.width}x${p.bbox.height}`).sort()).toEqual(['100x100', '100x80', '60x60']);
    expect(holeCount(ignored.parts)).toBe(1);
    expect(frameWarnings(ignored.warnings)).toEqual([]);
  });

  it('says to move the frame to a layer of its own when a real part outside it shares its layer', () => {
    const entities = [...frame('FRAME', 420, 297), rect('0', 40, 80, 170, 200), rect('0', 70, 110, 140, 170), rect('FRAME', 500, 0, 560, 60)];
    const { parts, warnings } = parseDXF(dxf(entities), 'loose-part.dxf');
    expect(parts.map((p) => `${p.bbox.width}x${p.bbox.height}`).sort()).toEqual(['420x297', '60x60', '70x60']);
    expect(frameWarnings(warnings)).toHaveLength(1);
    expect(frameWarnings(warnings)[0]).toMatch(/on layer "FRAME" .* If it is a frame, put it on a layer of its own in your CAD software and set that layer to Ignore in Layer Mapping;/);
  });

  it('gives the size in millimetres for an inch file', () => {
    const inch = 1 / 25.4;
    const entities = [...frame('0', 420, 297, inch), rect('0', 20 * inch, 100 * inch, 120 * inch, 200 * inch), circle('0', [70 * inch, 150 * inch], 10 * inch)];
    const { warnings } = parseDXF(dxf(entities, '9\n$INSUNITS\n70\n1'), 'inch.dxf');
    expect(frameWarnings(warnings)[0]).toContain('A 420.00×297.00mm rectangle');
  });
});

describe('no warning for', () => {
  it('a rectangular plate with three rectangular cut-outs', () => {
    const { parts, warnings } = parseDXF(dxf([rect('0', 0, 0, 300, 200), rect('0', 20, 20, 80, 80), rect('0', 120, 20, 180, 80), rect('0', 220, 20, 280, 80)]), 'plate.dxf');
    expect(holeCount(parts)).toBe(3);
    expect(warnings).toEqual([]);
  });

  it('a plate with a part in its cut-out and a straight bend line right across it', () => {
    const { warnings } = parseDXF(dxf([...PLATE, line('0', [20, 0], [20, 200])]), 'bend.dxf');
    expect(frameWarnings(warnings)).toEqual([]);
  });

  it('the outer edge of a border ring with a title block: the parts inside the inner border already come out on their own', () => {
    const titleBlock = [rect('0', 0, 0, 60, 6), rect('0', 60, 0, 120, 6), rect('0', 0, 6, 120, 12)];
    const { parts, warnings } = parseDXF(dxf([rect('0', 0, 0, 420, 297), ...titleBlock, rect('0', 15, 15, 405, 282), ...PARTS]), 'ring.dxf');
    expect(parts.map((p) => `${p.bbox.width}x${p.bbox.height}`).sort()).toEqual(['100x100', '100x80', '420x297', '60x60']);
    expect(frameWarnings(warnings)).toEqual([]);
  });

  it('a plate with a 50×50 grid of edge-sharing cut-outs and a part in one of them, in bounded time', () => {
    const grid: string[] = [];
    for (let i = 0; i < 50; i++) for (let j = 0; j < 50; j++) grid.push(rect('0', 10 + 10 * i, 10 + 10 * j, 20 + 10 * i, 20 + 10 * j));
    const t0 = Date.now();
    const { parts, warnings } = parseDXF(dxf([rect('0', 0, 0, 520, 520), ...grid, circle('0', [15, 15], 2)]), 'grid.dxf');
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(holeCount(parts)).toBe(2500);
    expect(frameWarnings(warnings)).toEqual([]);
  });
});
