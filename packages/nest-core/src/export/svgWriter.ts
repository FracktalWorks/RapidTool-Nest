/**
 * SVG writer — writes one sheet of a NestResult back out as an industry-standard SVG file.
 * Preserves exact millimetre scale via SVG width/height mm and viewBox attributes.
 *
 * Organized by standard laser/CNC CAM layers (LightBurn, Glowforge, Inkscape):
 * - `sheet-boundary`: reference stock frame and margin
 * - `cut-interior`: internal holes and cutouts (cut first in shop sequence)
 * - `cut-outer`: external part boundary contours (cut second)
 * - `bend-lines`: fold axis / score marks, dashed like the DXF's ACAD_ISO03W100 (12 mm dash,
 *   18 mm space): up bends red, down bends yellow, a bend with no marked direction as up
 * - `remnant-cuts`: the cuts that free the sheet's remnant pieces, magenta like the DXF's
 *   `REMNANT_CUT` layer, last since they come after the parts
 *
 * Honors the exact same Placement transform contract:
 * `translate(rotateAbout(outline, placement.rotationDeg, centroid), placement.x, placement.y)`.
 */
import type { NestResult, Part, Point } from '../types';
import type { TabConfig } from '../dxf/writer';
import { applyTabs, centroid, rotateAbout, translate } from '../geometry/polygon';
import { findSheetCommonCuts, type CommonCutSegment } from '../common-cut/commonCut';
import { decomposePolygonOuterSegments } from '../common-cut/commonCutWriter';
import type { RemnantCut } from '../remnant/remnant';

export interface SvgWriterOptions {
  sheetWidth: number;
  sheetHeight: number;
  borderGap?: number;
  tabConfig?: TabConfig;
  includeSheetBoundary?: boolean;
  commonLineCutting?: boolean;
  /** This sheet's remnant cuts (`calculateSheetRemnant`), as in the DXF writer. */
  remnantCuts?: RemnantCut[];
}

function formatNum(n: number): string {
  return Number(n.toFixed(4)).toString();
}

function ringToPathD(ring: readonly Point[], closed: boolean): string {
  if (ring.length === 0) return '';
  const [first, ...rest] = ring;
  const d = `M ${formatNum(first.x)} ${formatNum(first.y)} ${rest
    .map((p) => `L ${formatNum(p.x)} ${formatNum(p.y)}`)
    .join(' ')}`;
  return closed ? `${d} Z` : d;
}

