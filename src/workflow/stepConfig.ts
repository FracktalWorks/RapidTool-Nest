/**
 * Step metadata — labels, descriptions, help text. See docs/PRD.md §7.
 */
import type { NestWorkflowStep } from './steps';

export interface StepMeta {
  label: string;
  shortLabel: string;
  description: string;
  helpText: string;
  skippable: boolean;
}

export const STEP_CONFIG: Record<NestWorkflowStep, StepMeta> = {
  import: {
    label: 'Import Parts',
    shortLabel: 'Import',
    description: 'Upload DXF files and extract closed-loop parts',
    helpText: 'Drag and drop or browse to upload one or more DXF files. Each closed-loop shape inside is extracted as its own part.',
    skippable: false,
  },
  quantities: {
    label: 'Quantities & Rotation',
    shortLabel: 'Quantities',
    description: 'Set how many of each part you need, and whether it can rotate',
    helpText: 'Each part needs a quantity greater than zero to be nested. Rotation allowance controls how the algorithm may reorient a part to save material.',
    skippable: false,
  },
  'sheet-setup': {
    label: 'Sheet Setup',
    shortLabel: 'Sheet',
    description: 'Material sheet size, gaps, and sheet count',
    helpText: 'The sheet must be at least as large as your biggest part. Part gap is the kerf left between placed parts; sheet border gap is the margin reserved along all four sheet edges (clamping allowance, scrap edge material) — parts are never placed inside it.',
    skippable: false,
  },
  nest: {
    label: 'Nest',
    shortLabel: 'Nest',
    description: 'Automatically arrange parts to minimize waste',
    helpText: 'Runs entirely in your browser — there is no backend job queue yet, so very large jobs may be slow.',
    skippable: false,
  },
  review: {
    label: 'Review Results',
    shortLabel: 'Review',
    description: 'See the nested layout and placed/unplaced part counts',
    helpText: 'Check every part was placed before exporting. If settings changed since the last run, re-nest to refresh the layout.',
    skippable: false,
  },
  export: {
    label: 'Export',
    shortLabel: 'Export',
    description: 'Download cut-ready DXF files',
    helpText: 'Single sheet downloads as one DXF; multiple sheets download as a ZIP.',
    skippable: false,
  },
};
