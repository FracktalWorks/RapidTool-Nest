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
 * Holes and bend lines both rotate about the *outline's* centroid, not
 * their own — `rotate()` derives its pivot from whatever points it's given,
 * so rotating either standalone would pivot it around its own (usually
 * off-center) centroid instead of the part's actual rotation center,
 * landing it far from where the part's own rotation actually puts it.
 * `rotateAbout` with an explicit shared pivot is what keeps them in
 * lockstep with the outline. This was a real, previously-shipped bug for
 * holes specifically — caught while wiring up bend lines, which needed the
 * same fix, and fixed for both rather than leaving the pre-existing one in
 * place now that it was found.
 *
 * Units: nest2d's own changelog (#12, "Fix output DXF units, now it is
 * mm") shipped exactly this bug in production — an exported file with no
 * `$INSUNITS` set, silently misinterpreted by downstream CAM/laser
 * software. Set explicitly here from day one rather than discovering it
 * the same way.
 *
 * Bend lines are written as their own LINE entity on a "BEND" layer with a
 * DASHED linetype — the same two-signal convention (layer name + linetype)
 * `dxf/parser.ts` reads back on import, so a round-tripped file still
 * recognizes its own bend lines instead of misreading them as stray cut
 * geometry. The HEADER/TABLES sections declare that layer once, up front,
 * regardless of whether any placement on this specific sheet actually has
 * a bend line — simpler than conditionally emitting it, and an unused
 * layer table entry is harmless.
 */
import type { NestResult, Part, Point, Polygon } from '../types';
import { applyTabs, centroid, rotateAbout, translate } from '../geometry/polygon';
import { findSheetCommonCuts, type CommonCutSegment } from '../common-cut/commonCut';
import { decomposePolygonOuterSegments } from '../common-cut/commonCutWriter';
import { formatCoord, joinDxfLines, writeDxfHeader } from './dxfCommon';

const BEND_LAYER_NAME = 'BEND';
export const COMMON_CUT_LAYER_NAME = 'COMMON_CUT';
export const OUTER_LAYER_NAME = 'OUTER_PROFILES';
export const INTERIOR_LAYER_NAME = 'INTERIOR_PROFILES';

/**
 * A lossless, untouched copy of every part's outline/holes, written
 * alongside (never instead of) the ready-to-cut OUTER_PROFILES/
 * INTERIOR_PROFILES geometry above, so `parser.ts` never has to reconstruct
 * parts from a boundary tabs/common-line-cutting just finished deliberately
 * damaging — see that file's header comment for the read side.
 *
 * Marked invisible three different standard ways at once — frozen (70 bit
 * 1), do-not-plot (290=0), and the pre-290, pre-frozen "layer off" signal
 * (negative color, § below) — because this relies on the same trust
 * assumption the BEND layer already does (that the target CAM/laser
 * software actually honors DXF layer state instead of blindly tracing every
 * entity in the file): BEND is meant to be scored or ignored, never cut,
 * and depends on exactly this. Confirm your CAM/laser software respects
 * layer visibility before relying on tabs or common-line cutting.
 */
export const SOURCE_OUTER_LAYER_NAME = 'RTK_SOURCE_OUTER';
export const SOURCE_INTERIOR_LAYER_NAME = 'RTK_SOURCE_INTERIOR';
/** Single source of truth for "is this one of our own round-trip bookkeeping layers" — read side (`parser.ts`) and layer-list UI filtering both key off this instead of repeating the two names. */
export const RESERVED_SOURCE_LAYER_NAMES: readonly string[] = [SOURCE_OUTER_LAYER_NAME, SOURCE_INTERIOR_LAYER_NAME];

/** Defaults matching common shop practice for a small-to-medium light-gauge part; adjustable later, not yet exposed per-part. */
export const DEFAULT_TAB_COUNT = 4;
export const DEFAULT_TAB_WIDTH_MM = 3;

export interface TabConfig {
  enabled: boolean;
  tabCount: number;
  tabWidthMM: number;
}

export interface DxfWriterOptions {
  tabConfig?: TabConfig;
  commonLineCutting?: boolean;
}

