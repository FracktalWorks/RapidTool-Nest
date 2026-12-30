import { describe, it, expect } from 'vitest';
import { writeDXF, BEND_UP_LAYER_NAME, BEND_DOWN_LAYER_NAME, SHEET_OUTLINE_LAYER_NAME, OUTER_LAYER_NAME, INTERIOR_LAYER_NAME } from '../../packages/nest-core/src/dxf/writer';
import { parseDXF } from '../../packages/nest-core/src/dxf/parser';
import { writeSVG } from '../../packages/nest-core/src/export/svgWriter';
import type { NestResult, Part } from '../../packages/nest-core/src/types';
import { rectOutline, testPart } from './testParts';

/** Group-code/value pairs of a DXF file. */
function pairs(dxf: string): Array<[string, string]> {
  const lines = dxf.split(/\r?\n/);
  const out: Array<[string, string]> = [];
  for (let i = 0; i + 1 < lines.length; i += 2) out.push([lines[i].trim(), lines[i + 1].trim()]);
  return out;
}

/** Each LAYER table entry's colour (62) and linetype (6), by name. */
function layerTable(dxf: string): Map<string, { color: number; lineType: string }> {
  const p = pairs(dxf);
  const layers = new Map<string, { color: number; lineType: string }>();
  for (let i = 0; i < p.length; i++) {
    if (p[i][0] !== '0' || p[i][1] !== 'LAYER') continue;
    let name = '';
    let color = NaN;
    let lineType = '';
    for (let j = i + 1; j < p.length && p[j][0] !== '0'; j++) {
      if (p[j][0] === '2') name = p[j][1];
      if (p[j][0] === '62') color = Number(p[j][1]);
      if (p[j][0] === '6') lineType = p[j][1];
    }
    layers.set(name, { color, lineType });
  }
  return layers;
}

/** The layer (8) of every entity of `type` in the ENTITIES section. */
function entityLayers(dxf: string, type: string): string[] {
  const p = pairs(dxf);
  const start = p.findIndex(([c, v]) => c === '2' && v === 'ENTITIES');
  const layers: string[] = [];
  for (let i = start; i < p.length; i++) {
    if (p[i][0] !== '0' || p[i][1] !== type) continue;
    for (let j = i + 1; j < p.length && p[j][0] !== '0'; j++) {
      if (p[j][0] === '8') {
        layers.push(p[j][1]);
        break;
      }
    }
  }
  return layers;
}

const bracket: Part = {
  ...testPart('bracket', rectOutline(200, 100), 1),
  holes: [[{ x: 20, y: 20 }, { x: 40, y: 20 }, { x: 40, y: 40 }, { x: 20, y: 40 }]],
  bendLines: [
    { start: { x: 60, y: 0 }, end: { x: 60, y: 100 }, direction: 'up' },
    { start: { x: 120, y: 0 }, end: { x: 120, y: 100 }, direction: 'down' },
    { start: { x: 170, y: 0 }, end: { x: 170, y: 100 } },
  ],
};
const result: NestResult = { sheets: [{ placements: [{ partId: 'bracket', x: 50, y: 50, rotationDeg: 0 }] }], requested: 1, placed: 1, failureReason: null };
const options = { sheetWidth: 1250, sheetHeight: 2500, physicalSheetWidth: 1250, physicalSheetHeight: 2500 };

describe('DXF export layers', () => {
  const dxf = writeDXF(result, [bracket], 0, options);
  const layers = layerTable(dxf);

  it('draws every cut white and bends dashed ACAD_ISO03W100, up red and down yellow', () => {
    expect(layers.get(OUTER_LAYER_NAME)).toEqual({ color: 7, lineType: 'CONTINUOUS' });
    expect(layers.get(INTERIOR_LAYER_NAME)).toEqual({ color: 7, lineType: 'CONTINUOUS' });
    expect(layers.get(BEND_UP_LAYER_NAME)).toEqual({ color: 1, lineType: 'ACAD_ISO03W100' });
    expect(layers.get(BEND_DOWN_LAYER_NAME)).toEqual({ color: 2, lineType: 'ACAD_ISO03W100' });
  });

  it("declares ACAD_ISO03W100 as AutoCAD does: a 12 mm dash and an 18 mm space", () => {
    expect(dxf).toMatch(/LTYPE\r?\n\s*2\r?\nACAD_ISO03W100\r?\n[\s\S]*?40\r?\n30\.0\r?\n\s*49\r?\n12\.0\r?\n\s*49\r?\n-18\.0/);
  });

  it('puts each bend on the layer of its direction, an unmarked one as up', () => {
    expect(entityLayers(dxf, 'LINE').sort()).toEqual([BEND_DOWN_LAYER_NAME, BEND_UP_LAYER_NAME, BEND_UP_LAYER_NAME]);
  });

  it('draws the stock sheet on a visible grey SHEET layer', () => {
    expect(layers.get(SHEET_OUTLINE_LAYER_NAME)).toEqual({ color: 8, lineType: 'CONTINUOUS' });
    expect(entityLayers(dxf, 'POLYLINE')).toContain(SHEET_OUTLINE_LAYER_NAME);
  });

  it('round-trips: the bends keep their direction, and the sheet outline is not read as a part', () => {
    const parsed = parseDXF(dxf, 'nest-sheet-1.dxf');
    expect(parsed.parts).toHaveLength(1);
    const directions = (parsed.parts[0].bendLines ?? []).map((b) => b.direction ?? 'none').sort();
    expect(directions).toEqual(['down', 'up', 'up']);
  });
});

