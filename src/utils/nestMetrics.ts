/**
 * Yield & Nesting Performance Metrics Calculation
 *
 * Computes exact sheet material utilization (gross yield %, usable yield %,
 * scrap area), total parts area, and linear cut length (meters) for individual
 * sheets and the complete nesting job.
 */
import { area, perimeterLength, calculateSheetRemnant, findSheetCommonCuts, longerSideAxis } from '@rapidtool/nest-core';
import type { NestResult, NestSheet, Polygon, SheetConfig, SheetRemnant, CommonCutSegment, SqueezeAxis } from '@rapidtool/nest-core';
import { geometryCache } from '@/stores/geometryCache';
import { holesCache } from '@/stores/holesCache';

export interface SheetYieldMetrics {
  sheetIndex: number;
  totalPlacements: number;
  netPlacedAreaMM2: number;
  grossSheetAreaMM2: number;
  usableSheetAreaMM2: number;
  grossYieldPct: number;
  usableYieldPct: number;
  /** How far the layout reaches along the axis it was packed along, from the sheet edge. */
  usedLengthMM: number;
  /**
   * Net part area over the used strip (used length × full sheet width) — the
   * "efficiency" most nesting tools headline. It grades the packing itself;
   * `grossYieldPct` grades the stock, which also counts the remnant left over.
   */
  usedLengthEfficiencyPct: number;
  scrapAreaMM2: number;
  totalCutLengthM: number;
  commonCutLengthM: number;
  effectiveCutLengthM: number;
  cutSavingsPct: number;
  commonCuts: CommonCutSegment[];
  remnant: SheetRemnant | null;
}

/** A presentation cutoff, not a compute rule: below this yield, a sheet reads as leftover stock rather than a real cutting job. */
export function isMostlyRemnantSheet(grossYieldPct: number, thresholdPct = 30): boolean {
  return grossYieldPct < thresholdPct;
}

export interface JobYieldMetrics {
  sheets: SheetYieldMetrics[];
  totalSheets: number;
  totalPlacedInstances: number;
  totalRequestedInstances: number;
  allPlaced: boolean;
  totalNetPlacedAreaMM2: number;
  totalGrossAreaMM2: number;
  totalUsableAreaMM2: number;
  overallGrossYieldPct: number;
  overallUsableYieldPct: number;
  totalCutLengthM: number;
  totalCommonCutLengthM: number;
  effectiveCutLengthM: number;
  overallCutSavingsPct: number;
  totalRemnantAreaMM2: number;
  overallRemnantPct: number;
  overallNetScrapPct: number;
}

const partMetricsCache = new WeakMap<Polygon, { holes: Polygon[] | undefined; metrics: { netAreaMM2: number; perimeterMM: number } }>();

/**
 * Computes true net cutting area (outline area minus any interior cutouts) and total perimeter.
 * Cached per outline: every arriving layout re-measures each placement, and a part's geometry doesn't change.
 */
export function calculatePartMetrics(outline: Polygon, holes?: Polygon[]): { netAreaMM2: number; perimeterMM: number } {
  if (!outline || outline.length === 0) return { netAreaMM2: 0, perimeterMM: 0 };
  const cached = partMetricsCache.get(outline);
  if (cached && cached.holes === holes) return cached.metrics;

  const outlineArea = Math.abs(area(outline));
  const holesArea = (holes ?? []).reduce((sum, h) => sum + Math.abs(area(h)), 0);
  const netAreaMM2 = Math.max(0, outlineArea - holesArea);

  const outlinePerimeter = perimeterLength(outline);
  const holesPerimeter = (holes ?? []).reduce((sum, h) => sum + perimeterLength(h), 0);
  const perimeterMM = outlinePerimeter + holesPerimeter;

  const metrics = { netAreaMM2, perimeterMM };
  partMetricsCache.set(outline, { holes, metrics });
  return metrics;
}

/**
 * Calculates yield metrics for one specific sheet layout. `squeezeAxis` is
 * `NestResult.squeezeAxis`; a re-imported layout has none, and the remnant's
 * first cut tells it instead — a full-height offcut means it was packed along
 * the width. `remnantsOnShear` cuts the remnant with straight through-cuts
 * only (`remnantStore.remnantsOnShear`); required, so no caller that shows or
 * exports a remnant can leave the shop's setting out.
 */
