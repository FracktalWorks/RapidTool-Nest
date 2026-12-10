// Regression coverage for the RTK_SOURCE_OUTER/RTK_SOURCE_INTERIOR layers
// (packages/nest-core/src/dxf/writer.ts): reimporting our own DXF export
// must stay lossless no matter what the ready-to-cut layers look like,
// since holding tabs and common-line cutting both deliberately break that
// boundary (open gaps, segments moved off to their own layer).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { parseDXF, nestBLF, writeDXF, inspectDXFLayers, calculateSheetRemnant, REMNANT_CUT_LAYER_NAME, type Part } from '@rapidtool/nest-core';

const FIXTURE = join(__dirname, '..', 'fixtures', 'Top_Plate_Sheet_Metal_Section_T_1.2mm.dxf');

function loadQuantifiedParts(): Part[] {
  const content = readFileSync(FIXTURE, 'utf-8');
  const { parts } = parseDXF(content, 'top_plate.dxf');
  return parts.map((p) => ({ ...p, quantity: 2, rotationAllowed: 'free' as const }));
}

describe('RTK_SOURCE_* lossless round-trip layers', () => {
  it('round-trips cleanly with holding tabs enabled, where the ready-to-cut layer alone cannot', () => {
    const parts = loadQuantifiedParts();
    const expectedHoleCount = (parts[0].holes ?? []).length;
    const result = nestBLF(parts, { width: 1219, height: 2438, spacing: 3, borderGap: 5, sheetCount: 1 });
    const dxf = writeDXF(result, parts, 0, {
      tabConfig: { enabled: true, tabCount: 4, tabWidthMM: 3 },
      commonLineCutting: false,
    });

    const reparsed = parseDXF(dxf, 'nest-sheet.dxf');
    expect(reparsed.warnings).toHaveLength(0);
    expect(reparsed.parts).toHaveLength(result.sheets[0].placements.length);
    for (const p of reparsed.parts) {
      expect((p.holes ?? []).length).toBe(expectedHoleCount);
    }
  });

  it('writes the remnant cuts on their own layer after every part, and re-imports only the parts', () => {
    const parts = loadQuantifiedParts();
    const sheet = { width: 1219, height: 2438, spacing: 3, borderGap: 5, sheetCount: 1 };
    const result = nestBLF(parts, sheet);
    const byId = new Map(parts.map((p) => [p.id, p.outline]));
    const remnant = calculateSheetRemnant(result.sheets[0], 0, sheet, (id) => byId.get(id), 0)!;
    expect(remnant.cuts.length).toBeGreaterThan(0);
    const dxf = writeDXF(result, parts, 0, { sheetWidth: sheet.width, sheetHeight: sheet.height, remnantCuts: remnant.cuts });

    const lines = dxf.split(/\r?\n/);
    const layerOf = lines.flatMap((line, i) => (line.trim() === '8' ? [lines[i + 1].trim()] : []));
    expect(layerOf.filter((l) => l === REMNANT_CUT_LAYER_NAME).length).toBeGreaterThanOrEqual(remnant.cuts.length);
    // Cut last: no part entity follows the first remnant cut.
    const firstCut = layerOf.indexOf(REMNANT_CUT_LAYER_NAME);
    expect(layerOf.slice(firstCut).every((l) => l === REMNANT_CUT_LAYER_NAME)).toBe(true);

    const reparsed = parseDXF(dxf, 'nest-sheet.dxf');
    expect(reparsed.warnings).toHaveLength(0);
    expect(reparsed.parts).toHaveLength(result.sheets[0].placements.length);
  });

  it('parses a genuine third-party DXF (no reserved layers) via the normal reconstruction path, unaffected', () => {
    // The raw shop fixture itself — never touched by writeDXF, so it carries
    // none of the reserved RTK_SOURCE_* layers. Must still resolve correctly
    // via plain layer-tag + containment reconstruction, same as every other
    // real-file test in this suite.
    const content = readFileSync(FIXTURE, 'utf-8');
    const { parts, warnings } = parseDXF(content, 'top_plate.dxf');
    expect(warnings).toHaveLength(0);
    expect(parts).toHaveLength(1);
    expect((parts[0].holes ?? []).length).toBeGreaterThan(0);
  });

  it('round-trips cleanly with common-line cutting enabled at zero spacing', () => {
    const parts = loadQuantifiedParts();
    const result = nestBLF(parts, { width: 1219, height: 2438, spacing: 0, borderGap: 5, sheetCount: 1 });
    const dxf = writeDXF(result, parts, 0, {
      tabConfig: { enabled: false, tabCount: 4, tabWidthMM: 3 },
      commonLineCutting: true,
    });

    const reparsed = parseDXF(dxf, 'nest-sheet.dxf');
    expect(reparsed.warnings).toHaveLength(0);
    expect(reparsed.parts).toHaveLength(result.sheets[0].placements.length);
  });

  it('excludes the reserved source layers from the Import step layer-mapping list', () => {
    const content = readFileSync(FIXTURE, 'utf-8');
    const { parts } = parseDXF(content, 'top_plate.dxf');
    const fullParts = parts.map((p) => ({ ...p, quantity: 1, rotationAllowed: 'free' as const }));
    const result = nestBLF(fullParts, { width: 1219, height: 2438, spacing: 3, borderGap: 5, sheetCount: 1 });
    const dxf = writeDXF(result, fullParts, 0, {});

    const layers = inspectDXFLayers(dxf);
    const names = layers.map((l) => l.name.toLowerCase());
    expect(names).not.toContain('rtk_source_outer');
    expect(names).not.toContain('rtk_source_interior');
  });
});