export function writeSVG(
  result: NestResult,
  parts: Part[],
  sheetIndex: number,
  options: SvgWriterOptions,
): string {
  const sheet = result.sheets[sheetIndex];
  if (!sheet) {
    throw new Error(
      `writeSVG: sheet index ${sheetIndex} out of range (result has ${result.sheets.length} sheet(s))`,
    );
  }

  const {
    sheetWidth,
    sheetHeight,
    borderGap = 0,
    tabConfig,
    includeSheetBoundary = true,
    commonLineCutting = false,
    remnantCuts = [],
  } = options;
  const partsById = new Map(parts.map((p) => [p.id, p]));

  const outerPaths: string[] = [];
  const holePaths: string[] = [];
  const bendLineElements: string[] = [];
  const commonCutElements: string[] = [];

  const commonCutResult = commonLineCutting
    ? findSheetCommonCuts(sheet, sheetIndex, (id) => partsById.get(id)?.outline)
    : null;

  const hasCommonCuts = commonCutResult && commonCutResult.commonSegments.length > 0;

  if (hasCommonCuts) {
    for (const cs of commonCutResult.commonSegments) {
      commonCutElements.push(
        `    <line class="common-cut" x1="${formatNum(cs.start.x)}" y1="${formatNum(cs.start.y)}" x2="${formatNum(cs.end.x)}" y2="${formatNum(cs.end.y)}" />`,
      );
    }
  }

  // Per-placement subset of common-cut segments — see writer.ts's identical
  // fix: a part not itself sharing an edge with a neighbor must keep its
  // holding tabs, not lose them just because some other pair on the sheet does.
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
    if (!part) continue;

    const pivot = centroid(part.outline);
    const placedOutline = translate(
      rotateAbout(part.outline, placement.rotationDeg, pivot),
      placement.x,
      placement.y,
    );

    // Outer contour with optional holding tabs or common cut decomposition
    const mySegments = segmentsByPlacement.get(i);
    if (mySegments && mySegments.length > 0) {
      const outerPolylines = decomposePolygonOuterSegments(placedOutline, mySegments);
      for (const polyline of outerPolylines) {
        if (polyline.length < 2) continue;
        outerPaths.push(ringToPathD(polyline, false));
      }
    } else if (tabConfig?.enabled) {
      const segments = applyTabs(placedOutline, tabConfig.tabCount, tabConfig.tabWidthMM);
      if (segments.length === 1 && segments[0] === placedOutline) {
        outerPaths.push(ringToPathD(placedOutline, true));
      } else {
        for (const segment of segments) {
          outerPaths.push(ringToPathD(segment, false));
        }
      }
    } else {
      outerPaths.push(ringToPathD(placedOutline, true));
    }

    // Interior cutouts (holes)
    for (const hole of part.holes ?? []) {
      const placedHole = translate(
        rotateAbout(hole, placement.rotationDeg, pivot),
        placement.x,
        placement.y,
      );
      holePaths.push(ringToPathD(placedHole, true));
    }

    // Fold/bend lines
    for (const bend of part.bendLines ?? []) {
      const [rotStart, rotEnd] = rotateAbout([bend.start, bend.end], placement.rotationDeg, pivot);
      const [start, end] = translate([rotStart, rotEnd], placement.x, placement.y);
      bendLineElements.push(
        `    <line class="${bend.direction === 'down' ? 'bend-down' : 'bend-up'}" x1="${formatNum(start.x)}" y1="${formatNum(start.y)}" x2="${formatNum(end.x)}" y2="${formatNum(end.y)}" />`,
      );
    }
  }

  const svgLines: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<!-- RapidTool Nest - Sheet ${sheetIndex + 1} (${sheetWidth}mm x ${sheetHeight}mm) -->`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${formatNum(sheetWidth)}mm" height="${formatNum(sheetHeight)}mm" viewBox="0 0 ${formatNum(sheetWidth)} ${formatNum(sheetHeight)}">`,
    `  <defs>`,
    `    <style>`,
    `      .boundary { stroke: #64748b; stroke-width: 0.5; fill: none; }`,
    `      .margin-line { stroke: #94a3b8; stroke-width: 0.3; stroke-dasharray: 4,4; fill: none; }`,
    `      .cut-interior { stroke: #2563eb; stroke-width: 0.35; fill: none; stroke-linecap: round; stroke-linejoin: round; }`,
    `      .cut-outer { stroke: #e11d48; stroke-width: 0.35; fill: none; stroke-linecap: round; stroke-linejoin: round; }`,
    `      .common-cut { stroke: #06b6d4; stroke-width: 0.4; fill: none; stroke-linecap: round; stroke-linejoin: round; }`,
    `      .bend-up { stroke: #dc2626; stroke-width: 0.3; stroke-dasharray: 12,18; }`,
    `      .bend-down { stroke: #ca8a04; stroke-width: 0.3; stroke-dasharray: 12,18; }`,
    `      .remnant-cut { stroke: #d946ef; stroke-width: 0.4; fill: none; stroke-linecap: round; }`,
    `    </style>`,
    `  </defs>`,
  ];

  // Domain convention (root CLAUDE.md): sheet origin bottom-left, y-up.
  // SVG's native convention is origin top-left, y-down. Flip via one
  // wrapping group, same approach Viewport2D already uses
  // (matrix(1,0,0,-1,0,sheetHeight)) — without this every exported SVG is
  // vertically mirrored relative to the DXF export and the app's own canvas.
  svgLines.push(`  <g transform="matrix(1,0,0,-1,0,${formatNum(sheetHeight)})">`);

  if (includeSheetBoundary) {
    svgLines.push(`  <g id="sheet-boundary">`);
    svgLines.push(`    <rect class="boundary" x="0" y="0" width="${formatNum(sheetWidth)}" height="${formatNum(sheetHeight)}" />`);
    if (borderGap > 0 && sheetWidth > 2 * borderGap && sheetHeight > 2 * borderGap) {
      svgLines.push(
        `    <rect class="margin-line" x="${formatNum(borderGap)}" y="${formatNum(borderGap)}" width="${formatNum(sheetWidth - 2 * borderGap)}" height="${formatNum(sheetHeight - 2 * borderGap)}" />`,
      );
    }
    svgLines.push(`  </g>`);
  }

  if (commonCutElements.length > 0) {
    svgLines.push(`  <g id="common-cut-lines">`);
    svgLines.push(...commonCutElements);
    svgLines.push(`  </g>`);
  }

  if (holePaths.length > 0) {
    svgLines.push(`  <g id="cut-interior">`);
    for (const d of holePaths) {
      svgLines.push(`    <path class="cut-interior" d="${d}" />`);
    }
    svgLines.push(`  </g>`);
  }

  if (outerPaths.length > 0) {
    svgLines.push(`  <g id="cut-outer">`);
    for (const d of outerPaths) {
      svgLines.push(`    <path class="cut-outer" d="${d}" />`);
    }
    svgLines.push(`  </g>`);
  }

  if (bendLineElements.length > 0) {
    svgLines.push(`  <g id="bend-lines">`);
    svgLines.push(...bendLineElements);
    svgLines.push(`  </g>`);
  }

  if (remnantCuts.length > 0) {
    svgLines.push(`  <g id="remnant-cuts">`);
    for (const cut of remnantCuts) {
      svgLines.push(
        `    <line class="remnant-cut" x1="${formatNum(cut.x1)}" y1="${formatNum(cut.y1)}" x2="${formatNum(cut.x2)}" y2="${formatNum(cut.y2)}" />`,
      );
    }
    svgLines.push(`  </g>`);
  }

  svgLines.push(`  </g>`);
  svgLines.push(`</svg>`);

  return svgLines.join('\n');
}
