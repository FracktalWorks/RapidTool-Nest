/**
 * Remnant / Offcut Stock Tracking
 *
 * In sheet metal cutting and CNC routing, parts rarely fill 100% of a raw sheet.
 * The unused area can be salvaged as a reusable "remnant" (offcut) sheet rather
 * than discarded into the scrap bin.
 *
 * Job shops use guillotine shear cuts (horizontal or vertical cutoff lines) to
 * sever a clean rectangular remnant plate to put back onto inventory racks.
 */
import type { NestSheet, Point, Polygon, SheetConfig } from '../types';
import { centroid, rotateAbout, translate } from '../geometry/polygon';
import { formatCoord, joinDxfLines, writeDxfHeader } from '../dxf/dxfCommon';

export interface RemnantRect {
  x: number;
  y: number;
  width: number;
  height: number;
  areaMM2: number;
}

export interface SheetRemnant {
  sheetIndex: number;
  /** Whether the remnant is large enough to be reusable (>= minDimension x minDimension). */
  isUsable: boolean;
  /** Bounding box extents of the placed parts (plus safety clearance). */
  nestedBounds: {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    width: number;
    height: number;
  };
  /** Horizontal guillotine cutoff line Y coordinate, if top offcut is salvaged. */
  horizontalCutY: number;
  /** Vertical guillotine cutoff line X coordinate, if right offcut is salvaged. */
  verticalCutX: number;
  /** Primary rectangular offcut (usually the full-width top remnant). */
  primaryRemnant: RemnantRect | null;
  /** Secondary rectangular offcut (e.g. right-side remnant), if usable. */
  secondaryRemnant: RemnantRect | null;
  /** Total area of usable remnants in mm². */
  totalRemnantAreaMM2: number;
  /** Percentage of the total raw sheet area salvaged as remnant stock (0-100). */
  remnantPercentage: number;
  /** True scrap percentage = (100 - materialYield% - remnant%). */
  netScrapPercentage: number;
}

/** Minimum dimensions (in mm) for an offcut to be considered a reusable remnant sheet. */
export const MIN_REMNANT_DIMENSION_MM = 100;
/** Minimum area (in mm², e.g. 0.02 m²) to consider keeping as shop inventory. */
export const MIN_REMNANT_AREA_MM2 = 20_000;
/**
 * Floor for the guillotine safety margin even when `borderGap`/`spacing`
 * are both set very small (or zero) — a shear cut needs some real clearance
 * from the nearest part regardless of kerf, so the margin is never allowed
 * to collapse to near-zero just because the job's own spacing settings are tight.
 */
const MIN_GUILLOTINE_SAFETY_MARGIN_MM = 5;

/**
 * Calculates rectangular guillotine remnants for a single nested sheet.
 */
