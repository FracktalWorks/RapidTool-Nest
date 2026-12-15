// Failure classes found auditing public DXFs (#1487), each built as a small
// synthetic file: contours that miss by a hair, the same geometry drawn
// twice, block contents and their layers, paper space, entity types with no
// flat outline, unit hints and overlapping contours.
import { describe, it, expect } from 'vitest';
import { parseDXF } from '@rapidtool/nest-core';

type Pt = [number, number];

const line = (layer: string, [x1, y1]: Pt, [x2, y2]: Pt, extra = '') => `0\nLINE\n8\n${layer}${extra}\n10\n${x1}\n20\n${y1}\n11\n${x2}\n21\n${y2}`;
const circle = (layer: string, [x, y]: Pt, r: number) => `0\nCIRCLE\n8\n${layer}\n10\n${x}\n20\n${y}\n40\n${r}`;
const insert = (layer: string, block: string, [x, y]: Pt) => `0\nINSERT\n8\n${layer}\n2\n${block}\n10\n${x}\n20\n${y}`;

function lwpolyline(layer: string, pts: Pt[], extra = ''): string {
  return `0\nLWPOLYLINE\n8\n${layer}${extra}\n90\n${pts.length}\n70\n1\n${pts.map(([x, y]) => `10\n${x}\n20\n${y}`).join('\n')}`;
}

