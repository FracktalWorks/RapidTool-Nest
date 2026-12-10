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
 * Colours and linetypes follow the shop convention (owner, 2026-12-10):
 * every cut — outer profile and inner cut — white; up bends red and down
 * bends yellow, both dashed ACAD_ISO03W100 (12 mm dash, 18 mm space), each on
 * its own layer, a bend with no marked direction written as up. Bend lines
 * are LINE entities on BEND_UP/BEND_DOWN, names `dxf/parser.ts` recognises
 * as bend layers and reads the direction from on import, so a round-tripped
 * file never misreads them as cut geometry. The sheet's outline
 * is drawn on a visible SHEET layer so CAD and CAM show the stock; it is a
 * reference, to be excluded from cutting like the bend layers. Every layer
 * is declared up front whether or not this sheet uses it.
 */
import type { NestResult, Part, Point, Polygon } from '../types';
import { applyTabs, centroid, rotateAbout, translate } from '../geometry/polygon';
import { findSheetCommonCuts, type CommonCutSegment } from '../common-cut/commonCut';
import { decomposePolygonOuterSegments } from '../common-cut/commonCutWriter';
import { formatCoord, joinDxfLines, writeDxfHeader, writePolylineR12 } from './dxfCommon';
import type { RemnantCut } from '../remnant/remnant';

export const BEND_UP_LAYER_NAME = 'BEND_UP';
export const BEND_DOWN_LAYER_NAME = 'BEND_DOWN';
/** The stock sheet's outline, visible, for reference — never cut. */
export const SHEET_OUTLINE_LAYER_NAME = 'SHEET';
export const COMMON_CUT_LAYER_NAME = 'COMMON_CUT';
export const OUTER_LAYER_NAME = 'OUTER_PROFILES';
export const INTERIOR_LAYER_NAME = 'INTERIOR_PROFILES';
/** The cuts that free a sheet's remnant pieces — written after every part, so the offcut comes away last. */
export const REMNANT_CUT_LAYER_NAME = 'REMNANT_CUT';

/**
 * A lossless, untouched copy of every part's outline/holes, written
 * alongside (never instead of) the ready-to-cut OUTER_PROFILES/
 * INTERIOR_PROFILES geometry above, so `parser.ts` never has to reconstruct
 * parts from a boundary tabs/common-line-cutting just finished deliberately
 * damaging — see that file's header comment for the read side.
 *
 * Marked invisible two different standard ways at once — frozen (70 bit 1)
 * and negative color (the R12-era "layer off" signal; do-not-plot, group
 * code 290, is an R2000+ field this R12 file doesn't declare and so doesn't
 * use) — because this relies on the same trust assumption the bend and SHEET
 * layers already do (that the target CAM/laser software honors DXF layers
 * instead of blindly tracing every entity in the file): those are meant to
 * be scored or ignored, never cut, and depend on exactly this.
 * Confirm your CAM/laser software respects layer visibility before relying
 * on tabs or common-line cutting.
 */
export const SOURCE_OUTER_LAYER_NAME = 'RTK_SOURCE_OUTER';
export const SOURCE_INTERIOR_LAYER_NAME = 'RTK_SOURCE_INTERIOR';
/**
 * A single rectangle at (0,0)-(sheetWidth,sheetHeight) — the sheet size this
 * export's placements were nested against. Lets re-importing this app's own export
 * restore the correct sheet dimensions automatically instead of leaving
 * Sheet Setup at whatever it was before the import. Invisible/frozen, same
 * convention as the two layers above.
 */
export const SHEET_BOUNDARY_LAYER_NAME = 'RTK_SHEET_BOUNDARY';
/**
 * A second rectangle, same convention, carrying the physical stock size.
 * Exports from versions that cropped the sheet after nesting wrote the crop
 * as `SHEET_BOUNDARY_LAYER_NAME` and the real stock here, so re-importing one
 * restores the stock; current exports write the same size to both.
 */
