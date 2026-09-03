/**
 * useWorkflow — app-level workflow hook wrapping cad-ui's generic useWorkflowStore.
 */
import { useCallback } from 'react';
import { useWorkflowStore } from '@rapidtool/cad-ui';
import { NEST_WORKFLOW_STEPS, STEP_CONFIG } from '@/workflow';
import type { NestWorkflowStep } from '@/workflow';

export function useWorkflow() {
  const store = useWorkflowStore();

  const currentStep = store.activeStep as NestWorkflowStep;
  const currentStepMeta = currentStep ? STEP_CONFIG[currentStep] : null;

  const goToStep = useCallback((step: NestWorkflowStep) => store.goToStep(step), [store]);

  const nextStep = useCallback(() => {
    if (currentStep) store.completeStep(currentStep);
    store.nextStep();
  }, [store, currentStep]);

  const prevStep = useCallback(() => store.prevStep(), [store]);

  const currentStepIndex = store.getStepIndex(currentStep);

  return {
    currentStep,
    currentStepMeta,
    currentStepIndex,
    totalSteps: NEST_WORKFLOW_STEPS.length,
    steps: NEST_WORKFLOW_STEPS,
    completedSteps: store.completedSteps,
    goToStep,
    nextStep,
    prevStep,
    isFirstStep: currentStepIndex === 0,
    isLastStep: currentStepIndex === NEST_WORKFLOW_STEPS.length - 1,
  };
}
