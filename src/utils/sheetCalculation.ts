/**
 * Sheet calculation and auto-provisioning helpers.
 * Estimates the minimum number of sheets needed to pack all requested parts,
 * both before nesting (via area and packing factor) and after nesting
 * (via empirical placement density from NestResult).
 */
import type { NestResult } from '@rapidtool/nest-core';
import type { PartMeta } from '@/stores/nestStore';
import type { SheetState } from '@/stores/sheetStore';
import { nestUnits } from './nestUnits';

/**
 * Conservative packing-efficiency assumption (shelf/BLF-style packing
 * rarely exceeds ~65% real density), shared by both `estimateRequiredSheets`
 * and `recommendSheetSize` as one constant so a future tuning pass only has
 * one number to change, not two that are supposed to agree but could
 * silently drift apart.
 */
const PACKING_EFFICIENCY = 0.65;

/**
 * This app's rotation UI only ever offers axis-aligned right angles
 * (`src/features/quantities/hooks/useQuantities.ts`'s `ALL_RIGHT_ANGLES`) —
 * duplicated as a literal here rather than imported, since `src/utils/` is
 * cross-feature and importing a single feature's hook module back into it
 * would invert the dependency direction (`src/CLAUDE.md`).
 */
const RIGHT_ANGLES = [0, 90, 180, 270];

/**
 * Whether this specific part fits inside a `usableW` x `usableH` area in at
 * least one of ITS OWN allowed rotations — not just "some rotation" in the
 * generic, part-agnostic sense `fitsSheetInSomeRotation` checks. A part
 * locked to 0 degrees that only fits when rotated 90 must not be reported
 * as fitting just because *some* rotation of its bbox would.
 */
function partFitsInOwnAllowedRotation(part: PartMeta, usableW: number, usableH: number): boolean {
  const angles = part.rotationAllowed === 'free' ? RIGHT_ANGLES : part.rotationAllowed;
  for (const angle of angles) {
    // Only 90/270 (mod 180 === 90) swap the axis-aligned bbox extents —
    // 0/180 keep them as-is. Every angle this app offers is a right angle,
    // so this fully covers the real rotation set without needing a general
    // arbitrary-angle bbox-rotation calculation.
    const swapped = (((angle % 180) + 180) % 180) === 90;
    const w = swapped ? part.bbox.height : part.bbox.width;
    const h = swapped ? part.bbox.width : part.bbox.height;
    if (w <= usableW && h <= usableH) return true;
  }
  return false;
}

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
  // A nest-sheet export occupies its whole block, not the sum of its members.
  for (const part of nestUnits(parts)) {
    if (part.quantity <= 0) continue;
    const partW = part.bbox.width + spacing;
    const partH = part.bbox.height + spacing;
    totalPartArea += (partW * partH) * part.quantity;
  }

  // Typical shelf-packing / 2D BLF packing efficiency (~60-70%)
  const estimatedSheets = Math.ceil(totalPartArea / (usableSheetArea * PACKING_EFFICIENCY));

  return Math.max(1, estimatedSheets);
}

export interface SheetSizeOption {
  id: string;
  name: string;
  width: number;
  height: number;
}

export interface SheetSizeRecommendation {
  width: number;
  height: number;
  presetId: string;
  presetName: string;
}

/**
 * Recommends the smallest standard preset that's actually big enough for
 * this job — the inverse of the existing "sheet too small" gate. Without
 * this, nothing stops a user from nesting a handful of small parts onto an
 * oversized sheet and getting a technically correct but mostly-empty result
 * (low gross yield, a huge single remnant band) with no signal that a
 * smaller stock size was available.
 *
 * Checks EVERY requested part against each candidate preset, each in only
 * that part's own allowed rotation(s) — not just the largest part, and not
 * "fits in some generic rotation" — a preset can satisfy the total-area
 * budget and still be physically wrong for a smaller part with a locked
 * orientation, which an area-only or largest-only check would miss.
 *
 * Returns null when nothing needs sizing (no requested parts) or no preset
 * in the given list is big enough for every part — that second case is
 * already covered by the existing `estimateRequiredSheets` "needs more
 * sheets" flow, so this deliberately doesn't invent a custom fallback size.
 */
export function recommendSheetSize(
  parts: PartMeta[],
  spacing: number,
  borderGap: number,
  presets: SheetSizeOption[],
): SheetSizeRecommendation | null {
  const requested = parts.filter((p) => p.quantity > 0);
  if (requested.length === 0) return null;

  let totalFootprintArea = 0;
  for (const part of requested) {
    const w = part.bbox.width + spacing;
    const h = part.bbox.height + spacing;
    totalFootprintArea += w * h * part.quantity;
  }
  if (totalFootprintArea <= 0) return null;

  const requiredUsableArea = totalFootprintArea / PACKING_EFFICIENCY;
  const margin = 2 * Math.max(0, borderGap);

  let best: SheetSizeRecommendation | null = null;
  for (const preset of presets) {
    const usableW = preset.width - margin;
    const usableH = preset.height - margin;
    if (usableW <= 0 || usableH <= 0) continue;
    if (usableW * usableH < requiredUsableArea) continue;
    if (!requested.every((part) => partFitsInOwnAllowedRotation(part, usableW, usableH))) continue;

    const area = preset.width * preset.height;
    if (!best || area < best.width * best.height) {
      best = { width: preset.width, height: preset.height, presetId: preset.id, presetName: preset.name };
    }
  }

  return best;
}
