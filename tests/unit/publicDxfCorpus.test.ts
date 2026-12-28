// Regression suite over public DXF files from different CAD exporters
// (tests/fixtures/public-dxf/README.md lists each file's source, licence,
// exporter and what it exercises). Every file must give exactly the parts,
// holes and bend lines checked against a drawing of it, and every warning
// it gives must be one of the kinds listed for it: a change that finds a
// part fewer, splits one, or adds or drops a warning fails here.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { parseDXF } from '@rapidtool/nest-core';
import type { Polygon } from '@rapidtool/nest-core';

const ROOT = join(__dirname, '..', 'fixtures', 'public-dxf');

interface Case {
  file: string;
  parts: number;
  holes: number;
  bends?: number;
  /** Warning kinds (see `warningKind`) and how many of each. */
  warnings: Record<string, number>;
  /** Text one of the warnings must contain. */
  mentions?: string[];
}

const CASES: Case[] = [
  // AutoCAD 2017 (AC1027, inches) with a model-space "Title Block" frame round every drawing.
  { file: 'jscad/2Dcircles.dxf', parts: 3, holes: 0, warnings: {} },
  { file: 'jscad/2Dellipses.dxf', parts: 2, holes: 1, warnings: {} },
  { file: 'jscad/2Dpolylines.dxf', parts: 1, holes: 0, warnings: { 'open-contour': 1 } },
  { file: 'jscad/2Dmlines.dxf', parts: 0, holes: 0, warnings: { 'unsupported:MLINE': 1, 'annotation-layers': 1 }, mentions: ['Skipped 2 MLINE entities', '"Title Block"'] },
  { file: 'jscad/3Dboxes.dxf', parts: 0, holes: 0, warnings: { 'unsupported:3DSOLID': 1 } },
  { file: 'jscad/emptyR12.dxf', parts: 0, holes: 0, warnings: { 'annotation-layers': 1 } },
  // Blocks: squares inscribed in circles, inserted four times.
  { file: 'jscad/CustomBlocks.dxf', parts: 4, holes: 4, warnings: {} },
  // LibreCAD (libdxfrw 0.5.10), centimetres.
  { file: 'jscad/no_layouts.dxf', parts: 1, holes: 1, warnings: {} },
  // AutoCAD R13 (AC1012), no units; three open 3-sided outlines and overlapping rectangles.
  { file: 'jscad/small_r13.dxf', parts: 4, holes: 0, warnings: { 'open-contour': 3, crossing: 1 } },
  { file: 'jscad/square10x10.dxf', parts: 1, holes: 0, warnings: {} },
  // AutoCAD 2018 (AC1032), inches: an aluminium profile section with hatches and bend-like centre lines.
  { file: 'dxf/alu-profile.dxf', parts: 4, holes: 3, bends: 2, warnings: { crossing: 1 } },
  // LibreCAD (libdxfrw 0.6.3) arrays (MINSERT).
  { file: 'dxf/array-rotated.dxf', parts: 6, holes: 0, warnings: {} },
  { file: 'dxf/arrayed-holes.dxf', parts: 1, holes: 14, warnings: {} },
  { file: 'dxf/ellipticalarcs.dxf', parts: 1, holes: 0, warnings: { 'open-contour': 8 } },
  // QCAD (dxflib 3.12).
  { file: 'dxf/closedlwpolylinebug.dxf', parts: 1, holes: 0, warnings: {} },
  // Spline outlines (AC1018, AC1014).
  { file: 'dxf/issue27a.dxf', parts: 1, holes: 0, warnings: {} },
  { file: 'dxf/issue53.dxf', parts: 1, holes: 15, warnings: {} },
  { file: 'dxf/squircle2.dxf', parts: 1, holes: 0, warnings: {} },
  // No header: a finger-jointed box.
  { file: 'dxf/issue29.dxf', parts: 11, holes: 18, warnings: {} },
  // ArchiCAD: screw circles straddling the panel edge.
  { file: 'dxf/issue39.dxf', parts: 13, holes: 2, warnings: { crossing: 1 }, mentions: ['10 closed contour(s) cross'] },
  // AutoCAD R12 (AC1009) panel with dimensions and an INSERT.
  { file: 'dxf/issue42.dxf', parts: 1, holes: 14, warnings: {} },
  // OpenSCAD: thin-walled rings, each outline with a second loop 0.05 mm inside.
  { file: 'dxf/openscad_export.dxf', parts: 5, holes: 5, warnings: {} },
  { file: 'dxf/polyfacemesh.dxf', parts: 1, holes: 1, warnings: {} },
  // The circle is on a paper-space layout: only the model-space square is a part.
  // A section profile drawn only as one hatch (67 line edges and an arc): no outline of its own.
  { file: 'dxf/testHatch.dxf', parts: 1, holes: 0, warnings: { 'hatch-outlines': 1, 'units-unstated': 1 } },
  { file: 'dxf/testModelPaperSpace.dxf', parts: 1, holes: 0, warnings: { 'paper-space': 1 }, mentions: ['Left out 1 entity'] },
  { file: 'dxf-parser/arcs-as-splines.dxf', parts: 2, holes: 0, warnings: { 'open-contour': 1 } },
  { file: 'dxf-parser/polylines.dxf', parts: 8, holes: 4, warnings: {} },
  // Viewport frames drawn in paper space; the two model-space polylines are open.
  { file: 'ezdxf/VP4.dxf', parts: 0, holes: 0, warnings: { 'open-contour': 2, 'paper-space': 1 }, mentions: ['Left out 16 entities'] },
  { file: 'ezdxf/hatch_issues.dxf', parts: 4, holes: 4, warnings: {} },
  // Two fill-only regions meeting along an arc, with clockwise arc edges stored by mirrored angles.
  { file: 'ezdxf/clockwise_arcs_hatch.dxf', parts: 2, holes: 0, warnings: { 'hatch-outlines': 1 } },
  // Fills over drawn outlines with an ellipse edge and a spline edge (whose fit data loses the next lines' starts in the dxf package).
  { file: 'ezdxf/hatches_2.dxf', parts: 2, holes: 0, warnings: {} },
  // A fill with a box round its text: the box adds no hole (the one hole is the drawn island).
  { file: 'ezdxf/hatch_text_box_in_fill.dxf', parts: 1, holes: 1, warnings: {} },
  // Fills over squares, in blocks inserted scaled and turned, and seven squares drawn only as fills.
  { file: 'ezdxf/transform_hatch_pattern.dxf', parts: 19, holes: 0, warnings: { 'hatch-outlines': 1 } },
  // BricsCAD: arrays of arrow blocks (open lines) in six frames.
  { file: 'ezdxf/insert_bricscad_level_1.dxf', parts: 6, holes: 0, warnings: { 'open-contour': 10, 'more-open-contours': 1 } },
  // AutoCAD 2018: an empty polyface mesh made the whole file fail to import.
  {
    file: 'ezdxf/uncommon.dxf',
    parts: 7,
    holes: 1,
    warnings: { 'unsupported:MESH+3DSOLID+SOLID': 1, unreadable: 1, 'open-contour': 10, 'more-open-contours': 1 },
    mentions: ['1 polyface mesh entity couldn'],
  },
  { file: 'three-dxf/demo.dxf', parts: 5, holes: 0, warnings: { 'unsupported:SOLID': 1, 'open-contour': 10, 'more-open-contours': 1 } },
];

