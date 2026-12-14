import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { Placement, SheetConfig } from '@rapidtool/nest-core';
import { useSheetStore } from '@/stores/sheetStore';
import { useNestStore } from '@/stores/nestStore';
import { buildFullParts } from '@/stores/buildFullParts';
import { stockSheetConfig, type StockState } from '@/utils/stock';

export function useStockState(): StockState {
  return useSheetStore(
    useShallow((s) => ({
      stockMode: s.stockMode,
      stripWidth: s.stripWidth,
      stripLength: s.stripLength,
      width: s.width,
      height: s.height,
      spacing: s.spacing,
      borderGap: s.borderGap,
      sheetCount: s.sheetCount,
      bendClearance: s.bendClearance,
    })),
  );
}

/** The stock as drawn, measured and exported (`stockSheetConfig`); `placements` is the strip's layout, when there is one. */
export function useStockSheet(placements: Placement[] | null): SheetConfig {
  const stock = useStockState();
  const parts = useNestStore((s) => s.parts);
  return useMemo(
    () => stockSheetConfig(stock, placements, stock.stockMode === 'strip' ? buildFullParts(parts.filter((p) => p.quantity > 0)) : []),
    [stock, placements, parts],
  );
}
