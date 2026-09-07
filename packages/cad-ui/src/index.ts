/**
 * @rapidtool/cad-ui
 *
 * Reusable React components for building RapidTool applications.
 * Copied in from RapidTool-Fixture (Phase 0) and pruned of everything
 * 3D/Three.js-specific — Nest2D is a flat 2D app with no 3D viewport.
 * Dropped on import: controls/ (transform-mode UI), transform/ (3D gizmo),
 * viewport/ (ViewCube, 3D grid), PositionControl/RotationControl/PartThumbnail
 * (3D-coordinate and mesh-thumbnail primitives), transformStore.
 *
 * Features:
 * - Layout: DashboardLayout with configurable header, sidebar, footer
 * - Sidebar: SidebarIcon, SidebarIconGroup for navigation
 * - Toolbar: VerticalToolbar for workflow tools
 * - Panels: CollapsiblePanel for property panels
 * - Loading: LoadingIndicator, LoadingOverlay
 * - Primitives: NumberInput, StepProgress, SkipStep
 * - UI: Button, Badge, Card, Accordion, DropdownMenu (shadcn/Radix-based)
 * - Panels: CollapsiblePanel, WorkflowNavigation
 * - Stores: Selection, Workflow, UI, History state management
 */

// Layout - Dashboard shell with header, sidebar, footer
export * from './layout';

// Sidebar - Icon buttons and navigation groups
export * from './sidebar';

// Toolbar - Vertical/horizontal tool buttons
export * from './toolbar';

// Panels - Collapsible panels, WorkflowNavigation
export * from './panels';

// Loading - Loading indicators and overlays
export * from './loading';

// Primitives - Input components (NumberInput, etc)
export * from './primitives';

// UI - shadcn/Radix-based primitives (Button, Badge, Card, Accordion, DropdownMenu)
export * from './components/ui';

// Stores - Zustand state management
export * from './stores';

// Utils
export * from './utils/utils';