function writeLwPolyline(lines: string[], outline: readonly Point[], closed: boolean, layer = OUTER_LAYER_NAME): void {
  lines.push('0', 'LWPOLYLINE');
  lines.push('8', layer);
  lines.push('100', 'AcDbEntity');
  lines.push('100', 'AcDbPolyline');
  lines.push('90', String(outline.length));
  lines.push('70', closed ? '1' : '0');
  for (const p of outline) {
    lines.push('10', formatCoord(p.x));
    lines.push('20', formatCoord(p.y));
  }
}

/**
 * Writes an outline as one closed LWPOLYLINE, or — when `tabConfig.enabled`
 * — as several open LWPOLYLINEs with a gap left at each tab position.
 */
function writeOutlineWithTabs(lines: string[], outline: Polygon, tabConfig: TabConfig | undefined, layer = OUTER_LAYER_NAME): void {
  if (!tabConfig?.enabled) {
    writeLwPolyline(lines, outline, true, layer);
    return;
  }
  const segments = applyTabs(outline, tabConfig.tabCount, tabConfig.tabWidthMM);
  if (segments.length === 1 && segments[0] === outline) {
    writeLwPolyline(lines, outline, true, layer);
    return;
  }
  for (const segment of segments) writeLwPolyline(lines, segment, false, layer);
}

function writeBendLine(lines: string[], start: Point, end: Point): void {
  lines.push('0', 'LINE');
  lines.push('8', BEND_LAYER_NAME);
  lines.push('10', formatCoord(start.x));
  lines.push('20', formatCoord(start.y));
  lines.push('11', formatCoord(end.x));
  lines.push('21', formatCoord(end.y));
}

function writeCommonCutLine(lines: string[], start: Point, end: Point): void {
  lines.push('0', 'LINE');
  lines.push('8', COMMON_CUT_LAYER_NAME);
  lines.push('10', formatCoord(start.x));
  lines.push('20', formatCoord(start.y));
  lines.push('11', formatCoord(end.x));
  lines.push('21', formatCoord(end.y));
}

