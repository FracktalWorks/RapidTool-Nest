import { describe, it, expect } from 'vitest';
import { nestSheetConfig, stockSheetConfig, usableStockArea, type StockState } from '@/utils/stock';
import { estimateRequiredSheets } from '@/utils/sheetCalculation';
import { partTooBigForSheet } from '@/utils/sheetFit';
import { rectOutline, testPart } from './testParts';

const base: StockState = {
  stockMode: 'sheet',
  stripWidth: 400,
  stripLength: null,
  width: 1000,
  height: 2000,
  spacing: 3,
  borderGap: 5,
  sheetCount: 2,
  bendClearance: 0,
};
const strip: StockState = { ...base, stockMode: 'strip' };

describe('stock configs', () => {
  it('a sheet is nested, drawn and gated as configured', () => {
    expect(nestSheetConfig(base)).toEqual({ width: 1000, height: 2000, spacing: 3, borderGap: 5, sheetCount: 2, bendClearance: 0 });
    expect(stockSheetConfig(base, null, [])).toEqual(nestSheetConfig(base));
    expect(usableStockArea(base)).toEqual({ width: 990, height: 1990 });
  });

  it('a strip nests as one sheet, coil width across and the length along x — open until sized', () => {
    expect(nestSheetConfig(strip)).toMatchObject({ width: Infinity, height: 400, sheetCount: 1 });
    expect(nestSheetConfig({ ...strip, stripLength: 3000 })).toMatchObject({ width: 3000, height: 400 });
    expect(usableStockArea(strip)).toEqual({ width: Infinity, height: 390 });
  });

  it('the sheet-fit gate checks a strip across its width only, until a length limit is set', () => {
    const long = [{ ...testPart('long', rectOutline(5000, 300), 1), outline: rectOutline(5000, 300) }];
    const open = usableStockArea(strip);
    expect(partTooBigForSheet(long, open.width, open.height)).toBeNull();
    const limited = usableStockArea({ ...strip, stripLength: 3000 });
    expect(partTooBigForSheet(long, limited.width, limited.height)?.id).toBe('long');
    const narrow = usableStockArea({ ...strip, stripWidth: 250 });
    expect(partTooBigForSheet(long, narrow.width, narrow.height)?.id).toBe('long');
  });

  it('a strip is drawn cut off just past its layout, and at the open bound before one exists', () => {
    const parts = [testPart('a', rectOutline(300, 100), 2)];
    const placements = [
      { partId: 'a', x: 5, y: 5, rotationDeg: 0 },
      { partId: 'a', x: 308, y: 5, rotationDeg: 0 },
    ];
    expect(stockSheetConfig(strip, placements, parts)).toMatchObject({ width: 608 + 5, height: 400 });
    expect(stockSheetConfig(strip, null, parts)).toMatchObject({ width: 2 * 5 + 2 * (100 + 3) });
    expect(stockSheetConfig({ ...strip, stripLength: 3000 }, null, parts)).toMatchObject({ width: 3000 });
  });

  it('a strip never asks for more sheets', () => {
    const parts = [{ ...testPart('a', rectOutline(300, 100), 500) }];
    expect(estimateRequiredSheets(parts, strip, null)).toBe(1);
    expect(estimateRequiredSheets(parts, { ...base, width: 400, height: 400 }, null)).toBeGreaterThan(1);
  });
});
