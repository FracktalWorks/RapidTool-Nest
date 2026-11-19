/**
 * Shared DXF-writing primitives — both the real cut-ready export
 * (`writer.ts`) and the remnant/offcut export (`remnant/remnant.ts`) write
 * a minimal DXF R12 (`AC1009`) file with the same HEADER section and
 * the same coordinate-formatting convention; this was duplicated (and had
 * drifted — one used 4 decimal places, the other 6) before being pulled
 * out here.
 */
import type { Point } from '../types';

export const INSUNITS_MILLIMETERS = 4;

/**
 * Six decimal places — far finer than any real cutting tolerance, but
 * cheap, and keeps every DXF export in this package at one consistent
 * precision rather than each writer picking its own.
 */
export function formatCoord(n: number): string {
  return n.toFixed(6);
}

/**
 * `$ACADVER`/`$INSUNITS` HEADER section — DXF R12 (`AC1009`), explicit
 * millimetres (nest2d's own changelog shipped a bug from leaving units unset
 * — see `writer.ts`'s file header). Deliberately R12, not R2000+: a declared
 * R2000 (`AC1015`) file needs a full handle/object-database (entity handles,
 * `BLOCKS`, `OBJECTS`, `BLOCK_RECORD`) — a prior version of this writer
 * omitted all of that while still claiming AC1015, a self-inconsistent file
 * that lenient readers (including `ezdxf`'s recovery mode) silently patched
 * but real AutoCAD-family import filters correctly refused. R12 predates
 * that model entirely, so `writePolylineR12` (below) needs none of it — and
 * R12 is the de facto standard CNC/laser/plasma shop software targets.
 */
export function writeDxfHeader(lines: string[]): void {
  lines.push('0', 'SECTION', '2', 'HEADER');
  lines.push('9', '$ACADVER', '1', 'AC1009');
  lines.push('9', '$INSUNITS', '70', String(INSUNITS_MILLIMETERS));
  lines.push('0', 'ENDSEC');
}

/**
 * Writes a 2D polyline using the classic R12 POLYLINE/VERTEX/SEQEND entity
 * triad — not the newer LWPOLYLINE entity, which is an R14+/R2000-era
 * shorthand that only makes sense inside a full handle-based object database
 * (every entity carrying a unique handle, plus BLOCKS/OBJECTS/BLOCK_RECORD
 * all present). See `writeDxfHeader`'s own comment for why this package
 * targets R12 instead. `points` need at least one vertex; an empty polyline
 * (0 vertices) is a caller bug, not handled specially here.
 */
export function writePolylineR12(lines: string[], points: readonly Point[], closed: boolean, layer: string): void {
  lines.push('0', 'POLYLINE');
  lines.push('8', layer);
  lines.push('66', '1'); // "vertices follow" — required in R12
  lines.push('70', closed ? '1' : '0');
  // Required placeholder position on the POLYLINE entity itself — real
  // vertex coordinates live entirely in the VERTEX sub-entities below.
  lines.push('10', '0.0');
  lines.push('20', '0.0');
  lines.push('30', '0.0');
  for (const p of points) {
    lines.push('0', 'VERTEX');
    lines.push('8', layer);
    lines.push('10', formatCoord(p.x));
    lines.push('20', formatCoord(p.y));
    lines.push('30', '0.0');
    // Spec-legal to omit (defaults to 0, a plain 2D vertex), but some
    // legacy importers treat a missing vertex flag as malformed — cheap
    // to make explicit.
    lines.push('70', '0');
  }
  lines.push('0', 'SEQEND');
  lines.push('8', layer);
}

/**
 * Joins a DXF writer's flat group-code/value line array into the final file
 * text. The DXF ASCII spec, and every AutoCAD-lineage file in practice, uses
 * CRLF line termination — a bare-LF export is still structurally valid group
 * code pairs, so a lenient/modern reader (including this package's own
 * `parseDXF`) opens it fine, but several real shop CAM/laser-cutter DXF
 * importers (this app's actual target audience, not just other CAD apps)
 * are far stricter about it and can fail to open, or silently misparse, an
 * LF-only file. Centralized here — both `writer.ts` and `remnant/remnant.ts`
 * must use it, not re-join with `'\n'` directly, for the same reason
 * `formatCoord`/`writeDxfHeader` are centralized: this exact kind of
 * per-writer drift is what caused this package's coordinate-precision bug
 * before it was pulled out here.
 */
export function joinDxfLines(lines: string[]): string {
  return lines.join('\r\n');
}
