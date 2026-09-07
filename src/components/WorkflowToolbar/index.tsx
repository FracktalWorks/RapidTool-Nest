/**
 * WorkflowToolbar — persistent left-edge icon rail, one icon per workflow
 * step. Matches the sibling RapidTool products' shell layout (Fixture,
 * ShadowBox both have this as DashboardLayout's dedicated `toolbar` slot;
 * Nest never wired it up until now). Uses cad-ui's SidebarIcon/
 * SidebarIconGroup, both already in this package but previously unused.
 *
 * Functionally redundant with WorkflowNavigation's breadcrumb dots (both
 * navigate + respect the same gates) — kept anyway because the rail is
 * always visible regardless of context-panel scroll position, matching
 * the sibling products' shell identity this app was missing.
 */
import { useWorkflow } from '@/hooks/useWorkflow';
import { useWorkflowGates } from '@/hooks/useWorkflowGates';
import { NEST_WORKFLOW_STEPS, STEP_CONFIG, STEP_ICONS } from '@/workflow';
import { SidebarIcon, SidebarIconGroup } from '@rapidtool/cad-ui';

export function WorkflowToolbar() {
  const { currentStep, goToStep } = useWorkflow();
  const { isStepAllowed } = useWorkflowGates();

  return (
    <div className="pt-3">
      <SidebarIconGroup direction="vertical" gap={6}>
        {NEST_WORKFLOW_STEPS.map((id) => {
          const Icon = STEP_ICONS[id];
          const allowed = isStepAllowed(id);
          return (
            <SidebarIcon
              key={id}
              icon={<Icon className="w-5 h-5" />}
              label={STEP_CONFIG[id].label}
              active={id === currentStep}
              disabled={!allowed}
              onClick={() => goToStep(id)}
            />
          );
        })}
      </SidebarIconGroup>
    </div>
  );
}
