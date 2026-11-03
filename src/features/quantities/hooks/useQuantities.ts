/**
 * Shared state/derived-values for the Quantities step — previously
 * duplicated independently between the sidebar (`QuantitiesStepContent`)
 * and the main-workspace card grid (`QuantitiesWorkspace`): the same
 * nestStore slice, the same `allCanRotate` derivation, and the same
 * 0/90/180/270 rotation set. One shared hook keeps both surfaces reading
 * the exact same logic instead of two copies that can silently drift
 * (already true of `allCanRotate`'s memoization before this — one surface
 * wrapped it in `useMemo`, the other didn't).
 */
import { useMemo } from 'react';
import { useNestStore } from '@/stores/nestStore';

export const ALL_RIGHT_ANGLES = [0, 90, 180, 270];

export function useQuantities() {
  const parts = useNestStore((s) => s.parts);
  const setQuantity = useNestStore((s) => s.setQuantity);
  const setRotationAllowed = useNestStore((s) => s.setRotationAllowed);
  const setAllQuantities = useNestStore((s) => s.setAllQuantities);
  const setAllRotationAllowed = useNestStore((s) => s.setAllRotationAllowed);

  const allCanRotate = useMemo(() => {
    if (parts.length === 0) return false;
    return parts.every((p) => p.rotationAllowed === 'free' || p.rotationAllowed.length > 1);
  }, [parts]);

  return { parts, setQuantity, setRotationAllowed, setAllQuantities, setAllRotationAllowed, allCanRotate };
}

/** Per-part rotation-enabled check — same expression `allCanRotate` uses per-part, exposed so both step surfaces render the per-card checkbox state identically. */
export function isRotationEnabled(rotationAllowed: number[] | 'free'): boolean {
  return rotationAllowed === 'free' || rotationAllowed.length > 1;
}
