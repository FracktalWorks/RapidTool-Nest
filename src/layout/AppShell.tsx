/**
 * AppShell — main application shell, using DashboardLayout from
 * @rapidtool/cad-ui. Same pattern as SoftJaws' AppShell.tsx.
 *
 * No properties panel — no 3D scene, nothing to put a per-object property
 * inspector on for a flat 2D nesting app. The persistent left toolbar rail
 * IS wired up (WorkflowToolbar), matching Fixture's/ShadowBox's shell —
 * that piece was a real Phase 0 gap, not an intentional 2D-app omission.
 */
import { useEffect } from 'react';
import { DashboardLayout, useWorkflowStore } from '@rapidtool/cad-ui';
import { AppHeader } from './AppHeader';
import { ContextOptionsPanel } from '@/components/ContextOptionsPanel';
import { Viewport2D } from '@/components/Viewport2D';
import { WorkflowToolbar } from '@/components/WorkflowToolbar';
import { NEST_WORKFLOW_STEPS } from '@/workflow';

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
        toolbar: { visible: true, width: 56 },
        contextPanel: { enabled: true, width: 340, collapsedWidth: 48 },
        propertiesPanel: { enabled: false },
        footer: { visible: false },
      }}
      header={<AppHeader />}
      toolbar={<WorkflowToolbar />}
      contextPanel={<ContextOptionsPanel />}
      contextPanelHeader={<span className="font-semibold text-sm">Workflow</span>}
    >
      <Viewport2D />
    </DashboardLayout>
  );
}
