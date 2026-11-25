// Regression coverage for groupLoopsIntoParts' even-odd containment-depth
// rule, applied unconditionally (no hole-count cap) — the same rule every
// real nesting/CAM tool uses (Clipper's PolyTree, SVGnest/Deepnest's nesting
// tree): a closed loop fully nested inside another is cut, period, regardless
// of how many siblings it has or why it was drawn. Verified against the real
// file that used to defeat this (a decorative Bauhaus-collage DXF with 84
// untagged nested loops, one layer, no outer/interior signal) — it must
// resolve to exactly one part with those loops as real holes, not explode
// into 85 independent parts.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { parseDXF } from '@rapidtool/nest-core';

const FIXTURE = join(
  __dirname,
  '..',
  'fixtures',
  'Abstract Geometric Mosaic Bauhaus Pattern--Geometric-Bauhaus-Abstract-Pattern-Vector.dxf',
);

describe('groupLoopsIntoParts containment-depth rule', () => {
  it('resolves a densely-nested untagged container to one part with all nested loops as holes', () => {
    const content = readFileSync(FIXTURE, 'utf-8');
    const { parts, warnings } = parseDXF(content, 'bauhaus.dxf');
    expect(parts).toHaveLength(1);
    expect(parts[0].holes ?? []).toHaveLength(84);
    expect(warnings).toHaveLength(0);
  });

  it('leaves an unrelated file with few, cleanly-separated loops untouched', () => {
    const content = readFileSync(join(__dirname, '..', 'fixtures', 'Top_Plate_Sheet_Metal_Section_T_1.2mm.dxf'), 'utf-8');
    const { parts } = parseDXF(content, 'top_plate.dxf');
    expect(parts).toHaveLength(1);
    expect(parts[0].holes?.length).toBeGreaterThan(0);
  });
});
