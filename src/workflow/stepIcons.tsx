/**
 * Per-step icons — shared between ContextOptionsPanel's header/breadcrumbs
 * and the persistent left-edge WorkflowToolbar (src/components/WorkflowToolbar),
 * so both surfaces agree on which icon represents which step.
 */
import { Upload, Hash, Ruler, Cog, Eye, Download } from 'lucide-react';
import type { NestWorkflowStep } from './steps';

export const STEP_ICONS: Record<NestWorkflowStep, React.FC<{ className?: string }>> = {
  import: Upload,
  quantities: Hash,
  'sheet-setup': Ruler,
  nest: Cog,
  review: Eye,
  export: Download,
};