export function writeDXF(
  result: NestResult,
  parts: Part[],
  sheetIndex: number,
  options: DxfWriterOptions = {},
): string {
  const sheet = result.sheets[sheetIndex];
  if (!sheet) {
    throw new Error(`writeDXF: sheet index ${sheetIndex} out of range (result has ${result.sheets.length} sheet(s))`);
  }

  const { tabConfig, commonLineCutting = false } = options;

  const partsById = new Map(parts.map((p) => [p.id, p]));
  const lines: string[] = [];

  writeDxfHeader(lines);

  lines.push('0', 'SECTION', '2', 'TABLES');
  // LTYPE table — LAYER entries below reference "DASHED" and "CONTINUOUS" by
  // name, but strict DXF readers require a linetype to be formally declared
  // here before anything can reference it; lenient ones tolerate the
  // omission, which is how this went unnoticed until now.
  lines.push('0', 'TABLE', '2', 'LTYPE', '70', '2');
  lines.push('0', 'LTYPE', '2', 'CONTINUOUS', '70', '0', '3', 'Solid line', '72', '65', '73', '0', '40', '0.0');
  lines.push('0', 'LTYPE', '2', 'DASHED', '70', '0', '3', 'Dashed line', '72', '65', '73', '2', '40', '0.75', '49', '0.5', '49', '-0.25');
  lines.push('0', 'ENDTAB');
  lines.push('0', 'TABLE', '2', 'LAYER', '70', '6');
  lines.push('0', 'LAYER', '2', OUTER_LAYER_NAME, '70', '0', '62', '7', '6', 'CONTINUOUS');
  lines.push('0', 'LAYER', '2', INTERIOR_LAYER_NAME, '70', '0', '62', '1', '6', 'CONTINUOUS');
  lines.push('0', 'LAYER', '2', BEND_LAYER_NAME, '70', '0', '62', '2', '6', 'DASHED');
  lines.push('0', 'LAYER', '2', COMMON_CUT_LAYER_NAME, '70', '0', '62', '4', '6', 'CONTINUOUS'); // Color 4 = Cyan
  // Three independent "don't show or cut this" signals stacked on purpose —
  // frozen ('70' bit 1), do-not-plot ('290'=0), and negative color (the
  // original pre-'290' "layer off" convention, predating both) — so a reader
  // only honoring the oldest of the three still gets it right.
  lines.push('0', 'LAYER', '2', SOURCE_OUTER_LAYER_NAME, '70', '1', '62', '-8', '6', 'CONTINUOUS', '290', '0');
  lines.push('0', 'LAYER', '2', SOURCE_INTERIOR_LAYER_NAME, '70', '1', '62', '-8', '6', 'CONTINUOUS', '290', '0');
  lines.push('0', 'ENDTAB');
  lines.push('0', 'ENDSEC');

  lines.push('0', 'SECTION', '2', 'ENTITIES');

  // Detect common lines if enabled
  const commonCutResult = commonLineCutting
    ? findSheetCommonCuts(sheet, sheetIndex, (id) => partsById.get(id)?.outline)
    : null;

  const hasCommonCuts = commonCutResult && commonCutResult.commonSegments.length > 0;

  // Emit shared common cut lines once on COMMON_CUT layer
  if (hasCommonCuts) {
    for (const seg of commonCutResult.commonSegments) {
      writeCommonCutLine(lines, seg.start, seg.end);
    }
  }

  // Per-placement subset of common-cut segments — a part that doesn't itself
  // share an edge with a neighbor must keep its holding tabs; gating this on
  // whether *the sheet* has any common cuts anywhere (rather than whether
  // *this part* does) silently strips tabs from every other part too.
  const segmentsByPlacement = new Map<number, CommonCutSegment[]>();
  if (hasCommonCuts) {
    for (const seg of commonCutResult.commonSegments) {
      for (const idx of [seg.placementAIndex, seg.placementBIndex]) {
        const list = segmentsByPlacement.get(idx);
        if (list) list.push(seg);
        else segmentsByPlacement.set(idx, [seg]);
      }
    }
  }

  for (let i = 0; i < sheet.placements.length; i++) {
    const placement = sheet.placements[i];
    const part = partsById.get(placement.partId);
    if (!part) continue; // defensive — every placement should reference a known part
    const pivot = centroid(part.outline);
    const outline = translate(rotateAbout(part.outline, placement.rotationDeg, pivot), placement.x, placement.y);

    const mySegments = segmentsByPlacement.get(i);
    if (mySegments && mySegments.length > 0) {
      // This part shares an edge with a neighbor — decompose and emit only its non-shared boundary,
      // stitched into the fewest open polylines (one per real gap, not one per polygon edge).
      const outerPolylines = decomposePolygonOuterSegments(outline, mySegments);
      for (const polyline of outerPolylines) {
        if (polyline.length < 2) continue;
        writeLwPolyline(lines, polyline, false, OUTER_LAYER_NAME);
      }
    } else {
      writeOutlineWithTabs(lines, outline, tabConfig, OUTER_LAYER_NAME);
    }
    // Untouched copy of this placement's outline, regardless of tabs/common-cut above — see this
    // module's SOURCE_OUTER_LAYER_NAME comment.
    writeLwPolyline(lines, outline, true, SOURCE_OUTER_LAYER_NAME);

    // Holes ride along as their own closed LWPOLYLINE (never tabbed or common-cut) on INTERIOR_PROFILES layer
    for (const hole of part.holes ?? []) {
      const placedHole = translate(rotateAbout(hole, placement.rotationDeg, pivot), placement.x, placement.y);
      writeLwPolyline(lines, placedHole, true, INTERIOR_LAYER_NAME);
      writeLwPolyline(lines, placedHole, true, SOURCE_INTERIOR_LAYER_NAME);
    }
    for (const bendLine of part.bendLines ?? []) {
      const [rotatedStart, rotatedEnd] = rotateAbout([bendLine.start, bendLine.end], placement.rotationDeg, pivot);
      const [start, end] = translate([rotatedStart, rotatedEnd], placement.x, placement.y);
      writeBendLine(lines, start, end);
    }
  }
  lines.push('0', 'ENDSEC');

  lines.push('0', 'EOF');

  return joinDxfLines(lines);
}
