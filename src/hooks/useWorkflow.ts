/**
 * useWorkflow — app-level workflow hook wrapping cad-ui's generic useWorkflowStore.
 */
import { useCallback } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useWorkflowStore } from '@rapidtool/cad-ui';
import { NEST_WORKFLOW_STEPS, STEP_CONFIG } from '@/workflow';
import type { NestWorkflowStep } from '@/workflow';

export function useWorkflow() {
  // Selector, not a whole-store subscription (`useWorkflowStore()`) — this
  // hook's consumers (ContextOptionsPanel, WorkflowToolbar) are always
  // mounted, so subscribing to the whole store re-renders both on any
  // workflow-store field change, not just the ones this hook actually uses.
  const { activeStep, completedSteps, goToStep: storeGoToStep, completeStep, nextStep: storeNextStep, prevStep: storePrevStep, getStepIndex } = useWorkflowStore(
    useShallow((s) => ({
      activeStep: s.activeStep,
      completedSteps: s.completedSteps,
      goToStep: s.goToStep,
      completeStep: s.completeStep,
      nextStep: s.nextStep,
      prevStep: s.prevStep,
      getStepIndex: s.getStepIndex,
    })),
  );

  const currentStep = activeStep as NestWorkflowStep;
  const currentStepMeta = currentStep ? STEP_CONFIG[currentStep] : null;

  const goToStep = useCallback((step: NestWorkflowStep) => storeGoToStep(step), [storeGoToStep]);

  const nextStep = useCallback(() => {
    if (currentStep) completeStep(currentStep);
    storeNextStep();
  }, [completeStep, storeNextStep, currentStep]);

  const prevStep = useCallback(() => storePrevStep(), [storePrevStep]);

  const currentStepIndex = getStepIndex(currentStep);

  return {
    currentStep,
    currentStepMeta,
    currentStepIndex,
    totalSteps: NEST_WORKFLOW_STEPS.length,
    steps: NEST_WORKFLOW_STEPS,
    completedSteps,
    goToStep,
    nextStep,
    prevStep,
    isFirstStep: currentStepIndex === 0,
    isLastStep: currentStepIndex === NEST_WORKFLOW_STEPS.length - 1,
  };
}