export function calculateSheetRemnant(
  sheet: NestSheet,
  sheetIndex: number,
  sheetConfig: SheetConfig,
  getPartOutline: (partId: string) => Polygon | undefined,
  netPlacedAreaMM2: number,
): SheetRemnant | null {
  if (!sheet || sheet.placements.length === 0) {
    // If the sheet has no placements at all, the entire sheet is an unused remnant
    const fullArea = sheetConfig.width * sheetConfig.height;
    return {
      sheetIndex,
      isUsable: true,
      nestedBounds: { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 },
      horizontalCutY: 0,
      verticalCutX: 0,
      primaryRemnant: {
        x: 0,
        y: 0,
        width: sheetConfig.width,
        height: sheetConfig.height,
        areaMM2: fullArea,
      },
      secondaryRemnant: null,
      totalRemnantAreaMM2: fullArea,
      remnantPercentage: 100,
      netScrapPercentage: 0,
    };
  }

  // The guillotine cut has to clear every placed part's real outline, not
  // just its bbox corner reported elsewhere — an irregular or rotated part
  // can extend past where its nominal placement position would suggest, so
  // this walks each part's actual reconstructed outline, not just a
  // bounding-box shortcut.
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const placement of sheet.placements) {
    const rawOutline = getPartOutline(placement.partId);
    if (!rawOutline || rawOutline.length === 0) continue;

    const pivot = centroid(rawOutline);
    const placedOutline = translate(
      rotateAbout(rawOutline, placement.rotationDeg, pivot),
      placement.x,
      placement.y,
    );

    for (const pt of placedOutline) {
      if (pt.x < minX) minX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y > maxY) maxY = pt.y;
    }
  }

  if (maxX === -Infinity || maxY === -Infinity) {
    return null;
  }

  // Safety buffer between parts and the guillotine cut line
  const safetyMargin = Math.max(sheetConfig.borderGap, sheetConfig.spacing, MIN_GUILLOTINE_SAFETY_MARGIN_MM);

  // Guillotine cut coordinates
  const horizontalCutY = Math.min(sheetConfig.height, maxY + safetyMargin);
  const verticalCutX = Math.min(sheetConfig.width, maxX + safetyMargin);

  // Top remnant rectangle (spanning full width of sheet)
  const topRemnantHeight = Math.max(0, sheetConfig.height - horizontalCutY);
  const topRemnant: RemnantRect | null =
    topRemnantHeight >= MIN_REMNANT_DIMENSION_MM &&
    sheetConfig.width >= MIN_REMNANT_DIMENSION_MM &&
    sheetConfig.width * topRemnantHeight >= MIN_REMNANT_AREA_MM2
      ? {
          x: 0,
          y: horizontalCutY,
          width: sheetConfig.width,
          height: topRemnantHeight,
          areaMM2: sheetConfig.width * topRemnantHeight,
        }
      : null;

  // Right remnant rectangle (spanning height up to horizontal cut line)
  const rightRemnantWidth = Math.max(0, sheetConfig.width - verticalCutX);
  const rightRemnantHeight = topRemnant ? horizontalCutY : sheetConfig.height;
  const rightRemnant: RemnantRect | null =
    rightRemnantWidth >= MIN_REMNANT_DIMENSION_MM &&
    rightRemnantHeight >= MIN_REMNANT_DIMENSION_MM &&
    rightRemnantWidth * rightRemnantHeight >= MIN_REMNANT_AREA_MM2
      ? {
          x: verticalCutX,
          y: 0,
          width: rightRemnantWidth,
          height: rightRemnantHeight,
          areaMM2: rightRemnantWidth * rightRemnantHeight,
        }
      : null;

  const totalRemnantAreaMM2 = (topRemnant?.areaMM2 ?? 0) + (rightRemnant?.areaMM2 ?? 0);
  const totalSheetAreaMM2 = sheetConfig.width * sheetConfig.height;
  const remnantPercentage = totalSheetAreaMM2 > 0 ? (totalRemnantAreaMM2 / totalSheetAreaMM2) * 100 : 0;
  const materialYieldPct = totalSheetAreaMM2 > 0 ? (netPlacedAreaMM2 / totalSheetAreaMM2) * 100 : 0;
  const netScrapPercentage = Math.max(0, 100 - materialYieldPct - remnantPercentage);

  return {
    sheetIndex,
    isUsable: topRemnant !== null || rightRemnant !== null,
    nestedBounds: {
      minX,
      minY,
      maxX,
      maxY,
      width: Math.max(0, maxX - minX),
      height: Math.max(0, maxY - minY),
    },
    horizontalCutY,
    verticalCutX,
    primaryRemnant: topRemnant,
    secondaryRemnant: rightRemnant,
    totalRemnantAreaMM2,
    remnantPercentage,
    netScrapPercentage,
  };
}

/**
 * Generates an AutoCAD 2000 DXF file representing the primary remnant sheet.
 * The remnant is normalized to origin (0, 0) so it can be loaded directly as
 * a new sheet stock in future nesting jobs.
 */
export function writeRemnantDXF(
  remnant: RemnantRect,
  originalSheetConfig: SheetConfig,
  sheetIndex: number,
): string {
  const lines: string[] = [];
  writeDxfHeader(lines);

  lines.push('0', 'SECTION', '2', 'TABLES');
  lines.push('0', 'TABLE', '2', 'LAYER', '70', '2');
  // SHEET_BOUNDARY layer
  lines.push('0', 'LAYER', '2', 'SHEET_BOUNDARY', '70', '0', '62', '7', '6', 'CONTINUOUS');
  // INFO / TEXT layer
  lines.push('0', 'LAYER', '2', 'REMNANT_INFO', '70', '0', '62', '3', '6', 'CONTINUOUS');
  lines.push('0', 'ENDTAB');
  lines.push('0', 'ENDSEC');

  lines.push('0', 'SECTION', '2', 'ENTITIES');

  // Closed rectangular boundary on SHEET_BOUNDARY layer (origin at 0, 0)
  lines.push('0', 'LWPOLYLINE');
  lines.push('8', 'SHEET_BOUNDARY');
  lines.push('100', 'AcDbEntity');
  lines.push('100', 'AcDbPolyline');
  lines.push('90', '4');
  lines.push('70', '1'); // closed

  const corners: Point[] = [
    { x: 0, y: 0 },
    { x: remnant.width, y: 0 },
    { x: remnant.width, y: remnant.height },
    { x: 0, y: remnant.height },
  ];

  for (const pt of corners) {
    lines.push('10', formatCoord(pt.x));
    lines.push('20', formatCoord(pt.y));
  }

  // Add descriptive TEXT annotation inside the remnant
  const textLabel = `REMNANT: ${remnant.width.toFixed(0)}x${remnant.height.toFixed(0)}mm (From Sheet ${sheetIndex + 1} ${originalSheetConfig.width}x${originalSheetConfig.height}mm)`;
  lines.push('0', 'TEXT');
  lines.push('8', 'REMNANT_INFO');
  lines.push('10', '25.0');
  lines.push('20', '25.0');
  lines.push('40', '12.0'); // text height in mm
  lines.push('1', textLabel);

  lines.push('0', 'ENDSEC');
  lines.push('0', 'EOF');

  return joinDxfLines(lines);
}