describe('bend direction on import', () => {
  function bendOnLayer(layer: string): string {
    const dxf = [
      '0', 'SECTION', '2', 'TABLES', '0', 'TABLE', '2', 'LAYER', '70', '2',
      '0', 'LAYER', '2', 'CUT', '70', '0', '62', '7', '6', 'CONTINUOUS',
      '0', 'LAYER', '2', layer, '70', '0', '62', '1', '6', 'CONTINUOUS',
      '0', 'ENDTAB', '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'POLYLINE', '8', 'CUT', '66', '1', '70', '1',
      ...[[0, 0], [100, 0], [100, 50], [0, 50]].flatMap(([x, y]) => ['0', 'VERTEX', '8', 'CUT', '10', String(x), '20', String(y)]),
      '0', 'SEQEND',
      '0', 'LINE', '8', layer, '10', '50', '20', '0', '11', '50', '21', '50',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\n');
    const bend = parseDXF(dxf, 'part.dxf').parts[0]?.bendLines?.[0];
    return bend ? (bend.direction ?? 'none') : 'no bend';
  }

  it.each([
    ['BEND-UP', 'up'],
    ['BEND_DOWN', 'down'],
    ['Bend Dn', 'down'],
    ['UP_BEND', 'up'],
    ['BENDUP', 'up'],
    ['BEND', 'none'],
    ['FOLD LINES', 'none'],
    ['BEND GROUP', 'none'],
  ])('reads %s as %s', (layer, expected) => {
    expect(bendOnLayer(layer)).toBe(expected);
  });
});

describe('SVG export bends', () => {
  it('colours up and down bends like the DXF, with the same dash pattern', () => {
    const svg = writeSVG(result, [bracket], 0, { sheetWidth: 1250, sheetHeight: 2500 });
    expect((svg.match(/class="bend-up"/g) ?? []).length).toBe(2);
    expect((svg.match(/class="bend-down"/g) ?? []).length).toBe(1);
    expect(svg).toContain('stroke-dasharray: 12,18');
  });
});

describe('SVG export remnant cuts', () => {
  const cuts = [
    { x1: 0, y1: 600, x2: 1250, y2: 600 },
    { x1: 700, y1: 0, x2: 700, y2: 600 },
  ];

  it('draws each remnant cut on its own layer, after the parts, as the DXF does', () => {
    const svg = writeSVG(result, [bracket], 0, { sheetWidth: 1250, sheetHeight: 2500, remnantCuts: cuts });
    const group = svg.slice(svg.indexOf('<g id="remnant-cuts">'));
    expect(svg).toContain('<g id="remnant-cuts">');
    expect((group.match(/class="remnant-cut"/g) ?? []).length).toBe(2);
    expect(group).toContain('x1="0" y1="600" x2="1250" y2="600"');
    expect(svg.indexOf('<g id="remnant-cuts">')).toBeGreaterThan(svg.indexOf('<g id="cut-outer">'));
  });

  it('leaves the layer out when the sheet has no remnant cuts', () => {
    expect(writeSVG(result, [bracket], 0, { sheetWidth: 1250, sheetHeight: 2500 })).not.toContain('class="remnant-cut"');
    expect(writeSVG(result, [bracket], 0, { sheetWidth: 1250, sheetHeight: 2500, remnantCuts: [] })).not.toContain('id="remnant-cuts"');
  });
});
