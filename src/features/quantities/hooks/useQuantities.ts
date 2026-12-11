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

export type RotationMode = 'fixed' | 'right' | 'free';

/** What each choice actually makes the engines try — `candidateRotations` in nest-core is the source of truth. */
export const ROTATION_MODES: { value: RotationMode; label: string; detail: string }[] = [
  { value: 'fixed', label: 'No rotation', detail: 'Nested exactly as drawn.' },
  { value: 'right', label: '90° turns', detail: 'Tries 0°, 90°, 180° and 270°.' },
  {
    value: 'free',
    label: '90° + square-up',
    detail:
      'Tries 0°, 90°, 180° and 270°, and — for a part drawn at a tilt — the same four turns of the angle that squares it up (its tightest bounding rectangle). Finer angle steps packed worse when measured, so they are not tried.',
  },
];

export function rotationMode(rotationAllowed: number[] | 'free'): RotationMode {
  if (rotationAllowed === 'free') return 'free';
  return rotationAllowed.length > 1 ? 'right' : 'fixed';
}

export function rotationAllowedFor(mode: RotationMode): number[] | 'free' {
  if (mode === 'free') return 'free';
  return mode === 'right' ? ALL_RIGHT_ANGLES : [0];
}
