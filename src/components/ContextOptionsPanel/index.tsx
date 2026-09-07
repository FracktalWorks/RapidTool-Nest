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
import { Card, CollapsiblePanel, WorkflowNavigation } from '@rapidtool/cad-ui';
import type { StepDefinition } from '@rapidtool/cad-ui';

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

  const gateById = useMemo(
    () => new Map(NEST_WORKFLOW_STEPS.map((id) => [id, getStepGate(id, gateInputs)])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [partCount, anyQuantityPositive, sheetFitsLargestPart, nestResultAvailable],
  );

  const navSteps: StepDefinition[] = useMemo(
    () =>
      NEST_WORKFLOW_STEPS.map((id) => ({
        id,
        label: STEP_CONFIG[id].shortLabel,
        icon: STEP_ICONS[id],
        skippable: STEP_CONFIG[id].skippable,
      })),
    [],
  );

  if (!currentStep || !currentStepMeta) return null;

  const nextStepId = NEST_WORKFLOW_STEPS[currentStepIndex + 1];
  const nextGate = nextStepId ? getStepGate(nextStepId, gateInputs) : null;
  const nextBlocked = !(nextGate?.allowed ?? true);

  const StepIcon = STEP_ICONS[currentStep];
  const StepContent = STEP_COMPONENTS[currentStep];

  return (
    <div className="flex-1 flex flex-col min-h-0 h-full">
      <div className="p-3 border-b border-border">
        <Card className="p-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-primary/10 border border-primary/20 flex items-center justify-center flex-shrink-0">
              <StepIcon className="w-5 h-5 text-primary" />
            </div>
            <div className="flex-1 min-w-0">
              <h2 className="font-semibold text-lg leading-tight truncate">{currentStepMeta.label}</h2>
              <p className="text-xs text-muted-foreground">{currentStepMeta.description}</p>
            </div>
          </div>
        </Card>
      </div>

      <div className="flex-1 overflow-auto min-h-0">
        <CollapsiblePanel title="Help" defaultOpen={false}>
          <p className="text-xs text-muted-foreground leading-relaxed p-3">{currentStepMeta.helpText}</p>
        </CollapsiblePanel>
        <StepContent />
      </div>

      <WorkflowNavigation
        steps={navSteps}
        currentStep={currentStep}
        completedSteps={completedSteps}
        isFirstStep={isFirstStep}
        isLastStep={isLastStep}
        nextDisabled={nextBlocked}
        nextDisabledReason={nextGate?.reason}
        onNext={nextStep}
        onPrev={prevStep}
        onGoToStep={(id) => goToStep(id as NestWorkflowStep)}
        stepDisabled={(id) => !(gateById.get(id as NestWorkflowStep)?.allowed ?? true)}
        lastStepLabel="Export"
      />
    </div>
  );
}
