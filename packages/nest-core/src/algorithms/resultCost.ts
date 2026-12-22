import type { NestResult, Part, SheetConfig, SqueezeAxis } from '../types';
import { centroid, rotateAbout } from '../geometry/polygon';
import { remnantAreaOfBoxes, stairArea, type RemnantBox } from '../remnant/remnant';
import { resultSqueezeAxis } from './squeezeAxis';

/**
 * Width of the used-length buckets `compareNestResultCosts` ranks by, inside
 * which the offcut and then the extent across decide — the size of the 1 mm
 * band `nestNFP` ranks its own layouts by (`HEIGHT_TIE_EPSILON_MM`). When one
 * part sets the length, every layout ties on it, and only what's beside that
 * part tells a compact layout from one strung over the whole sheet.
 */
export const USED_LENGTH_TIE_MM = 1;

/** 1 mm along the smallest reusable remnant side: offcut areas closer than this tie in `nestNFP`'s own ranking, and `compareNestResultCosts` ranks offcut and stair areas in buckets this wide. */
export const OFFCUT_TIE_MM2 = 100;

/** What ranks two layouts of the same job — the same priorities `nestNFP` uses internally. */
export interface NestResultCost {
  placed: number;
  sheets: number;
  /** The axis the layout was packed along — `usedLength` is measured on it. */
  squeezeAxis: SqueezeAxis;
  /**
   * Furthest true-outline extent along `squeezeAxis` on the last sheet, in mm
   * from the sheet origin. Earlier sheets are used whole, so the last sheet's
   * offcut is where layouts of the same sheet count differ.
   */
  usedLength: number;
  /** Reusable remnant area the last sheet leaves (`calculateSheetRemnant`'s pieces, machine-cut), mm². */
  offcutArea: number;
  /** Area on the last sheet no staircase cut from its far corner reaches (`stairArea`), mm² — decides between equal offcuts. */
  stairArea: number;
  /** Furthest extent across the other axis on the last sheet. */
  usedAcross: number;
}

/**
 * Cost of `result` for ranking independent runs of the same job (e.g. one
 * per seed or one per squeeze axis). Measured on true outlines, rotated
 * about their centroid before translation — the placement convention every
 * consumer uses.
 */
export function nestResultCost(result: NestResult, parts: Part[], sheet: SheetConfig): NestResultCost {
  const squeezeAxis = resultSqueezeAxis(result, sheet);
  const axisIsWidth = squeezeAxis === 'width';
  const byId = new Map(parts.map((p) => [p.id, p]));
  const boxes: RemnantBox[] = [];
  const last = result.sheets[result.sheets.length - 1];
  for (const pl of last?.placements ?? []) {
    const part = byId.get(pl.partId);
    if (!part) continue;
    const pivot = centroid(part.outline);
    const box: RemnantBox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const p of rotateAbout(part.outline, pl.rotationDeg, pivot)) {
      box.minX = Math.min(box.minX, p.x + pl.x);
      box.minY = Math.min(box.minY, p.y + pl.y);
      box.maxX = Math.max(box.maxX, p.x + pl.x);
      box.maxY = Math.max(box.maxY, p.y + pl.y);
    }
    boxes.push(box);
  }
  const usedLength = Math.max(0, ...boxes.map((b) => (axisIsWidth ? b.maxX : b.maxY)));
  const usedAcross = Math.max(0, ...boxes.map((b) => (axisIsWidth ? b.maxY : b.maxX)));
  return {
    placed: result.placed,
    sheets: result.sheets.length,
    squeezeAxis,
    offcutArea: remnantAreaOfBoxes(boxes, sheet),
    stairArea: stairArea(boxes),
    usedLength,
    usedAcross,
  };
}

/** Centred on whole multiples of `band`: a part flush with the border sets a whole-millimetre length, and float noise around one must not straddle an edge. */
function bucket(value: number, band: number): number {
  return Math.floor(value / band + 0.5);
}

/**
 * Negative when `a` is the better layout, positive when `b` is, 0 on a tie:
 * more placed, then fewer sheets. Packed along the same axis: a shorter last
 * sheet, then — in the same `USED_LENGTH_TIE_MM` bucket — the larger offcut,
 * the smaller stair area (`OFFCUT_TIE_MM2` buckets), the narrower layout and
 * the shorter one. Length stays first there: a shorter sheet frees a
 * full-width strip, and ranking a longer layout first on a slightly larger
 * offcut picked layouts the engine's last-sheet settling then did less with.
 *
 * Buckets, not "closer than the band ties": that tie isn't transitive (0,
 * 0.8 and 1.6 mm each tie with the next only), so three layouts could each
 * rank above the next, and which one a run kept depended on the order its
 * searches reported in. Over layouts packed along one axis this is a strict
 * weak order.
 *
 * Packed along different axes, used lengths don't compare, so the larger
 * offcut decides, and within `OFFCUT_TIE_MM2` the layout packed along the
 * width (a full-height offcut). No single order can rank by offcut across
 * axes and by length first along one, so compare the best layout of each
 * axis this way, as `nestBLF` and the app's layout picker do.
 */
export function compareNestResultCosts(a: NestResultCost, b: NestResultCost): number {
  if (a.placed !== b.placed) return b.placed - a.placed;
  if (a.sheets !== b.sheets) return a.sheets - b.sheets;
  if (a.squeezeAxis !== b.squeezeAxis) {
    if (Math.abs(a.offcutArea - b.offcutArea) > OFFCUT_TIE_MM2) return b.offcutArea - a.offcutArea;
    return a.squeezeAxis === 'width' ? -1 : 1;
  }
  return bucket(a.usedLength, USED_LENGTH_TIE_MM) - bucket(b.usedLength, USED_LENGTH_TIE_MM)
    || bucket(b.offcutArea, OFFCUT_TIE_MM2) - bucket(a.offcutArea, OFFCUT_TIE_MM2)
    || bucket(a.stairArea, OFFCUT_TIE_MM2) - bucket(b.stairArea, OFFCUT_TIE_MM2)
    || a.usedAcross - b.usedAcross
    || a.usedLength - b.usedLength;
}
