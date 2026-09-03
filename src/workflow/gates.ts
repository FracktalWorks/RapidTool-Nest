/**
 * Workflow step gates — when a step is allowed and why. Pure functions of
 * a small input slice, so callers can pass narrow selectors instead of
 * subscribing to the whole store (root CLAUDE.md store rules).
 */
import type { NestWorkflowStep } from './steps';

export interface StepGateInputs {
  partCount: number;
  anyQuantityPositive: boolean;
  sheetFitsLargestPart: boolean;
  nestResultAvailable: boolean;
}

export interface StepGate {
  allowed: boolean;
  reason?: string;
}

const ALLOWED: StepGate = { allowed: true };

export function getStepGate(step: NestWorkflowStep, inputs: StepGateInputs): StepGate {
  switch (step) {
    case 'import':
      return ALLOWED;

    case 'quantities':
      return inputs.partCount > 0
        ? ALLOWED
        : { allowed: false, reason: 'Import a part first.' };

    case 'sheet-setup':
      return inputs.anyQuantityPositive
        ? ALLOWED
        : { allowed: false, reason: 'Set a quantity greater than zero for at least one part.' };

    case 'nest':
      return inputs.sheetFitsLargestPart
        ? ALLOWED
        : { allowed: false, reason: 'Sheet is smaller than your largest part.' };

    case 'review':
      return inputs.nestResultAvailable
        ? ALLOWED
        : { allowed: false, reason: 'Run Nest first.' };

    case 'export':
      return inputs.nestResultAvailable
        ? ALLOWED
        : { allowed: false, reason: 'Run Nest first.' };

    default:
      return ALLOWED;
  }
}
