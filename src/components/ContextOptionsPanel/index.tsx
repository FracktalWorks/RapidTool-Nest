/**
 * ContextOptionsPanel — step-based workflow panel. Dispatches to the
 * current step's content component via STEP_COMPONENTS.
 * src/features/CLAUDE.md's registration convention.
 */
import { useMemo } from 'react';
import { Upload, Hash, Ruler, Cog, Eye, Download } from 'lucide-react';
import { useWorkflow } from '@/hooks/useWorkflow';
import { NEST_WORKFLOW_STEPS, STEP_CONFIG, getStepGate } from '@/workflow';
import type { NestWorkflowStep } from '@/workflow';
import { useNestStore } from '@/stores/nestStore';
import { useSheetStore } from '@/stores/sheetStore';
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

  const partCount = useNestStore((s) => s.parts.length);
  const anyQuantityPositive = useNestStore((s) => s.parts.some((p) => p.quantity > 0));
  const nestResultAvailable = useNestStore((s) => s.result !== null && !s.result.failureReason);
  const sheet = useSheetStore((s) => ({ width: s.width, height: s.height }));

  // Phase 0: sheet-fit check against imported parts isn't wired up yet
  // (needs per-part bbox comparison once Step 1 actually produces parts).
  const sheetFitsLargestPart = sheet.width > 0 && sheet.height > 0;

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
          onClick={nextStep}
          disabled={isLastStep}
          className="px-3 py-1.5 text-sm rounded-md bg-primary text-primary-foreground disabled:opacity-40"
        >
          Next
        </button>
      </div>
    </div>
  );
}
