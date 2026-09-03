/**
 * AppShell — main application shell, using DashboardLayout from
 * @rapidtool/cad-ui. Same pattern as SoftJaws' AppShell.tsx; no toolbar or
 * properties panel yet (no 3D scene, nothing to put in them for Phase 0).
 */
import { useEffect } from 'react';
import { DashboardLayout, useWorkflowStore } from '@rapidtool/cad-ui';
import { RapidToolLogo } from '@/components/RapidToolLogo';
import { ThemeToggle } from '@/components/ThemeToggle';
import { ContextOptionsPanel } from '@/components/ContextOptionsPanel';
import { Viewport2D } from '@/components/Viewport2D';
import { NEST_WORKFLOW_STEPS } from '@/workflow';

function AppHeader() {
  return (
    <div className="flex items-center justify-between w-full px-4 h-full">
      <RapidToolLogo size="sm" />
      <ThemeToggle />
    </div>
  );
}

export function AppShell() {
  useEffect(() => {
    useWorkflowStore.getState().configure({
      steps: [...NEST_WORKFLOW_STEPS],
      initialStep: 'import',
    });
  }, []);

  return (
    <DashboardLayout
      config={{
        header: { height: 56, visible: true },
        toolbar: { visible: false },
        contextPanel: { enabled: true, width: 340, collapsedWidth: 48 },
        propertiesPanel: { enabled: false },
        footer: { visible: false },
      }}
      header={<AppHeader />}
      contextPanel={<ContextOptionsPanel />}
      contextPanelHeader={<span className="font-semibold text-sm">Workflow</span>}
    >
      <Viewport2D />
    </DashboardLayout>
  );
}
