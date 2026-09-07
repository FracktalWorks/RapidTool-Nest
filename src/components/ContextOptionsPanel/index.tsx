/**
 * ContextOptionsPanel — step-based workflow panel. Dispatches to the
 * current step's content component via STEP_COMPONENTS.
 * src/features/CLAUDE.md's registration convention.
 */
import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Upload, Hash, Ruler, Cog, Eye, Download } from 'lucide-react';
import { useWorkflow } from '@/hooks/useWorkflow';
import { NEST_WORKFLOW_STEPS, STEP_CONFIG, getStepGate } from '@/workflow';
import type { NestWorkflowStep } from '@/workflow';
import { useNestStore } from '@/stores/nestStore';
import { useSheetStore } from '@/stores/sheetStore';
import { fitsSheetInSomeRotation, largestByMaxDimension } from '@/utils/sheetFit';
import { CollapsiblePanel, StepProgress } from '@rapidtool/cad-ui';

import { ImportStepContent } from '@/features/import/components/ImportStepContent';
import { QuantitiesStepContent } from '@/features/quantities/components/QuantitiesStepContent';
import { SheetSetupStepContent } from '@/features/sheet-setup/components/SheetSetupStepContent';
import { NestStepContent } from '@/features/nest/components/NestStepContent';
import { ReviewStepContent } from '@/features/review/components/ReviewStepContent';
import { ExportStepContent } from '@/features/export/components/ExportStepContent';

const STEP_ICONS: Record<NestWorkflowStep, React.FC<{ className?: string }>> = {
  import: Upload,
  quantities: Hash,
  'sheet-setup': Ruler,
  nest: Cog,
  review: Eye,
  export: Download,
};

const STEP_COMPONENTS: Record<NestWorkflowStep, React.FC> = {
  import: ImportStepContent,
  quantities: QuantitiesStepContent,
  'sheet-setup': SheetSetupStepContent,
  nest: NestStepContent,
  review: ReviewStepContent,
  export: ExportStepContent,
};

export function ContextOptionsPanel() {
  const {
    currentStep,
    currentStepMeta,
    currentStepIndex,
    totalSteps,
    completedSteps,
    isFirstStep,
    isLastStep,
    nextStep,
    prevStep,
    goToStep,
  } = useWorkflow();

  const parts = useNestStore((s) => s.parts);
  const nestResultAvailable = useNestStore((s) => s.result !== null && !s.result.failureReason);
  const sheet = useSheetStore(useShallow((s) => ({ width: s.width, height: s.height })));

  const partCount = parts.length;
  const requestedParts = useMemo(() => parts.filter((p) => p.quantity > 0), [parts]);
  const anyQuantityPositive = requestedParts.length > 0;

  // Real bbox check (src/utils/sheetFit.ts) — same logic useNest's
  // belt-and-suspenders re-check uses, so the gate and the algorithm never
  // disagree about what "too small" means.
  const sheetFitsLargestPart = useMemo(() => {
    const largest = largestByMaxDimension(requestedParts);
    return largest ? fitsSheetInSomeRotation(largest.bbox, sheet.width, sheet.height) : true;
  }, [requestedParts, sheet.width, sheet.height]);

  const gateInputs = { partCount, anyQuantityPositive, sheetFitsLargestPart, nestResultAvailable };

  const stepList = useMemo(
    () =>
      NEST_WORKFLOW_STEPS.map((id) => ({
        id,
        meta: STEP_CONFIG[id],
        gate: getStepGate(id, gateInputs),
      })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [partCount, anyQuantityPositive, sheetFitsLargestPart, nestResultAvailable],
  );

  if (!currentStep || !currentStepMeta) return null;

  const nextStepId = NEST_WORKFLOW_STEPS[currentStepIndex + 1];
  const nextGate = nextStepId ? getStepGate(nextStepId, gateInputs) : null;
  const nextDisabled = isLastStep || !(nextGate?.allowed ?? true);

  const StepIcon = STEP_ICONS[currentStep];
  const StepContent = STEP_COMPONENTS[currentStep];

  return (
    <div className="flex-1 flex flex-col min-h-0 h-full">
      <div className="p-4 border-b border-border">
        <div className="flex items-center gap-3 mb-2">
          <div className="w-10 h-10 rounded-lg bg-primary/10 border border-primary/20 flex items-center justify-center flex-shrink-0">
            <StepIcon className="w-5 h-5 text-primary" />
          </div>
          <div className="flex-1">
            <h2 className="font-semibold text-lg leading-tight">{currentStepMeta.label}</h2>
            <p className="text-xs text-muted-foreground">{currentStepMeta.description}</p>
          </div>
        </div>
        <StepProgress
          currentStep={currentStepIndex + 1}
          totalSteps={totalSteps}
          completedCount={completedSteps.length}
          barHeight={6}
        />
      </div>

      <div className="flex-1 overflow-auto min-h-0">
        <CollapsiblePanel title="Help" defaultOpen={false}>
          <p className="text-xs text-muted-foreground leading-relaxed p-3">{currentStepMeta.helpText}</p>
        </CollapsiblePanel>
        <StepContent />
      </div>

      {/* Minimal Phase 0 step nav — no shared WorkflowNavigation exists in
          the cad-ui copied from Fixture; build a real one here or promote
          to cad-ui once a second product wants it. */}
      <div className="p-3 border-t border-border flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={prevStep}
          disabled={isFirstStep}
          className="px-3 py-1.5 text-sm rounded-md border border-border disabled:opacity-40"
        >
          Back
        </button>
        <div className="flex gap-1">
          {stepList.map(({ id, gate }) => (
            <button
              key={id}
              type="button"
              onClick={() => gate.allowed && goToStep(id)}
              disabled={!gate.allowed}
              title={gate.allowed ? STEP_CONFIG[id].label : gate.reason}
              className={`w-2 h-2 rounded-full ${
                id === currentStep ? 'bg-primary' : gate.allowed ? 'bg-border' : 'bg-border/40'
              }`}
            />
          ))}
        </div>
        <button
          type="button"
          onClick={() => !nextDisabled && nextStep()}
          disabled={nextDisabled}
          title={nextGate && !nextGate.allowed ? nextGate.reason : undefined}
          className="px-3 py-1.5 text-sm rounded-md bg-primary text-primary-foreground disabled:opacity-40"
        >
          Next
        </button>
      </div>
    </div>
  );
}
