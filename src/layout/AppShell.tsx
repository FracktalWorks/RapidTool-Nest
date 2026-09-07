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
import { RotateCcw } from 'lucide-react';
import { Button, DashboardLayout, useWorkflowStore } from '@rapidtool/cad-ui';
import { RapidToolLogo } from '@/components/RapidToolLogo';
import { ThemeToggle } from '@/components/ThemeToggle';
import { ContextOptionsPanel } from '@/components/ContextOptionsPanel';
import { Viewport2D } from '@/components/Viewport2D';
import { WorkflowToolbar } from '@/components/WorkflowToolbar';
import { useNestStore } from '@/stores/nestStore';
import { useSheetStore } from '@/stores/sheetStore';
import { NEST_WORKFLOW_STEPS } from '@/workflow';

function AppHeader() {
  const handleReset = () => {
    if (!window.confirm('Reset the current session? This clears all imported parts, quantities, and sheet settings.')) {
      return;
    }
    useNestStore.getState().reset();
    useSheetStore.getState().resetSheet();
    useWorkflowStore.getState().reset();
  };

  return (
    <div className="flex items-center justify-between w-full px-4 h-full">
      <div className="flex items-center gap-2">
        <RapidToolLogo size="sm" />
        <Button variant="ghost" size="sm" onClick={handleReset} className="gap-1.5 text-muted-foreground">
          <RotateCcw className="w-3.5 h-3.5" />
          Reset
        </Button>
      </div>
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
