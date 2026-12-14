/**
 * The stock as each consumer needs it, for both stock modes. A strip (coil)
 * nests as one sheet `length × stripWidth`, its length along x and packed
 * along it; an open strip has `width: Infinity` until the nest adapter
 * (`runNestInWorker`) sizes it to the job. Once nested it is drawn, measured
 * and exported cut off at the layout's used length — the rest stays on the
 * coil, so it is neither stock used nor a remnant.
 */
import { stripCutLength, stripLengthBound, type Part, type Placement, type SheetConfig } from '@rapidtool/nest-core';
import type { SheetState } from '@/stores/sheetStore';

export type StockState = Pick<
  SheetState,
  'stockMode' | 'stripWidth' | 'stripLength' | 'width' | 'height' | 'spacing' | 'borderGap' | 'sheetCount' | 'bendClearance'
>;

/** Inside the border margin: the area a part must fit in some rotation — the sheet-fit gates' rule. */
export function usableStockArea(s: StockState): { width: number; height: number } {
  const config = nestSheetConfig(s);
  return {
    width: Math.max(0, config.width - 2 * s.borderGap),
    height: Math.max(0, config.height - 2 * s.borderGap),
  };
}

/** What the engines nest on. A strip is a single sheet; open, its `width` is `Infinity`. */
export function nestSheetConfig(s: StockState, sheetCount = s.sheetCount): SheetConfig {
  const common = { spacing: s.spacing, borderGap: s.borderGap, bendClearance: s.bendClearance };
  if (s.stockMode === 'strip') return { ...common, width: s.stripLength ?? Infinity, height: s.stripWidth, sheetCount: 1 };
  return { ...common, width: s.width, height: s.height, sheetCount };
}

/**
 * The stock as drawn, measured and exported. A strip with a layout is cut off
 * at `stripCutLength`; without one, it shows at its available length, or —
 * open — `stripLengthBound` of `parts`.
 */
export function stockSheetConfig(s: StockState, placements: Placement[] | null, parts: Part[]): SheetConfig {
  const config = nestSheetConfig(s);
  if (s.stockMode !== 'strip') return config;
  if (placements && placements.length > 0) {
    const width = stripCutLength({ sheets: [{ placements }], requested: placements.length, placed: placements.length }, parts, config);
    return { ...config, width };
  }
  return Number.isFinite(config.width) ? config : { ...config, width: stripLengthBound(parts, config) };
}
