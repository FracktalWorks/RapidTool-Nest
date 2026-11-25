/**
 * useWorkflowGates — the real gate computation (bbox sheet-fit check, part/
 * quantity/result state) shared by ContextOptionsPanel's Next button /
 * breadcrumbs and WorkflowToolbar's persistent icon rail. Pulled out once a
 * second consumer needed the exact same logic, so the two can't drift apart
 * the way ContextOptionsPanel's Next button and step-dots once did.
 */
import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { NEST_WORKFLOW_STEPS, getStepGate } from '@/workflow';
import type { NestWorkflowStep } from '@/workflow';
import { useNestStore } from '@/stores/nestStore';
import { useSheetStore } from '@/stores/sheetStore';
import { fitsSheetInSomeRotation, largestByMaxDimension } from '@/utils/sheetFit';
import { nestUnits } from '@/utils/nestUnits';

export function useWorkflowGates() {
  const parts = useNestStore((s) => s.parts);
  const nestResultAvailable = useNestStore((s) => s.result !== null && !s.result.failureReason);
  const sheet = useSheetStore(useShallow((s) => ({ width: s.width, height: s.height, borderGap: s.borderGap })));

  const partCount = parts.length;
  const requestedParts = useMemo(() => parts.filter((p) => p.quantity > 0), [parts]);
  const anyQuantityPositive = requestedParts.length > 0;

  // Real bbox check (src/utils/sheetFit.ts) — same logic useNest's
  // belt-and-suspenders re-check uses, so the gate and the algorithm never
  // disagree about what "too small" means. Checked against the usable area
  // (inside the border gap), matching what nestBLF itself places into.
  const sheetFitsLargestPart = useMemo(() => {
    const largest = largestByMaxDimension(nestUnits(requestedParts));
    const usableWidth = Math.max(0, sheet.width - 2 * sheet.borderGap);
    const usableHeight = Math.max(0, sheet.height - 2 * sheet.borderGap);
    return largest ? fitsSheetInSomeRotation(largest.bbox, usableWidth, usableHeight) : true;
  }, [requestedParts, sheet.width, sheet.height, sheet.borderGap]);

  const gateInputs = { partCount, anyQuantityPositive, sheetFitsLargestPart, nestResultAvailable };

  const gateById = useMemo(
    () => new Map(NEST_WORKFLOW_STEPS.map((id) => [id, getStepGate(id, gateInputs)])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [partCount, anyQuantityPositive, sheetFitsLargestPart, nestResultAvailable],
  );

  return {
    gateById,
    isStepAllowed: (id: NestWorkflowStep) => gateById.get(id)?.allowed ?? true,
  };
}