export const SHEET_BOUNDARY_PHYSICAL_LAYER_NAME = 'RTK_SHEET_BOUNDARY_PHYSICAL';
/** Single source of truth for "is this one of our own round-trip bookkeeping layers" — read side (`parser.ts`) and layer-list UI filtering both key off this instead of repeating the names. */
export const RESERVED_SOURCE_LAYER_NAMES: readonly string[] = [SOURCE_OUTER_LAYER_NAME, SOURCE_INTERIOR_LAYER_NAME, SHEET_BOUNDARY_LAYER_NAME, SHEET_BOUNDARY_PHYSICAL_LAYER_NAME];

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
  /** When both given, embeds the `RTK_SHEET_BOUNDARY` round-trip rectangle — see that constant's own comment. Omit either to skip it (e.g. existing tests that don't care about round-tripping sheet size). */
  sheetWidth?: number;
  sheetHeight?: number;
  /** When both given, embeds the `RTK_SHEET_BOUNDARY_PHYSICAL` round-trip rectangle — see that constant's own comment. */
  physicalSheetWidth?: number;
  physicalSheetHeight?: number;
  /** This sheet's remnant cuts (`calculateSheetRemnant`), for a machine that cuts the offcut free itself. */
  remnantCuts?: RemnantCut[];
}

/**
 * Writes an outline as one closed polyline, or — when `tabConfig.enabled`
 * — as several open polylines with a gap left at each tab position.
 */
function writeOutlineWithTabs(lines: string[], outline: Polygon, tabConfig: TabConfig | undefined, layer = OUTER_LAYER_NAME): void {
  if (!tabConfig?.enabled) {
    writePolylineR12(lines, outline, true, layer);
    return;
  }
  const segments = applyTabs(outline, tabConfig.tabCount, tabConfig.tabWidthMM);
  if (segments.length === 1 && segments[0] === outline) {
    writePolylineR12(lines, outline, true, layer);
    return;
  }
  for (const segment of segments) writePolylineR12(lines, segment, false, layer);
}

