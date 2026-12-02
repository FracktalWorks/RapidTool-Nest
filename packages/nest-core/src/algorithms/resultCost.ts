import type { NestResult, Part, SheetConfig } from '../types';
import { centroid, rotateAbout } from '../geometry/polygon';

/** What ranks two layouts of the same job — the same priorities `nestNFP` uses internally. */
export interface NestResultCost {
  placed: number;
  sheets: number;
  /** Furthest true-outline extent along the sheet's long axis, over every sheet, in mm from the sheet origin. */
  usedLength: number;
}

/**
 * Cost of `result` for ranking independent runs of the same job (e.g. one
 * per seed): more parts placed, then fewer sheets, then shorter used length.
 * The long axis is the one `nestNFP` packs along: X when the sheet is wider
 * than tall, otherwise Y. Measured on true outlines, rotated about their
 * centroid before translation — the placement convention every consumer uses.
 */
export function nestResultCost(result: NestResult, parts: Part[], sheet: SheetConfig): NestResultCost {
  const axisIsWidth = sheet.width > sheet.height;
  const byId = new Map(parts.map((p) => [p.id, p]));
  let usedLength = 0;
  for (const s of result.sheets) {
    for (const pl of s.placements) {
      const part = byId.get(pl.partId);
      if (!part) continue;
      const pivot = centroid(part.outline);
      for (const p of rotateAbout(part.outline, pl.rotationDeg, pivot)) {
        usedLength = Math.max(usedLength, axisIsWidth ? p.x + pl.x : p.y + pl.y);
      }
    }
  }
  return { placed: result.placed, sheets: result.sheets.length, usedLength };
}

/** Negative when `a` is the better layout, positive when `b` is, 0 on a tie. */
export function compareNestResultCosts(a: NestResultCost, b: NestResultCost): number {
  if (a.placed !== b.placed) return b.placed - a.placed;
  if (a.sheets !== b.sheets) return a.sheets - b.sheets;
  return a.usedLength - b.usedLength;
}
