import type { NestResult, Part, SheetConfig } from '../types';
import { centroid, rotateAbout } from '../geometry/polygon';

/**
 * Used lengths closer than this rank as equal and the extent across decides
 * — the same 1 mm band `nestNFP` ranks its own layouts by
 * (`HEIGHT_TIE_EPSILON_MM`). When one part sets the length, every layout
 * ties on it, and only the extent across tells a compact layout from one
 * strung over the whole sheet.
 */
export const USED_LENGTH_TIE_MM = 1;

/** What ranks two layouts of the same job — the same priorities `nestNFP` uses internally. */
export interface NestResultCost {
  placed: number;
  sheets: number;
  /**
   * Furthest true-outline extent along the sheet's long axis on the last
   * sheet, in mm from the sheet origin. Earlier sheets are used whole, so the
   * last sheet's offcut is where layouts of the same sheet count differ.
   */
  usedLength: number;
  /** Furthest extent across the other axis on the last sheet. */
  usedAcross: number;
}

/**
 * Cost of `result` for ranking independent runs of the same job (e.g. one
 * per seed). The long axis is the one `nestNFP` packs along: X when the
 * sheet is wider than tall, otherwise Y. Measured on true outlines, rotated
 * about their centroid before translation — the placement convention every
 * consumer uses.
 */
export function nestResultCost(result: NestResult, parts: Part[], sheet: SheetConfig): NestResultCost {
  const axisIsWidth = sheet.width > sheet.height;
  const byId = new Map(parts.map((p) => [p.id, p]));
  let usedLength = 0;
  let usedAcross = 0;
  const last = result.sheets[result.sheets.length - 1];
  for (const pl of last?.placements ?? []) {
    const part = byId.get(pl.partId);
    if (!part) continue;
    const pivot = centroid(part.outline);
    for (const p of rotateAbout(part.outline, pl.rotationDeg, pivot)) {
      const x = p.x + pl.x;
      const y = p.y + pl.y;
      usedLength = Math.max(usedLength, axisIsWidth ? x : y);
      usedAcross = Math.max(usedAcross, axisIsWidth ? y : x);
    }
  }
  return { placed: result.placed, sheets: result.sheets.length, usedLength, usedAcross };
}

/**
 * Negative when `a` is the better layout, positive when `b` is, 0 on a tie:
 * more placed, then fewer sheets, then a shorter last sheet, then — within
 * `USED_LENGTH_TIE_MM` — a narrower one, then the shorter.
 */
export function compareNestResultCosts(a: NestResultCost, b: NestResultCost): number {
  if (a.placed !== b.placed) return b.placed - a.placed;
  if (a.sheets !== b.sheets) return a.sheets - b.sheets;
  const length = a.usedLength - b.usedLength;
  if (Math.abs(length) > USED_LENGTH_TIE_MM) return length;
  return a.usedAcross - b.usedAcross || length;
}