const rect = (x0: number, y0: number, x1: number, y1: number): Pt[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

/** A rectangle as four LINEs, with the last corner `gap` short of closing. */
function rectLines(layer: string, x0: number, y0: number, x1: number, y1: number, gap = 0): string[] {
  return [line(layer, [x0, y0], [x1, y0]), line(layer, [x1, y0], [x1, y1]), line(layer, [x1, y1], [x0, y1]), line(layer, [x0, y1], [x0, y0 + gap])];
}

function block(name: string, [bx, by]: Pt, entities: string[]): string {
  return [`0\nBLOCK\n8\n0\n2\n${name}\n70\n0\n10\n${bx}\n20\n${by}\n3\n${name}`, ...entities, '0\nENDBLK\n8\n0'].join('\n');
}

function dxf({ entities, blocks = [], layers = [], header = '' }: { entities: string[]; blocks?: string[]; layers?: string[]; header?: string }): string {
  const layerEntries = layers.map((name) => `0\nLAYER\n2\n${name}\n70\n0\n62\n7\n6\nCONTINUOUS`).join('\n');
  return [
    ...(header ? [`0\nSECTION\n2\nHEADER\n${header}\n0\nENDSEC`] : []),
    '0\nSECTION\n2\nTABLES\n0\nTABLE\n2\nLAYER',
    ...(layerEntries ? [layerEntries] : []),
    '0\nENDTAB\n0\nENDSEC',
    '0\nSECTION\n2\nBLOCKS',
    ...blocks,
    '0\nENDSEC',
    '0\nSECTION\n2\nENTITIES',
    ...entities,
    '0\nENDSEC\n0\nEOF\n',
  ].join('\n');
}

const minOf = (pts: { x: number; y: number }[]) => ({ x: Math.min(...pts.map((p) => p.x)), y: Math.min(...pts.map((p) => p.y)) });

describe('DXF import robustness', () => {
  describe('contours that miss by a hair', () => {
    it('closes a 0.05 mm gap and says so', () => {
      const { parts, warnings } = parseDXF(dxf({ entities: rectLines('0', 0, 0, 100, 50, 0.05) }), 'gap.dxf');
      expect(parts).toHaveLength(1);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatch(/^Closed 1 gap\(s\) of up to 0\.050mm/);
    });

    it('leaves a 0.5 mm gap open and reports it', () => {
      const { parts, warnings } = parseDXF(dxf({ entities: rectLines('0', 0, 0, 100, 50, 0.5) }), 'gap.dxf');
      expect(parts).toHaveLength(0);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatch(/^Open contour .* a 0\.500mm gap/);
    });

    it('drops a zero-length line without a warning', () => {
      const { parts, warnings } = parseDXF(dxf({ entities: [lwpolyline('0', rect(0, 0, 100, 50)), line('0', [30, 30], [30, 30])] }), 'zero.dxf');
      expect(parts).toHaveLength(1);
      expect(warnings).toEqual([]);
    });
  });

  describe('the same geometry drawn twice', () => {
    it('keeps one part for an outline drawn twice', () => {
      const { parts, warnings } = parseDXF(dxf({ entities: [lwpolyline('0', rect(0, 0, 100, 50)), lwpolyline('0', rect(0, 0, 100, 50))] }), 'dup.dxf');
      expect(parts).toHaveLength(1);
      expect(warnings).toEqual(['Ignored 1 duplicate outline(s): the same shape drawn twice in the same place.']);
    });

    it('keeps a mirror image drawn over a shape: same box and area, different outline', () => {
      const l: Pt[] = [[0, 0], [100, 0], [100, 30], [30, 30], [30, 100], [0, 100]];
      const mirrored = l.map(([x, y]): Pt => [100 - x, y]);
      const { parts, warnings } = parseDXF(dxf({ entities: [lwpolyline('0', l), lwpolyline('0', mirrored)] }), 'mirror.dxf');
      expect(parts).toHaveLength(2);
      expect(warnings.some((w) => /duplicate outline/.test(w))).toBe(false);
    });

    it('drops a line lying along an outline instead of reporting it as an open contour', () => {
      const { parts, warnings } = parseDXF(
        dxf({ entities: [lwpolyline('0', rect(0, 0, 100, 50)), line('0', [0, 0], [100, 0]), line('0', [20, 50], [60, 50])] }),
        'overlap.dxf',
      );
      expect(parts).toHaveLength(1);
      expect(warnings).toEqual(['Ignored 2 line(s) lying along an outline already found (drawn twice or overlapping).']);
    });

    it('still reports a chord between two points of an outline', () => {
      const { warnings } = parseDXF(dxf({ entities: [lwpolyline('0', rect(0, 0, 100, 50)), line('0', [0, 0], [100, 50])] }), 'chord.dxf');
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatch(/^Open contour/);
    });

    it('closes both of two parts that each draw their shared edge', () => {
      const { parts, warnings } = parseDXF(dxf({ entities: [...rectLines('0', 0, 0, 50, 50), ...rectLines('0', 50, 0, 100, 50)] }), 'shared.dxf');
      expect(parts).toHaveLength(2);
      expect(warnings).toEqual([]);
    });
  });

  describe('blocks', () => {
    it('keeps a block entity’s own layer, so its bend line stays a bend line', () => {
      const blocks = [block('PANEL', [0, 0], [lwpolyline('0', rect(0, 0, 200, 100)), line('BEND', [100, 0], [100, 100])])];
      const { parts, warnings } = parseDXF(dxf({ blocks, layers: ['OUTER_PROFILES', 'BEND'], entities: [insert('OUTER_PROFILES', 'PANEL', [10, 10])] }), 'block.dxf');
      expect(parts).toHaveLength(1);
      expect(parts[0].bendLines).toHaveLength(1);
      expect(parts[0].bendLines![0].start.x).toBeCloseTo(110);
      expect(warnings).toEqual([]);
    });

    it('places a nested insert relative to its parent block’s base point', () => {
      const blocks = [block('INNER', [0, 0], [lwpolyline('0', rect(0, 0, 10, 10))]), block('OUTER', [100, 100], [insert('0', 'INNER', [110, 110])])];
      const { parts } = parseDXF(dxf({ blocks, entities: [insert('0', 'OUTER', [0, 0])] }), 'nested.dxf');
      expect(parts).toHaveLength(1);
      const min = minOf(parts[0].outline);
      expect(min.x).toBeCloseTo(10);
      expect(min.y).toBeCloseTo(10);
    });

    it('stops a block that inserts itself instead of hanging', () => {
      const blocks = [block('LOOP', [0, 0], [lwpolyline('0', rect(0, 0, 10, 10)), insert('0', 'LOOP', [0, 0])])];
      const { parts, warnings } = parseDXF(dxf({ blocks, entities: [insert('0', 'LOOP', [0, 0])] }), 'loop.dxf');
      expect(parts).toHaveLength(1);
      expect(warnings.some((w) => /nested more than 16 levels deep/.test(w))).toBe(true);
    });

    it('reports an insert of a block the file doesn’t define', () => {
      const { parts, warnings } = parseDXF(dxf({ entities: [lwpolyline('0', rect(0, 0, 10, 10)), insert('0', 'NOPE', [0, 0])] }), 'missing.dxf');
      expect(parts).toHaveLength(1);
      expect(warnings).toEqual(["Skipped references to 1 block the file doesn't define: NOPE."]);
    });
  });

  describe('what isn’t part geometry', () => {
    it('reads only model space', () => {
      const entities = [lwpolyline('0', rect(0, 0, 100, 50)), lwpolyline('0', rect(-10, -10, 400, 300), '\n67\n1')];
      const { parts, warnings } = parseDXF(dxf({ entities }), 'paper.dxf');
      expect(parts).toHaveLength(1);
      expect(parts[0].holes).toBeUndefined();
      expect(parts[0].bbox.width).toBeCloseTo(100);
      expect(warnings).toEqual(['Left out 1 entity drawn on a paper-space layout (title blocks, layout frames); only model space is read as parts.']);
    });

    it('says why when everything is in paper space', () => {
      const { parts, warnings } = parseDXF(dxf({ entities: [lwpolyline('0', rect(0, 0, 100, 50), '\n67\n1')] }), 'paper.dxf');
      expect(parts).toHaveLength(0);
      expect(warnings[0]).toMatch(/^Left out 1 entity drawn on a paper-space layout/);
    });

    it('skips a title block frame drawn round the parts', () => {
      const entities = [lwpolyline('Title Block', rect(0, 0, 800, 600)), circle('0', [100, 100], 20)];
      const { parts, warnings } = parseDXF(dxf({ layers: ['Title Block'], entities }), 'frame.dxf');
      expect(parts).toHaveLength(1);
      expect(parts[0].holes).toBeUndefined();
      expect(warnings).toEqual([]);
    });

    it('names entity types with no flat outline', () => {
      const solid = '0\n3DSOLID\n8\n0\n100\nAcDbEntity\n70\n1';
      const { parts, warnings } = parseDXF(dxf({ entities: [solid, lwpolyline('0', rect(0, 0, 10, 10))] }), 'solid.dxf');
      expect(parts).toHaveLength(1);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatch(/^Skipped 1 3DSOLID entity: only lines, arcs, circles, ellipses, splines and polylines are read/);
    });
  });

  describe('units', () => {
    it('warns when the file states no units but measures in imperial', () => {
      const header = '9\n$MEASUREMENT\n70\n0';
      const { parts, warnings } = parseDXF(dxf({ header, entities: [lwpolyline('0', rect(0, 0, 4, 2))] }), 'imperial.dxf');
      expect(parts[0].bbox.width).toBeCloseTo(4);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatch(/doesn’t state its units and uses imperial measurement/);
    });

    it('scales stated inches without a warning', () => {
      const header = '9\n$INSUNITS\n70\n1\n9\n$MEASUREMENT\n70\n0';
      const { parts, warnings } = parseDXF(dxf({ header, entities: [lwpolyline('0', rect(0, 0, 4, 2))] }), 'inches.dxf');
      expect(parts[0].bbox.width).toBeCloseTo(101.6);
      expect(warnings).toEqual([]);
    });

    it('reads a unitless file in the units chosen for it', () => {
      // An R12-style file: no $INSUNITS, so it is read as millimetres unless told otherwise.
      const content = dxf({ header: '9\n$MEASUREMENT\n70\n0', entities: [lwpolyline('0', rect(0, 0, 4, 2)), circle('0', [2, 1], 0.25)] });
      const asRead = parseDXF(content, 'old.dxf');
      expect(asRead.units).toEqual({ stated: false, unit: 'mm', chosen: false });
      expect(asRead.parts[0].bbox.width).toBeCloseTo(4);

      const inInches = parseDXF(content, 'old.dxf', undefined, { units: 'in' });
      expect(inInches.units).toEqual({ stated: false, unit: 'in', chosen: true });
      expect(inInches.parts).toHaveLength(1);
      expect(inInches.parts[0].bbox.width).toBeCloseTo(101.6);
      expect(inInches.parts[0].bbox.height).toBeCloseTo(50.8);
      expect(inInches.parts[0].holes![0].every((p) => Math.hypot(p.x - 50.8, p.y - 25.4) < 6.36)).toBe(true);
      // The choice answers the imperial-measurement warning.
      expect(inInches.warnings).toEqual([]);
    });

    it('reports the units a file states', () => {
      const content = dxf({ header: '9\n$INSUNITS\n70\n5', entities: [lwpolyline('0', rect(0, 0, 4, 2))] });
      const { units, parts } = parseDXF(content, 'cm.dxf');
      expect(units).toEqual({ stated: true, unit: 'cm', chosen: false });
      expect(parts[0].bbox.width).toBeCloseTo(40);
    });

    it('flags parts under 1 mm across', () => {
      const { warnings } = parseDXF(dxf({ entities: [lwpolyline('0', rect(0, 0, 0.03, 0.02))] }), 'tiny.dxf');
      expect(warnings.some((w) => /^Every part is under 1mm across/.test(w))).toBe(true);
    });
  });

  describe('contours touching or overlapping', () => {
    it('warns about contours that overlap each other', () => {
      const { parts, warnings } = parseDXF(dxf({ entities: [circle('0', [0, 0], 10), circle('0', [15, 0], 10)] }), 'cross.dxf');
      expect(parts).toHaveLength(2);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatch(/^1 closed contour\(s\) cross another contour's outline/);
    });

    it('stays quiet about parts that only touch along an edge', () => {
      const { parts, warnings } = parseDXF(dxf({ entities: [lwpolyline('0', rect(0, 0, 50, 50)), lwpolyline('0', rect(50, 0, 100, 50))] }), 'touch.dxf');
      expect(parts).toHaveLength(2);
      expect(warnings).toEqual([]);
    });

    it('reads a square inscribed in a circle as its hole', () => {
      const r = 50;
      const d = r / Math.SQRT2;
      const { parts, warnings } = parseDXF(dxf({ entities: [circle('0', [0, 0], r), lwpolyline('0', [[-d, -d], [d, -d], [d, d], [-d, d]])] }), 'inscribed.dxf');
      expect(parts).toHaveLength(1);
      expect(parts[0].holes).toHaveLength(1);
      expect(warnings).toEqual([]);
    });

    it('keeps a triangle whose corners all touch a U, but which spans its opening, outside the U', () => {
      const u: Pt[] = [[0, 0], [100, 0], [100, 100], [70, 100], [70, 30], [30, 30], [30, 100], [0, 100]];
      const { parts } = parseDXF(dxf({ entities: [lwpolyline('0', u), lwpolyline('0', [[30, 60], [70, 60], [50, 30]])] }), 'u.dxf');
      expect(parts).toHaveLength(2);
      expect(parts.every((p) => p.holes === undefined)).toBe(true);
    });
  });
});
