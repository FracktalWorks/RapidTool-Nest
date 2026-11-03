/**
 * Shared DXF-writing primitives — both the real cut-ready export
 * (`writer.ts`) and the remnant/offcut export (`remnant/remnant.ts`) write
 * a minimal AutoCAD 2000 (`AC1015`) file with the same HEADER section and
 * the same coordinate-formatting convention; this was duplicated (and had
 * drifted — one used 4 decimal places, the other 6) before being pulled
 * out here.
 */
export const INSUNITS_MILLIMETERS = 4;

/**
 * Six decimal places — far finer than any real cutting tolerance, but
 * cheap, and keeps every DXF export in this package at one consistent
 * precision rather than each writer picking its own.
 */
export function formatCoord(n: number): string {
  return n.toFixed(6);
}

/** `$ACADVER`/`$INSUNITS` HEADER section — AutoCAD 2000 (`AC1015`, the version LWPOLYLINE became standard), explicit millimetres (nest2d's own changelog shipped a bug from leaving this unset — see `writer.ts`'s file header for the full story). */
export function writeDxfHeader(lines: string[]): void {
  lines.push('0', 'SECTION', '2', 'HEADER');
  lines.push('9', '$ACADVER', '1', 'AC1015');
  lines.push('9', '$INSUNITS', '70', String(INSUNITS_MILLIMETERS));
  lines.push('0', 'ENDSEC');
}
