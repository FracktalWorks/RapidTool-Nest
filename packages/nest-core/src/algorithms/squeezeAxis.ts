import type { NestResult, Part, SheetConfig, SqueezeAxis } from '../types';
import { centroid } from '../geometry/polygon';

/** The sheet's longer side (`height` on a square sheet) — the axis an engine packs along when it doesn't compare both. */
export function longerSideAxis(sheet: SheetConfig): SqueezeAxis {
  return sheet.width > sheet.height ? 'width' : 'height';
}

/** The axis `result` was packed along; the longer side when the result doesn't say. */
export function resultSqueezeAxis(result: NestResult, sheet: SheetConfig): SqueezeAxis {
  return result.squeezeAxis ?? longerSideAxis(sheet);
}

/**
 * The same job on the sheet turned a quarter turn, so an engine that only
 * packs along its sheet's height packs along the real sheet's width.
 *
 * A placement in the turned frame maps back by turning it a quarter turn
 * clockwise: turned `(u, v)` is real `(v, H − u)`. Each part's rotation drops
 * by 90°, so each part may only take turned rotations 90° above its allowed
 * ones — the real layout then uses exactly the rotations it allows (grain
 * direction included). Parts fill from the real sheet's top-left: no proper
 * rotation maps the turned bottom-left corner to the real one.
 */
export function turnedJob(parts: Part[], sheet: SheetConfig): { parts: Part[]; sheet: SheetConfig } {
  return {
    parts: parts.map((p) => ({
      ...p,
      rotationAllowed: p.rotationAllowed === 'free' ? 'free' : p.rotationAllowed.map((r) => (((r + 90) % 360) + 360) % 360),
    })),
    sheet: { ...sheet, width: sheet.height, height: sheet.width },
  };
}

/**
 * Maps a result nested with `turnedJob` back onto the real sheet. A part
 * turns about its own centroid `c` before translating, so a turned
 * translation `t` becomes `R(−90°)(c + t) + (0, H) − c`.
 */
export function unturnResult(result: NestResult, parts: Part[], sheet: SheetConfig): NestResult {
  const centroids = new Map(parts.map((p) => [p.id, centroid(p.outline)]));
  return {
    ...result,
    sheets: result.sheets.map((s) => ({
      placements: s.placements.map((pl) => {
        const c = centroids.get(pl.partId) ?? { x: 0, y: 0 };
        const u = c.x + pl.x;
        const v = c.y + pl.y;
        return { ...pl, x: v - c.x, y: sheet.height - u - c.y, rotationDeg: (((pl.rotationDeg - 90) % 360) + 360) % 360 };
      }),
    })),
  };
}