/** A short, stable name for each kind of warning `parseDXF` gives. */
function warningKind(w: string): string {
  const skipped = /^Skipped ((?:\d+ [A-Za-z0-9_ ]+?, )*\d+ [A-Za-z0-9_ ]+?) entit/.exec(w);
  if (skipped) return 'unsupported:' + skipped[1].split(', ').map((s) => s.replace(/^\d+ /, '')).join('+');
  if (/couldn't be read/.test(w)) return 'unreadable';
  if (/had coordinates that aren't numbers/.test(w)) return 'non-numeric';
  if (/missing (a value|values) needed to draw/.test(w)) return 'missing-values';
  if (/had coordinates too large to draw/.test(w)) return 'too-large';
  if (/^Open contour/.test(w)) return 'open-contour';
  if (/^…and \d+ more open contour/.test(w)) return 'more-open-contours';
  if (/^Closed \d+ gap/.test(w)) return 'gaps-closed';
  if (/^Read \d+ outlines? from (a )?HATCH fills?:/.test(w)) return 'hatch-outlines';
  if (/duplicate outline/.test(w)) return 'duplicate-outlines';
  if (/lying along an outline/.test(w)) return 'overlapping-lines';
  if (/degenerate loop/.test(w)) return 'degenerate';
  if (/had no enclosing outer boundary/.test(w)) return 'orphan-hole';
  if (/cross another contour/.test(w)) return 'crossing';
  if (/doesn’t state its units/.test(w)) return 'units-unstated';
  if (/under 1mm across/.test(w)) return 'tiny';
  if (/paper-space layout/.test(w)) return 'paper-space';
  if (/as drawing annotation/.test(w)) return 'annotation-layers';
  if (/the file doesn't define/.test(w)) return 'missing-block';
  if (/nested more than/.test(w)) return 'too-deep';
  return `other:${w.slice(0, 40)}`;
}

function countKinds(warnings: string[]): Record<string, number> {
  const kinds: Record<string, number> = {};
  for (const w of warnings) kinds[warningKind(w)] = (kinds[warningKind(w)] ?? 0) + 1;
  return kinds;
}

function signedArea(poly: Polygon): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
}

function expectSound(poly: Polygon, where: string): void {
  expect(poly.length, `${where}: at least 3 points`).toBeGreaterThanOrEqual(3);
  expect(poly.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)), `${where}: finite coordinates`).toBe(true);
  expect(Math.abs(signedArea(poly)), `${where}: non-zero area`).toBeGreaterThan(0);
}