export function calculateSheetMetrics(
  sheet: NestSheet,
  sheetIndex: number,
  sheetConfig: SheetConfig,
  squeezeAxis: SqueezeAxis | undefined,
  remnantsOnShear: boolean,
): SheetYieldMetrics {
  const grossSheetAreaMM2 = sheetConfig.width * sheetConfig.height;
  const usableWidth = Math.max(0, sheetConfig.width - 2 * sheetConfig.borderGap);
  const usableHeight = Math.max(0, sheetConfig.height - 2 * sheetConfig.borderGap);
  const usableSheetAreaMM2 = usableWidth * usableHeight;

  let netPlacedAreaMM2 = 0;
  let totalPerimeterMM = 0;

  for (const placement of sheet.placements) {
    const outline = geometryCache.get(placement.partId);
    if (!outline) continue;
    const holes = holesCache.get(placement.partId);
    const { netAreaMM2, perimeterMM } = calculatePartMetrics(outline, holes);
    netPlacedAreaMM2 += netAreaMM2;
    totalPerimeterMM += perimeterMM;
  }

  const grossYieldPct = grossSheetAreaMM2 > 0 ? (netPlacedAreaMM2 / grossSheetAreaMM2) * 100 : 0;
  const usableYieldPct = usableSheetAreaMM2 > 0 ? (netPlacedAreaMM2 / usableSheetAreaMM2) * 100 : 0;
  const scrapAreaMM2 = Math.max(0, grossSheetAreaMM2 - netPlacedAreaMM2);

  const remnant = calculateSheetRemnant(
    sheet,
    sheetIndex,
    sheetConfig,
    (id) => geometryCache.get(id),
    netPlacedAreaMM2,
    remnantsOnShear,
  );

  const firstCut = remnant?.cuts[0];
  const axis = squeezeAxis ?? (firstCut ? (firstCut.x1 === firstCut.x2 ? 'width' : 'height') : longerSideAxis(sheetConfig));
  const nestsAlongWidth = axis === 'width';
  const usedLengthMM = remnant
    ? Math.min(nestsAlongWidth ? sheetConfig.width : sheetConfig.height, nestsAlongWidth ? remnant.nestedBounds.maxX : remnant.nestedBounds.maxY)
    : 0;
  const usedStripAreaMM2 = usedLengthMM * (nestsAlongWidth ? sheetConfig.height : sheetConfig.width);
  const usedLengthEfficiencyPct = usedStripAreaMM2 > 0 ? (netPlacedAreaMM2 / usedStripAreaMM2) * 100 : 0;

  const commonCutResult = findSheetCommonCuts(
    sheet,
    sheetIndex,
    (id: string) => geometryCache.get(id),
  );
  const totalCutLengthM = totalPerimeterMM / 1000;
  const commonCutLengthM = commonCutResult.totalCommonLengthMM / 1000;
  const effectiveCutLengthM = Math.max(0, totalCutLengthM - commonCutLengthM);
  const cutSavingsPct = totalCutLengthM > 0 ? (commonCutLengthM / totalCutLengthM) * 100 : 0;

  return {
    sheetIndex,
    totalPlacements: sheet.placements.length,
    netPlacedAreaMM2,
    grossSheetAreaMM2,
    usableSheetAreaMM2,
    grossYieldPct,
    usableYieldPct,
    usedLengthMM,
    usedLengthEfficiencyPct,
    scrapAreaMM2,
    totalCutLengthM,
    commonCutLengthM,
    effectiveCutLengthM,
    cutSavingsPct,
    commonCuts: commonCutResult.commonSegments,
    remnant,
  };
}

/** Computes overall job yield and efficiency metrics across all sheets. */
export function calculateJobMetrics(
  result: NestResult | null,
  sheetConfig: SheetConfig,
  remnantsOnShear: boolean,
): JobYieldMetrics | null {
  if (!result || result.sheets.length === 0) return null;

  const sheetMetrics = result.sheets.map((sheet, index) =>
    calculateSheetMetrics(sheet, index, sheetConfig, result.squeezeAxis, remnantsOnShear),
  );

  const totalPlacedInstances = result.placed;
  const totalRequestedInstances = result.requested;
  const allPlaced = totalPlacedInstances === totalRequestedInstances;

  const totalNetPlacedAreaMM2 = sheetMetrics.reduce((sum, s) => sum + s.netPlacedAreaMM2, 0);
  const totalGrossAreaMM2 = sheetMetrics.reduce((sum, s) => sum + s.grossSheetAreaMM2, 0);
  const totalUsableAreaMM2 = sheetMetrics.reduce((sum, s) => sum + s.usableSheetAreaMM2, 0);
  const totalCutLengthM = sheetMetrics.reduce((sum, s) => sum + s.totalCutLengthM, 0);
  const totalCommonCutLengthM = sheetMetrics.reduce((sum, s) => sum + s.commonCutLengthM, 0);
  const effectiveCutLengthM = Math.max(0, totalCutLengthM - totalCommonCutLengthM);
  const overallCutSavingsPct = totalCutLengthM > 0 ? (totalCommonCutLengthM / totalCutLengthM) * 100 : 0;
  const totalRemnantAreaMM2 = sheetMetrics.reduce((sum, s) => sum + (s.remnant?.totalRemnantAreaMM2 ?? 0), 0);

  const overallGrossYieldPct = totalGrossAreaMM2 > 0 ? (totalNetPlacedAreaMM2 / totalGrossAreaMM2) * 100 : 0;
  const overallUsableYieldPct = totalUsableAreaMM2 > 0 ? (totalNetPlacedAreaMM2 / totalUsableAreaMM2) * 100 : 0;
  const overallRemnantPct = totalGrossAreaMM2 > 0 ? (totalRemnantAreaMM2 / totalGrossAreaMM2) * 100 : 0;
  const overallNetScrapPct = Math.max(0, 100 - overallGrossYieldPct - overallRemnantPct);

  return {
    sheets: sheetMetrics,
    totalSheets: result.sheets.length,
    totalPlacedInstances,
    totalRequestedInstances,
    allPlaced,
    totalNetPlacedAreaMM2,
    totalGrossAreaMM2,
    totalUsableAreaMM2,
    overallGrossYieldPct,
    overallUsableYieldPct,
    totalCutLengthM,
    totalCommonCutLengthM,
    effectiveCutLengthM,
    overallCutSavingsPct,
    totalRemnantAreaMM2,
    overallRemnantPct,
    overallNetScrapPct,
  };
}
