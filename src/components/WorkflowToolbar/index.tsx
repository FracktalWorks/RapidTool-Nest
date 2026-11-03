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
 *
 * The bottom-pinned account icon + AccountSettings modal mirror the exact
 * placement Fixture/ShadowBox use (profile icon at the foot of this same
 * rail) — Nest had the AuthGate/login flow but never surfaced account info
 * once signed in.
 */
import { useState } from 'react';
import { UserCircle2 } from 'lucide-react';
import { useWorkflow } from '@/hooks/useWorkflow';
import { useWorkflowGates } from '@/hooks/useWorkflowGates';
import { useAuthStore } from '@/stores/authStore';
import { NEST_WORKFLOW_STEPS, STEP_CONFIG, STEP_ICONS } from '@/workflow';
import { SidebarIcon, SidebarIconGroup } from '@rapidtool/cad-ui';
import { AccountSettings } from '@/components/AccountSettings';

export function WorkflowToolbar() {
  const { currentStep, goToStep } = useWorkflow();
  const { isStepAllowed } = useWorkflowGates();
  const logout = useAuthStore((s) => s.logout);
  const [isAccountOpen, setIsAccountOpen] = useState(false);

  const handleLogout = async () => {
    await logout();
    setIsAccountOpen(false);
  };

  return (
    <div className="h-full flex flex-col pt-3">
      <SidebarIconGroup direction="vertical" gap={6} className="flex-1">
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

      <div className="p-3 border-t border-border/50 flex items-center justify-center">
        <SidebarIcon
          icon={<UserCircle2 className="w-4 h-4 opacity-60" />}
          label="Account Settings"
          tooltip="Account Settings"
          onClick={() => setIsAccountOpen(true)}
          size="sm"
        />
      </div>

      <AccountSettings open={isAccountOpen} onOpenChange={setIsAccountOpen} onLogout={handleLogout} />
    </div>
  );
}
