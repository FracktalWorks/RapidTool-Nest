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
import { shallow } from 'zustand/vanilla/shallow';
import { DashboardLayout, useWorkflowStore } from '@rapidtool/cad-ui';
import { AppHeader } from './AppHeader';
import { ContextOptionsPanel } from '@/components/ContextOptionsPanel';
import { Viewport2D } from '@/components/Viewport2D';
import { WorkflowToolbar } from '@/components/WorkflowToolbar';
import { NEST_WORKFLOW_STEPS } from '@/workflow';
import { useNestStore } from '@/stores/nestStore';
import { useSheetStore, type SheetState } from '@/stores/sheetStore';

const selectSheetConfig = (state: SheetState) => ({
  stockMode: state.stockMode,
  stripWidth: state.stripWidth,
  stripLength: state.stripLength,
  width: state.width,
  height: state.height,
  spacing: state.spacing,
  borderGap: state.borderGap,
  sheetCount: state.sheetCount,
  bendClearance: state.bendClearance,
});

export function AppShell() {
  useEffect(() => {
    useWorkflowStore.getState().configure({
      steps: [...NEST_WORKFLOW_STEPS],
      initialStep: 'import',
    });
  }, []);

  // src/CLAUDE.md's cross-store invalidation rule: a sheet config change
  // must invalidate the last NestResult, same as every nestStore mutation
  // already does for itself — otherwise changing width/height/spacing/etc.
  // after a nest leaves a stale layout on screen instead of forcing a re-nest.
  // Selected down to the config fields with a shallow-equality check (rather
  // than the raw state object) so a `set` call that doesn't actually change
  // any value can't spuriously null out a valid result.
  useEffect(
    () =>
      useSheetStore.subscribe(selectSheetConfig, () => {
        if (useNestStore.getState().result) useNestStore.getState().setResult(null);
      }, { equalityFn: shallow }),
    [],
  );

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
