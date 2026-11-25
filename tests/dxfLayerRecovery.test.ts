// Regression coverage for three parser failures found on real shop files
// (10 sheet-metal DXFs exploding into 62 "parts"): entity layers the file's
// LAYER table never declares being discarded, BEND_EXTENT face rectangles
// read as cut geometry, and OUTER_PROFILES-tagged contours inside solid
// material resolved as independent parts. Synthetic files only — the real
// ones are a customer's own drawings — built to reproduce each mechanism.
import { describe, it, expect } from 'vitest';
import { parseDXF, inspectDXFLayers } from '@rapidtool/nest-core';

type Pt = [number, number];

function lwpolyline(layer: string, pts: Pt[]): string {
  const coords = pts.map(([x, y]) => `10\n${x}\n20\n${y}`).join('\n');
  return `0\nLWPOLYLINE\n8\n${layer}\n90\n${pts.length}\n70\n1\n${coords}`;
}

function circle(layer: string, [x, y]: Pt, r: number): string {
  return `0\nCIRCLE\n8\n${layer}\n10\n${x}\n20\n${y}\n40\n${r}`;
}

function line(layer: string, [x1, y1]: Pt, [x2, y2]: Pt): string {
  return `0\nLINE\n8\n${layer}\n10\n${x1}\n20\n${y1}\n11\n${x2}\n21\n${y2}`;
}

function rect(x0: number, y0: number, x1: number, y1: number): Pt[] {
  return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
}

function dxf(declaredLayers: string[], entities: string[]): string {
  const layerEntries = declaredLayers.map((name) => `0\nLAYER\n2\n${name}\n70\n0\n62\n7\n6\nCONTINUOUS`).join('\n');
  return [
    '0\nSECTION\n2\nTABLES\n0\nTABLE\n2\nLAYER',
    layerEntries,
    '0\nENDTAB\n0\nENDSEC',
    '0\nSECTION\n2\nENTITIES',
    ...entities,
    '0\nENDSEC\n0\nEOF\n',
  ].join('\n');
}

// A 400x200 chassis: one face-region BEND_EXTENT rectangle, a mounting hole
// inside that face, a slot contour exported on OUTER_PROFILES inside the
// solid, and one real bend line.
const CHASSIS_ENTITIES = [
  lwpolyline('OUTER_PROFILES', rect(0, 0, 400, 200)),
  lwpolyline('BEND_EXTENT', rect(10, 20, 390, 180)),
  circle('INTERIOR_PROFILES', [100, 100], 5),
  lwpolyline('OUTER_PROFILES', rect(200, 90, 220, 100)),
  line('BEND', [10, 0], [10, 200]),
];

describe('DXF layer recovery and sheet-metal annotation layers', () => {
  it('recovers entity layers the LAYER table never declared (only "0" declared)', () => {
    const { parts, warnings } = parseDXF(dxf(['0'], CHASSIS_ENTITIES), 'undeclared.dxf');
    expect(parts).toHaveLength(1);
    expect(parts[0].holes ?? []).toHaveLength(2); // the mounting hole + the slot — NOT the BEND_EXTENT face
    expect(parts[0].bendLines ?? []).toHaveLength(1);
    expect(warnings).toHaveLength(0);
  });

  it('parses identically when every layer IS declared', () => {
    const declared = ['0', 'OUTER_PROFILES', 'INTERIOR_PROFILES', 'BEND', 'BEND_EXTENT'];
    const { parts, warnings } = parseDXF(dxf(declared, CHASSIS_ENTITIES), 'declared.dxf');
    expect(parts).toHaveLength(1);
    expect(parts[0].holes ?? []).toHaveLength(2);
    expect(parts[0].bendLines ?? []).toHaveLength(1);
    expect(warnings).toHaveLength(0);
  });

  it('reports the real layer names to the Layer Mapping UI, with BEND_EXTENT detected as ignore', () => {
    const layers = inspectDXFLayers(dxf(['0'], CHASSIS_ENTITIES));
    const byName = new Map(layers.map((l) => [l.name, l.detectedRole]));
    expect(byName.get('OUTER_PROFILES')).toBe('outer');
    expect(byName.get('INTERIOR_PROFILES')).toBe('interior');
    expect(byName.get('BEND')).toBe('bend');
    expect(byName.get('BEND_EXTENT')).toBe('ignore');
    expect(byName.has('0')).toBe(false);
  });

  it('honors an explicit user "outer" override even inside solid material', () => {
    const { parts } = parseDXF(dxf(['0'], CHASSIS_ENTITIES), 'override.dxf', { OUTER_PROFILES: 'outer' });
    // Chassis + the slot contour, which the user explicitly said is a part boundary.
    expect(parts).toHaveLength(2);
  });

  it('still keeps an outer-tagged part nested inside another part\'s real cutout as its own part', () => {
    const preNested = dxf(['0'], [
      lwpolyline('OUTER_PROFILES', rect(0, 0, 300, 300)),
      lwpolyline('INTERIOR_PROFILES', rect(100, 100, 200, 200)),
      lwpolyline('OUTER_PROFILES', rect(120, 120, 180, 180)),
    ]);
    const { parts, warnings } = parseDXF(preNested, 'prenested.dxf');
    expect(parts).toHaveLength(2);
    expect(warnings).toHaveLength(0);
  });

  it('gives a bend line to the part whose material it sits on, not a host whose hole it is in', () => {
    // A frame with a big window, a bracket pre-nested in that window carrying
    // the bend, and a frame bend that crosses one of the frame's own slots.
    const entities = [
      lwpolyline('OUTER_PROFILES', rect(0, 0, 400, 300)),
      lwpolyline('INTERIOR_PROFILES', rect(50, 50, 350, 250)),
      lwpolyline('INTERIOR_PROFILES', rect(15, 140, 35, 160)),
      lwpolyline('OUTER_PROFILES', rect(100, 100, 300, 200)),
      line('BEND', [200, 100], [200, 200]),
      line('BEND', [25, 0], [25, 300]),
    ];
    const { parts } = parseDXF(dxf(['0', 'OUTER_PROFILES', 'INTERIOR_PROFILES', 'BEND'], entities), 'pre-nested.dxf');
    expect(parts).toHaveLength(2);
    const frame = parts.find((p) => p.bbox.width === 400)!;
    const bracket = parts.find((p) => p.bbox.width === 200)!;
    expect(bracket.bendLines ?? []).toHaveLength(1);
    expect(frame.bendLines ?? []).toHaveLength(1);
    expect(frame.bendLines![0].start.x).toBe(25);
  });
});

