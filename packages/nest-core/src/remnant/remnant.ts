/**
 * Remnant / Offcut Stock Tracking
 *
 * In sheet metal cutting and CNC routing, parts rarely fill 100% of a raw sheet.
 * The unused area can be salvaged as a reusable "remnant" (offcut) sheet rather
 * than discarded into the scrap bin.
 *
 * Remnants are rectangles, the stock shape every rack and every later job
 * takes. The first frees a full-width (or full-height) piece beyond the
 * parts. The second may step down over a run of lower parts beside a tall
 * one — an L around the nest instead of one box around all of it, which on a
 * sheet with one tall part keeps everything above the short ones.
 *
 * How the step can be cut depends on the shop. A laser, plasma or router
 * cuts the remnant outline with the job, so its path only has to clear the
 * parts. A shear cuts straight through the whole piece, so the step needs a
 * gap between parts wide enough for the safety margin on both sides
 * (`guillotineOnly`).
 */
import type { NestSheet, Point, Polygon, SheetConfig } from '../types';
import { centroid, rotateAbout, translate } from '../geometry/polygon';
import { joinDxfLines, writeDxfHeader, writePolylineR12 } from '../dxf/dxfCommon';

export interface RemnantRect {
  x: number;
  y: number;
  width: number;
  height: number;
  areaMM2: number;
}

/** One straight guillotine cut, sheet coordinates. */
export interface RemnantCut {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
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
  /** The cuts that free the remnants, in cutting order. */
  cuts: RemnantCut[];
  /** The larger reusable offcut. */
  primaryRemnant: RemnantRect | null;
  /** The second reusable offcut, if any. */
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
const EDGE_EPSILON_MM = 1e-6;

/** A placed part's bounding box, sheet coordinates. */
export interface RemnantBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}
type Box = RemnantBox;

interface RemnantLayout {
  pieces: RemnantRect[];
  cuts: RemnantCut[];
  area: number;
  /** The first cut runs along the sheet's height (frees a full-height piece). */
  firstCutVertical: boolean;
}

function rect(x: number, y: number, width: number, height: number): RemnantRect {
  return { x, y, width, height, areaMM2: width * height };
}

