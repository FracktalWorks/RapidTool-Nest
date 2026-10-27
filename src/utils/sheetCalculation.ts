/**
 * Sheet calculation and auto-provisioning helpers.
 * Estimates the minimum number of sheets needed to pack all requested parts,
 * both before nesting (via area and packing factor) and after nesting
 * (via empirical placement density from NestResult).
 */
import type { NestResult } from '@rapidtool/nest-core';
import type { PartMeta } from '@/stores/nestStore';
import type { SheetState } from '@/stores/sheetStore';

/**
 * Calculates estimated sheets needed to fit all requested parts.
 * If a prior NestResult exists with partial placement, uses the actual
 * observed placement density per sheet. Otherwise, estimates based on
 * total part bounding area with a conservative packing factor.
 */
export function estimateRequiredSheets(
  parts: PartMeta[],
  sheet: SheetState,
  result?: NestResult | null,
): number {
  const totalRequested = parts.reduce((sum, p) => sum + Math.max(0, p.quantity), 0);
  if (totalRequested === 0) return 1;

  // 1. Empirical estimation if a nest run already placed some parts
  if (result && result.placed > 0 && result.sheets.length > 0) {
    if (result.placed >= result.requested) {
      return result.sheets.length;
    }
    const partsPerSheet = result.placed / result.sheets.length;
    if (partsPerSheet > 0) {
      const estimated = Math.ceil(result.requested / partsPerSheet);
      // Guarantee at least 1 more sheet than currently used
      return Math.max(result.sheets.length + 1, estimated);
    }
  }

  // 2. Pre-nest geometric estimation
  const borderGap = Math.max(0, sheet.borderGap);
  const usableW = Math.max(1, sheet.width - 2 * borderGap);
  const usableH = Math.max(1, sheet.height - 2 * borderGap);
  const usableSheetArea = usableW * usableH;

  const spacing = Math.max(0, sheet.spacing);
  let totalPartArea = 0;
  for (const part of parts) {
    if (part.quantity <= 0) continue;
    const partW = part.bbox.width + spacing;
    const partH = part.bbox.height + spacing;
    totalPartArea += (partW * partH) * part.quantity;
  }

  // Typical shelf-packing / 2D BLF packing efficiency (~60-70%)
  const packingEfficiency = 0.65;
  const estimatedSheets = Math.ceil(totalPartArea / (usableSheetArea * packingEfficiency));

  return Math.max(1, estimatedSheets);
}
