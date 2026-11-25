/**
 * Shared state/derived-values for the Quantities step — previously
 * duplicated independently between the sidebar (`QuantitiesStepContent`)
 * and the main-workspace card grid (`QuantitiesWorkspace`): the same
 * nestStore slice, the same `allCanRotate` derivation, and the same
 * 0/90/180/270 rotation set. One shared hook keeps both surfaces reading
 * the exact same logic instead of two copies that can silently drift
 * (already true of `allCanRotate`'s memoization before this — one surface
 * wrapped it in `useMemo`, the other didn't).
 *
 * `parts` are nesting units: a nest-sheet export is ONE entry (its rigid
 * group, src/utils/nestUnits.ts), and setting its quantity or rotation sets
 * every member together, which is what keeps the block rigid.
 */
import { useCallback, useMemo } from 'react';
import { useNestStore } from '@/stores/nestStore';
import { nestUnits } from '@/utils/nestUnits';

export const ALL_RIGHT_ANGLES = [0, 90, 180, 270];

export function useQuantities() {
  const storeParts = useNestStore((s) => s.parts);
  const setPartQuantity = useNestStore((s) => s.setQuantity);
  const setPartRotationAllowed = useNestStore((s) => s.setRotationAllowed);
  const setAllQuantities = useNestStore((s) => s.setAllQuantities);
  const setAllRotationAllowed = useNestStore((s) => s.setAllRotationAllowed);

  const parts = useMemo(() => nestUnits(storeParts), [storeParts]);

  const memberIds = useCallback((unitId: string): string[] => {
    const all = useNestStore.getState().parts;
    const unit = nestUnits(all).find((u) => u.id === unitId);
    if (!unit?.groupId) return [unitId];
    return all.filter((p) => p.groupId === unit.groupId).map((p) => p.id);
  }, []);

  const setQuantity = useCallback(
    (id: string, quantity: number) => {
      for (const memberId of memberIds(id)) setPartQuantity(memberId, quantity);
    },
    [memberIds, setPartQuantity],
  );
  const setRotationAllowed = useCallback(
    (id: string, rotationAllowed: number[] | 'free') => {
      for (const memberId of memberIds(id)) setPartRotationAllowed(memberId, rotationAllowed);
    },
    [memberIds, setPartRotationAllowed],
  );

  const allCanRotate = useMemo(() => {
    if (parts.length === 0) return false;
    return parts.every((p) => p.rotationAllowed === 'free' || p.rotationAllowed.length > 1);
  }, [parts]);

  return { parts, storeParts, setQuantity, setRotationAllowed, setAllQuantities, setAllRotationAllowed, allCanRotate };
}

/** Per-part rotation-enabled check — same expression `allCanRotate` uses per-part, exposed so both step surfaces render the per-card checkbox state identically. */
export function isRotationEnabled(rotationAllowed: number[] | 'free'): boolean {
  return rotationAllowed === 'free' || rotationAllowed.length > 1;
}
