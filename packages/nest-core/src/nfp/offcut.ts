/**
 * The offcut a sheet leaves: its stepped reusable remnant and the area no staircase cut reaches, and how two offcuts rank.
 */
import type { SheetConfig } from '../types';
import { boundingBox, boundingBoxMin } from '../geometry/polygon';
import { remnantAreaOfBoxes, stairArea, type RemnantBox } from '../remnant/remnant';
import { OFFCUT_TIE_MM2 } from '../algorithms/resultCost';
import type { NfpPlacedInstance, NfpSheetState } from './nfpCommon';

/**
 * Offcut the last sheet leaves: the reusable remnant (what the shop keeps)
 * and, to tell apart layouts the two remnant pieces rank equal, the area
 * no staircase cut from the far corner reaches.
 */
export interface OffcutCost {
  remnant: number;
  stair: number;
}

const placedBoxCache = new WeakMap<NfpPlacedInstance, RemnantBox>();

/** True-outline bounding box in sheet coordinates (the search works inside the border gap). */
export function placedBox(p: NfpPlacedInstance, borderGap: number): RemnantBox {
  let box = placedBoxCache.get(p);
  if (!box) {
    const { width, height } = boundingBox(p.trueOutline);
    const min = boundingBoxMin(p.trueOutline);
    box = { minX: min.x, minY: min.y, maxX: min.x + width, maxY: min.y + height };
    placedBoxCache.set(p, box);
  }
  return { minX: box.minX + borderGap, minY: box.minY + borderGap, maxX: box.maxX + borderGap, maxY: box.maxY + borderGap };
}

export function offcutCost(state: NfpSheetState, sheet: SheetConfig): OffcutCost {
  const boxes = state.placed.map((p) => placedBox(p, sheet.borderGap));
  return { remnant: remnantAreaOfBoxes(boxes, sheet), stair: stairArea(boxes) };
}

/** Negative when `a` leaves the better offcut. */
export function compareOffcut(a: OffcutCost, b: OffcutCost): number {
  if (Math.abs(a.remnant - b.remnant) > OFFCUT_TIE_MM2) return b.remnant - a.remnant;
  if (Math.abs(a.stair - b.stair) > OFFCUT_TIE_MM2) return a.stair - b.stair;
  return 0;
}
