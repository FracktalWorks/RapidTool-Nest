/**
 * DXF writer — writes one sheet of a NestResult back out as a DXF file,
 * preserving original part geometry (not re-tessellated/lossy — the
 * outline is written as-is, at its final rotated+translated position, not
 * re-fit into arcs).
 *
 * Each placement is reconstructed with the exact same transform the
 * algorithm and Viewport2D already use — `translate(rotate(outline,
 * rotationDeg), x, y)`, per the Placement contract documented in
 * `algorithms/nestBLF.ts`. This is deliberately the one and only place
 * that contract gets replayed a third time; if it's ever wrong, the
 * viewport and the export would already have disagreed first.
 *
 * Units: nest2d's own changelog (#12, "Fix output DXF units, now it is
 * mm") shipped exactly this bug in production — an exported file with no
 * `$INSUNITS` set, silently misinterpreted by downstream CAM/laser
 * software. Set explicitly here from day one rather than discovering it
 * the same way.
 */
import type { NestResult, Part, Polygon } from '../types';
import { rotate, translate } from '../geometry/polygon';

const INSUNITS_MILLIMETERS = 4;

function formatCoord(n: number): string {
  return n.toFixed(6);
}

function writeLwPolyline(lines: string[], outline: Polygon): void {
  lines.push('0', 'LWPOLYLINE');
  lines.push('8', '0'); // layer 0 — no layer scheme defined yet (docs/PRD.md doesn't call for one)
  lines.push('100', 'AcDbEntity');
  lines.push('100', 'AcDbPolyline');
  lines.push('90', String(outline.length));
  lines.push('70', '1'); // closed
  for (const p of outline) {
    lines.push('10', formatCoord(p.x));
    lines.push('20', formatCoord(p.y));
  }
}

export function writeDXF(result: NestResult, parts: Part[], sheetIndex: number): string {
  const sheet = result.sheets[sheetIndex];
  if (!sheet) {
    throw new Error(`writeDXF: sheet index ${sheetIndex} out of range (result has ${result.sheets.length} sheet(s))`);
  }

  const partsById = new Map(parts.map((p) => [p.id, p]));
  const lines: string[] = [];

  lines.push('0', 'SECTION', '2', 'HEADER');
  lines.push('9', '$ACADVER', '1', 'AC1015'); // AutoCAD 2000 — the version LWPOLYLINE became standard
  lines.push('9', '$INSUNITS', '70', String(INSUNITS_MILLIMETERS));
  lines.push('0', 'ENDSEC');

  lines.push('0', 'SECTION', '2', 'ENTITIES');
  for (const placement of sheet.placements) {
    const part = partsById.get(placement.partId);
    if (!part) continue; // defensive — every placement should reference a known part
    const outline = translate(rotate(part.outline, placement.rotationDeg), placement.x, placement.y);
    writeLwPolyline(lines, outline);
    // Holes ride along as their own closed LWPOLYLINE, transformed by the
    // exact same rotate+translate as the outer outline — this is standard
    // DXF practice for a part with internal cutouts (two-plus nested closed
    // polylines in the same file), which downstream CAM/laser software
    // already knows how to interpret.
    for (const hole of part.holes ?? []) {
      writeLwPolyline(lines, translate(rotate(hole, placement.rotationDeg), placement.x, placement.y));
    }
  }
  lines.push('0', 'ENDSEC');

  lines.push('0', 'EOF');

  return lines.join('\n');
}
