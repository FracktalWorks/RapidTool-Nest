export const NEST_WORKFLOW_STEPS = [
  'import',
  'quantities',
  'sheet-setup',
  'nest',
  'review',
  'export',
] as const;

export type NestWorkflowStep = (typeof NEST_WORKFLOW_STEPS)[number];
