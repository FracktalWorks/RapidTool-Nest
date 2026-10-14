/**
 * SVG writer — writes one sheet of a NestResult back out as an industry-standard SVG file.
 * Preserves exact millimetre scale via SVG width/height mm and viewBox attributes.
 *
 * Organized by standard laser/CNC CAM layers (LightBurn, Glowforge, Inkscape):
 * - `sheet-boundary`: reference stock frame and margin
 * - `cut-interior`: internal holes and cutouts (cut first in shop sequence)
 * - `cut-outer`: external part boundary contours (cut second)
 * - `bend-lines`: fold axis / score marks (scored/etched, dashed)
 *
 * Honors the exact same Placement transform contract:
 * `translate(rotateAbout(outline, placement.rotationDeg, centroid), placement.x, placement.y)`.
 */
import type { NestResult, Part, Point } from '../types';
import type { TabConfig } from '../dxf/writer';
import { applyTabs, centroid, rotateAbout, translate } from '../geometry/polygon';

export interface SvgWriterOptions {
  sheetWidth: number;
  sheetHeight: number;
  borderGap?: number;
  tabConfig?: TabConfig;
  includeSheetBoundary?: boolean;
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

  const { sheetWidth, sheetHeight, borderGap = 0, tabConfig, includeSheetBoundary = true } = options;
  const partsById = new Map(parts.map((p) => [p.id, p]));

  const outerPaths: string[] = [];
  const holePaths: string[] = [];
  const bendLineElements: string[] = [];

  for (const placement of sheet.placements) {
    const part = partsById.get(placement.partId);
    if (!part) continue;

    const pivot = centroid(part.outline);
    const placedOutline = translate(
      rotateAbout(part.outline, placement.rotationDeg, pivot),
      placement.x,
      placement.y,
    );

    // Outer contour with optional holding tabs
    if (tabConfig?.enabled) {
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
        `    <line x1="${formatNum(start.x)}" y1="${formatNum(start.y)}" x2="${formatNum(end.x)}" y2="${formatNum(end.y)}" stroke="#f59e0b" stroke-width="0.3" stroke-dasharray="2,1" />`,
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
    `      .bend-line { stroke: #f59e0b; stroke-width: 0.3; stroke-dasharray: 2,1; }`,
    `    </style>`,
    `  </defs>`,
  ];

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

  svgLines.push(`</svg>`);

  return svgLines.join('\n');
}