/** How many of `sorted` (ascending by `key`) have a key below `limit`. */
function countBelow<T>(sorted: T[], key: (t: T) => number, limit: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (key(sorted[mid]) < limit) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** How many of `sorted` (ascending by `key`) have a key at or below `limit`. */
function countAtMost<T>(sorted: T[], key: (t: T) => number, limit: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (key(sorted[mid]) <= limit) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function isReusable(r: RemnantRect): boolean {
  return r.width >= MIN_REMNANT_DIMENSION_MM && r.height >= MIN_REMNANT_DIMENSION_MM && r.areaMM2 >= MIN_REMNANT_AREA_MM2;
}

/**
 * Best layout whose first cut runs across the full width above every part
 * (`boxes` already grown by the safety margin). The second piece lies beside
 * a vertical cut through the band below — at a position no part straddles —
 * and above the parts on its side of that cut.
 */
function acrossFirst(boxes: Box[], width: number, height: number, guillotineOnly: boolean): RemnantLayout {
  const topCut = Math.min(height, Math.max(...boxes.map((b) => b.maxY)));
  const pieces: RemnantRect[] = [];
  const cuts: RemnantCut[] = [];
  const top = rect(0, topCut, width, height - topCut);
  if (isReusable(top)) {
    pieces.push(top);
    cuts.push({ x1: 0, y1: topCut, x2: width, y2: topCut });
  }

  const straddles = (s: number) => boxes.some((b) => b.minX < s - EDGE_EPSILON_MM && b.maxX > s + EDGE_EPSILON_MM);
  const steps = [...new Set(boxes.flatMap((b) => [b.minX, b.maxX]))]
    .filter((s) => s > 0 && s < width)
    .filter((s) => !guillotineOnly || !straddles(s));
  // The piece sits above every part reaching into its side of the step:
  // suffix maxima by right edge, prefix maxima by left edge, so the engine
  // can rank a layout by its offcut on every move.
  const byMaxX = [...boxes].sort((a, b) => a.maxX - b.maxX);
  const suffixTop = new Array<number>(byMaxX.length + 1).fill(0);
  for (let i = byMaxX.length - 1; i >= 0; i--) suffixTop[i] = Math.max(suffixTop[i + 1], byMaxX[i].maxY);
  const byMinX = [...boxes].sort((a, b) => a.minX - b.minX);
  const prefixTop = new Array<number>(byMinX.length + 1).fill(0);
  for (let i = 0; i < byMinX.length; i++) prefixTop[i + 1] = Math.max(prefixTop[i], byMinX[i].maxY);
  let second: { piece: RemnantRect; cuts: RemnantCut[] } | null = null;
  for (const s of steps) {
    const rightFloor = suffixTop[countAtMost(byMaxX, (b) => b.maxX, s + EDGE_EPSILON_MM)];
    const leftFloor = prefixTop[countBelow(byMinX, (b) => b.minX, s - EDGE_EPSILON_MM)];
    const options = [
      { piece: rect(s, rightFloor, width - s, topCut - rightFloor), x1: s, x2: width, floor: rightFloor },
      { piece: rect(0, leftFloor, s, topCut - leftFloor), x1: 0, x2: s, floor: leftFloor },
    ];
    for (const o of options) {
      if (!isReusable(o.piece) || (second && o.piece.areaMM2 <= second.piece.areaMM2)) continue;
      // A shear cuts through the whole band; a machine only cuts the piece's own edges.
      const stepCuts: RemnantCut[] = [{ x1: s, y1: guillotineOnly ? 0 : o.floor, x2: s, y2: topCut }];
      if (o.floor > 0) stepCuts.push({ x1: o.x1, y1: o.floor, x2: o.x2, y2: o.floor });
      second = { piece: o.piece, cuts: stepCuts };
    }
  }
  if (second) {
    pieces.push(second.piece);
    cuts.push(...second.cuts);
  }
  return { pieces, cuts, area: pieces.reduce((sum, p) => sum + p.areaMM2, 0), firstCutVertical: false };
}

/** A view of the sheet in which "across first" means a different first cut, and the way back. */
interface Orientation {
  firstCutVertical: boolean;
  box: (b: Box) => Box;
  size: (w: number, h: number) => [number, number];
  rectBack: (r: RemnantRect) => RemnantRect;
  cutBack: (c: RemnantCut) => RemnantCut;
}

function orientations(width: number, height: number): Orientation[] {
  const id = (b: Box) => b;
  const flipY = (b: Box): Box => ({ minX: b.minX, maxX: b.maxX, minY: height - b.maxY, maxY: height - b.minY });
  const swap = (b: Box): Box => ({ minX: b.minY, maxX: b.maxY, minY: b.minX, maxY: b.maxX });
  const flipXSwap = (b: Box): Box => swap({ minX: width - b.maxX, maxX: width - b.minX, minY: b.minY, maxY: b.maxY });
  return [
    { firstCutVertical: false, box: id, size: (w, h) => [w, h], rectBack: (r) => r, cutBack: (c) => c },
    {
      firstCutVertical: false,
      box: flipY,
      size: (w, h) => [w, h],
      rectBack: (r) => rect(r.x, height - r.y - r.height, r.width, r.height),
      cutBack: (c) => ({ x1: c.x1, y1: height - c.y1, x2: c.x2, y2: height - c.y2 }),
    },
    {
      firstCutVertical: true,
      box: swap,
      size: (w, h) => [h, w],
      rectBack: (r) => rect(r.y, r.x, r.height, r.width),
      cutBack: (c) => ({ x1: c.y1, y1: c.x1, x2: c.y2, y2: c.x2 }),
    },
    {
      firstCutVertical: true,
      box: flipXSwap,
      size: (w, h) => [h, w],
      rectBack: (r) => rect(width - r.y - r.height, r.x, r.height, r.width),
      cutBack: (c) => ({ x1: width - c.y1, y1: c.x1, x2: width - c.y2, y2: c.x2 }),
    },
  ];
}

/** The guillotine layout leaving the most reusable area; on a tie, the one whose first cut is vertical. */
function bestRemnantLayout(boxes: Box[], width: number, height: number, guillotineOnly: boolean): RemnantLayout {
  let best: RemnantLayout | null = null;
  for (const o of orientations(width, height)) {
    const [w, h] = o.size(width, height);
    const layout = acrossFirst(boxes.map(o.box), w, h, guillotineOnly);
    const candidate: RemnantLayout = {
      pieces: layout.pieces.map(o.rectBack),
      cuts: layout.cuts.map(o.cutBack),
      area: layout.area,
      firstCutVertical: o.firstCutVertical,
    };
    const better = !best
      || candidate.area > best.area + EDGE_EPSILON_MM
      || (Math.abs(candidate.area - best.area) <= EDGE_EPSILON_MM && candidate.firstCutVertical && !best.firstCutVertical);
    if (better) best = candidate;
  }
  return best!;
}

function remnantLayoutOfBoxes(boxes: Box[], sheetConfig: SheetConfig, guillotineOnly: boolean): RemnantLayout {
  const safetyMargin = Math.max(sheetConfig.borderGap, sheetConfig.spacing, MIN_GUILLOTINE_SAFETY_MARGIN_MM);
  const grown = boxes.map((b) => ({
    minX: Math.max(0, b.minX - safetyMargin),
    minY: Math.max(0, b.minY - safetyMargin),
    maxX: Math.min(sheetConfig.width, b.maxX + safetyMargin),
    maxY: Math.min(sheetConfig.height, b.maxY + safetyMargin),
  }));
  return bestRemnantLayout(grown, sheetConfig.width, sheetConfig.height, guillotineOnly);
}

/**
 * Reusable remnant area (mm²) a sheet holding parts with these true-outline
 * bounding boxes leaves — the same pieces `calculateSheetRemnant` cuts.
 * An empty sheet is reusable whole.
 */
export function remnantAreaOfBoxes(boxes: RemnantBox[], sheetConfig: SheetConfig, guillotineOnly = false): number {
  if (boxes.length === 0) return sheetConfig.width * sheetConfig.height;
  return remnantLayoutOfBoxes(boxes, sheetConfig, guillotineOnly).area;
}

/**
 * Area (mm²) no staircase cut in from the sheet's far corner can reach: the
 * union of the rectangles from the origin to each part's far corner. The
 * remnant is two of that staircase's steps; this counts every step, so it
 * also changes when a part leaves a step the two pieces don't use — the
 * gradient a layout search needs where remnant area alone is flat.
 */
export function stairArea(boxes: RemnantBox[]): number {
  const byFarX = [...boxes].sort((a, b) => b.maxX - a.maxX);
  let area = 0;
  let top = 0;
  for (let i = 0; i < byFarX.length; i++) {
    top = Math.max(top, byFarX[i].maxY);
    const nextX = i + 1 < byFarX.length ? Math.max(0, byFarX[i + 1].maxX) : 0;
    area += Math.max(0, byFarX[i].maxX - nextX) * top;
  }
  return area;
}

/**
 * Calculates the reusable guillotine remnants for a single nested sheet.
 */
export function calculateSheetRemnant(
  sheet: NestSheet,
  sheetIndex: number,
  sheetConfig: SheetConfig,
  getPartOutline: (partId: string) => Polygon | undefined,
  netPlacedAreaMM2: number,
  /** Remnants are separated on a shear: every cut runs straight through the piece it cuts. */
  guillotineOnly = false,
): SheetRemnant | null {
  if (!sheet || sheet.placements.length === 0) {
    // If the sheet has no placements at all, the entire sheet is an unused remnant
    const fullArea = sheetConfig.width * sheetConfig.height;
    return {
      sheetIndex,
      isUsable: true,
      nestedBounds: { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 },
      cuts: [],
      primaryRemnant: rect(0, 0, sheetConfig.width, sheetConfig.height),
      secondaryRemnant: null,
      totalRemnantAreaMM2: fullArea,
      remnantPercentage: 100,
      netScrapPercentage: 0,
    };
  }

  // The cuts have to clear every placed part's real outline, not just its
  // nominal position — an irregular or rotated part can reach past it.
  const boxes: Box[] = [];
  for (const placement of sheet.placements) {
    const rawOutline = getPartOutline(placement.partId);
    if (!rawOutline || rawOutline.length === 0) continue;
    const placedOutline = translate(rotateAbout(rawOutline, placement.rotationDeg, centroid(rawOutline)), placement.x, placement.y);
    const b: Box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const pt of placedOutline) {
      b.minX = Math.min(b.minX, pt.x);
      b.minY = Math.min(b.minY, pt.y);
      b.maxX = Math.max(b.maxX, pt.x);
      b.maxY = Math.max(b.maxY, pt.y);
    }
    boxes.push(b);
  }
  if (boxes.length === 0) return null;

  const minX = Math.min(...boxes.map((b) => b.minX));
  const minY = Math.min(...boxes.map((b) => b.minY));
  const maxX = Math.max(...boxes.map((b) => b.maxX));
  const maxY = Math.max(...boxes.map((b) => b.maxY));
  const layout = remnantLayoutOfBoxes(boxes, sheetConfig, guillotineOnly);
  const [primary, secondary] = [...layout.pieces].sort((a, b) => b.areaMM2 - a.areaMM2);

  const totalSheetAreaMM2 = sheetConfig.width * sheetConfig.height;
  const remnantPercentage = totalSheetAreaMM2 > 0 ? (layout.area / totalSheetAreaMM2) * 100 : 0;
  const materialYieldPct = totalSheetAreaMM2 > 0 ? (netPlacedAreaMM2 / totalSheetAreaMM2) * 100 : 0;
  const netScrapPercentage = Math.max(0, 100 - materialYieldPct - remnantPercentage);

  return {
    sheetIndex,
    isUsable: layout.pieces.length > 0,
    nestedBounds: { minX, minY, maxX, maxY, width: Math.max(0, maxX - minX), height: Math.max(0, maxY - minY) },
    cuts: layout.cuts,
    primaryRemnant: primary ?? null,
    secondaryRemnant: secondary ?? null,
    totalRemnantAreaMM2: layout.area,
    remnantPercentage,
    netScrapPercentage,
  };
}

/**
 * Generates a DXF R12 file representing the primary remnant sheet (see
 * `dxfCommon.ts`'s `writeDxfHeader` for why R12, not a newer version). The
 * remnant is normalized to origin (0, 0) so it can be loaded directly as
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
  const corners: Point[] = [
    { x: 0, y: 0 },
    { x: remnant.width, y: 0 },
    { x: remnant.width, y: remnant.height },
    { x: 0, y: remnant.height },
  ];
  writePolylineR12(lines, corners, true, 'SHEET_BOUNDARY');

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
