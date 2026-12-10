import type { NestResult, Part, SheetConfig, SqueezeAxis } from '../types';
import { centroid, rotateAbout } from '../geometry/polygon';
import { remnantAreaOfBoxes, stairArea, type RemnantBox } from '../remnant/remnant';
import { resultSqueezeAxis } from './squeezeAxis';

/**
 * Used lengths closer than this rank as equal and the extent across decides
 * — the same 1 mm band `nestNFP` ranks its own layouts by
 * (`HEIGHT_TIE_EPSILON_MM`). When one part sets the length, every layout
 * ties on it, and only the extent across tells a compact layout from one
 * strung over the whole sheet.
 */
export const USED_LENGTH_TIE_MM = 1;

/** Offcut areas closer than this (1 mm along the smallest reusable remnant side) rank as equal — the band `nestNFP` uses. */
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

/**
 * Negative when `a` is the better layout, positive when `b` is, 0 on a tie:
 * more placed, then fewer sheets. Packed along different axes, used lengths
 * don't compare, so the larger offcut decides, and on a tie the layout packed
 * along the width (a full-height offcut). Packed along the same axis: a
 * shorter last sheet, then — within `USED_LENGTH_TIE_MM` — the larger offcut,
 * the smaller stair area and the narrower layout. Length stays first there:
 * a shorter sheet frees a full-width strip, and ranking a longer layout first
 * on a slightly larger offcut picked layouts the engine's last-sheet settling
 * then did less with.
 */
export function compareNestResultCosts(a: NestResultCost, b: NestResultCost): number {
  if (a.placed !== b.placed) return b.placed - a.placed;
  if (a.sheets !== b.sheets) return a.sheets - b.sheets;
  if (a.squeezeAxis !== b.squeezeAxis) {
    if (Math.abs(a.offcutArea - b.offcutArea) > OFFCUT_TIE_MM2) return b.offcutArea - a.offcutArea;
    return a.squeezeAxis === 'width' ? -1 : 1;
  }
  const length = a.usedLength - b.usedLength;
  if (Math.abs(length) > USED_LENGTH_TIE_MM) return length;
  if (Math.abs(a.offcutArea - b.offcutArea) > OFFCUT_TIE_MM2) return b.offcutArea - a.offcutArea;
  if (Math.abs(a.stairArea - b.stairArea) > OFFCUT_TIE_MM2) return a.stairArea - b.stairArea;
  return a.usedAcross - b.usedAcross || length;
}