describe('public DXF corpus', () => {
  it.each(CASES)('$file', ({ file, parts, holes, bends = 0, warnings, mentions = [] }) => {
    const result = parseDXF(readFileSync(join(ROOT, file), 'utf8'), file);
    expect(result.parts).toHaveLength(parts);
    expect(result.parts.reduce((n, p) => n + (p.holes?.length ?? 0), 0)).toBe(holes);
    expect(result.parts.reduce((n, p) => n + (p.bendLines?.length ?? 0), 0)).toBe(bends);
    expect(countKinds(result.warnings)).toEqual(warnings);
    for (const text of mentions) expect(result.warnings.some((w) => w.includes(text)), `a warning mentions "${text}"`).toBe(true);
    result.parts.forEach((p, i) => {
      expectSound(p.outline, `part ${i}`);
      (p.holes ?? []).forEach((h, j) => expectSound(h, `part ${i} hole ${j}`));
    });
    // An empty import must always say why.
    if (parts === 0) expect(result.warnings.length).toBeGreaterThan(0);
  });

  it('has an expectation for every file, and a licence for every source', () => {
    const sources = readdirSync(ROOT, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
    const files = sources.flatMap((dir) => readdirSync(join(ROOT, dir)).filter((f) => f.toLowerCase().endsWith('.dxf')).map((f) => `${dir}/${f}`));
    expect(files.sort()).toEqual(CASES.map((c) => c.file).sort());
    for (const dir of sources) expect(existsSync(join(ROOT, dir, 'LICENSE')), `${dir}/LICENSE`).toBe(true);
    expect(files.length).toBeGreaterThanOrEqual(20);
  });
});