function writeBendLine(lines: string[], start: Point, end: Point, layer: string): void {
  lines.push('0', 'LINE');
  lines.push('8', layer);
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

  const { tabConfig, commonLineCutting = false, sheetWidth, sheetHeight, physicalSheetWidth, physicalSheetHeight, remnantCuts = [] } = options;

  const partsById = new Map(parts.map((p) => [p.id, p]));
  const lines: string[] = [];

  writeDxfHeader(lines);

  lines.push('0', 'SECTION', '2', 'TABLES');
  // LTYPE table — strict DXF readers require every linetype a LAYER entry
  // names to be declared here first. ACAD_ISO03W100 is AutoCAD's own
  // definition (acadiso.lin): a 12 mm dash and an 18 mm space.
  lines.push('0', 'TABLE', '2', 'LTYPE', '70', '2');
  lines.push('0', 'LTYPE', '2', 'CONTINUOUS', '70', '0', '3', 'Solid line', '72', '65', '73', '0', '40', '0.0');
  lines.push('0', 'LTYPE', '2', 'ACAD_ISO03W100', '70', '0', '3', 'ISO dash space __    __    __    __', '72', '65', '73', '2', '40', '30.0', '49', '12.0', '49', '-18.0');
  lines.push('0', 'ENDTAB');
  lines.push('0', 'TABLE', '2', 'LAYER', '70', '11');
  lines.push('0', 'LAYER', '2', OUTER_LAYER_NAME, '70', '0', '62', '7', '6', 'CONTINUOUS'); // 7 = white
  lines.push('0', 'LAYER', '2', INTERIOR_LAYER_NAME, '70', '0', '62', '7', '6', 'CONTINUOUS');
  lines.push('0', 'LAYER', '2', BEND_UP_LAYER_NAME, '70', '0', '62', '1', '6', 'ACAD_ISO03W100'); // 1 = red
  lines.push('0', 'LAYER', '2', BEND_DOWN_LAYER_NAME, '70', '0', '62', '2', '6', 'ACAD_ISO03W100'); // 2 = yellow
  lines.push('0', 'LAYER', '2', COMMON_CUT_LAYER_NAME, '70', '0', '62', '4', '6', 'CONTINUOUS'); // 4 = cyan
  lines.push('0', 'LAYER', '2', REMNANT_CUT_LAYER_NAME, '70', '0', '62', '6', '6', 'CONTINUOUS'); // 6 = magenta
  lines.push('0', 'LAYER', '2', SHEET_OUTLINE_LAYER_NAME, '70', '0', '62', '8', '6', 'CONTINUOUS'); // 8 = grey
  // Two independent "don't show or cut this" signals stacked on purpose —
  // frozen ('70' bit 1) and negative color (the R12-era "layer off"
  // convention) — see this module's SOURCE_OUTER_LAYER_NAME comment above.
  lines.push('0', 'LAYER', '2', SOURCE_OUTER_LAYER_NAME, '70', '1', '62', '-8', '6', 'CONTINUOUS');
  lines.push('0', 'LAYER', '2', SOURCE_INTERIOR_LAYER_NAME, '70', '1', '62', '-8', '6', 'CONTINUOUS');
  lines.push('0', 'LAYER', '2', SHEET_BOUNDARY_LAYER_NAME, '70', '1', '62', '-8', '6', 'CONTINUOUS');
  lines.push('0', 'LAYER', '2', SHEET_BOUNDARY_PHYSICAL_LAYER_NAME, '70', '1', '62', '-8', '6', 'CONTINUOUS');
  lines.push('0', 'ENDTAB');
  lines.push('0', 'ENDSEC');

  lines.push('0', 'SECTION', '2', 'ENTITIES');

  if (sheetWidth !== undefined && sheetHeight !== undefined) {
    writePolylineR12(
      lines,
      [{ x: 0, y: 0 }, { x: sheetWidth, y: 0 }, { x: sheetWidth, y: sheetHeight }, { x: 0, y: sheetHeight }],
      true,
      SHEET_BOUNDARY_LAYER_NAME,
    );
  }
  if (physicalSheetWidth !== undefined && physicalSheetHeight !== undefined) {
    writePolylineR12(
      lines,
      [{ x: 0, y: 0 }, { x: physicalSheetWidth, y: 0 }, { x: physicalSheetWidth, y: physicalSheetHeight }, { x: 0, y: physicalSheetHeight }],
      true,
      SHEET_BOUNDARY_PHYSICAL_LAYER_NAME,
    );
  }
  const stockWidth = physicalSheetWidth ?? sheetWidth;
  const stockHeight = physicalSheetHeight ?? sheetHeight;
  if (stockWidth !== undefined && stockHeight !== undefined) {
    writePolylineR12(
      lines,
      [{ x: 0, y: 0 }, { x: stockWidth, y: 0 }, { x: stockWidth, y: stockHeight }, { x: 0, y: stockHeight }],
      true,
      SHEET_OUTLINE_LAYER_NAME,
    );
  }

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
        writePolylineR12(lines, polyline, false, OUTER_LAYER_NAME);
      }
    } else {
      writeOutlineWithTabs(lines, outline, tabConfig, OUTER_LAYER_NAME);
    }
    // Untouched copy of this placement's outline, regardless of tabs/common-cut above — see this
    // module's SOURCE_OUTER_LAYER_NAME comment.
    writePolylineR12(lines, outline, true, SOURCE_OUTER_LAYER_NAME);

    // Holes ride along as their own closed polyline (never tabbed or common-cut) on INTERIOR_PROFILES layer
    for (const hole of part.holes ?? []) {
      const placedHole = translate(rotateAbout(hole, placement.rotationDeg, pivot), placement.x, placement.y);
      writePolylineR12(lines, placedHole, true, INTERIOR_LAYER_NAME);
      writePolylineR12(lines, placedHole, true, SOURCE_INTERIOR_LAYER_NAME);
    }
    for (const bendLine of part.bendLines ?? []) {
      const [rotatedStart, rotatedEnd] = rotateAbout([bendLine.start, bendLine.end], placement.rotationDeg, pivot);
      const [start, end] = translate([rotatedStart, rotatedEnd], placement.x, placement.y);
      writeBendLine(lines, start, end, bendLine.direction === 'down' ? BEND_DOWN_LAYER_NAME : BEND_UP_LAYER_NAME);
    }
  }
  for (const cut of remnantCuts) {
    writePolylineR12(lines, [{ x: cut.x1, y: cut.y1 }, { x: cut.x2, y: cut.y2 }], false, REMNANT_CUT_LAYER_NAME);
  }
  lines.push('0', 'ENDSEC');

  lines.push('0', 'EOF');

  return joinDxfLines(lines);
}
