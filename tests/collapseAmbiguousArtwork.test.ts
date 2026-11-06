// Regression coverage for parseDXF's collapseAmbiguousArtwork flag, against
// the real file that motivated it: a decorative Bauhaus-collage DXF with 84
// untagged nested loops (one layer, no outer/interior signal) that the
// default hole-bailout path correctly peels into 85 independent parts. The
// flag is opt-in only (see parser.ts's own comment on why: a legitimate
// perforated/mesh panel can share the same signature, so this must never be
// automatic) — verifies both states against real geometry, not synthetic.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { parseDXF } from '@rapidtool/nest-core';

const FIXTURE = join(
  __dirname,
  'fixtures',
  'Abstract Geometric Mosaic Bauhaus Pattern--Geometric-Bauhaus-Abstract-Pattern-Vector.dxf',
);

describe('parseDXF collapseAmbiguousArtwork flag', () => {
  it('defaults to today\'s safe bailout (independent parts) when omitted', () => {
    const content = readFileSync(FIXTURE, 'utf-8');
    const { parts, warnings } = parseDXF(content, 'bauhaus.dxf');
    expect(parts.length).toBe(85);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/independent part instead of a hole/);
  });

  it('collapses to one part with the interior discarded when explicitly enabled', () => {
    const content = readFileSync(FIXTURE, 'utf-8');
    const { parts, warnings } = parseDXF(content, 'bauhaus.dxf', undefined, true);
    expect(parts).toHaveLength(1);
    expect(parts[0].holes ?? []).toHaveLength(0);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/discarded as/);
    expect(warnings[0]).toMatch(/84 nested loops/);
  });

  it('leaves an unrelated, unambiguous file untouched by the flag either way', () => {
    const content = readFileSync(join(__dirname, 'fixtures', 'Top_Plate_Sheet_Metal_Section_T_1.2mm.dxf'), 'utf-8');
    const off = parseDXF(content, 'top_plate.dxf');
    const on = parseDXF(content, 'top_plate.dxf', undefined, true);
    expect(off.parts.length).toBe(on.parts.length);
    expect(off.parts[0].holes?.length).toBe(on.parts[0].holes?.length);
  });
});
