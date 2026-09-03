# `packages/cad-ui/` — Generic UI primitives + workflow scaffolding

This package is copied from a sibling RapidTool product (ShadowBox is the closest architectural analog — browser-only, worker-driven, flat-input-to-manufacturable-output) as the Phase 0 starting point, then kept in sync with the family's shared conventions. It is the same single source of truth for generic, reusable UI across the RapidTool product family (Fixture, SoftJaws, ShadowBox, Nest2D) — not a fork with Nest2D-specific edits baked in.

## Hard rule — what belongs here

A component / hook / store belongs in `cad-ui` if and only if **another RapidTool product would use it unchanged**. The litmus test: would SoftJaws or Fixture import it as-is, without modifying it for their domain?

- **YES** → here.
- **NO** → this app's `src/`.

If you find yourself writing `sheet` or `nestResult` or `partQuantity` in a file under `packages/cad-ui/`, **stop**. It belongs in `src/`, not here.

## What lives in this package (inherited from siblings — keep in sync, don't drift needlessly)

- **UI primitives** (shadcn/Radix-based): `Button`, `DropdownMenu`, `Accordion`, `Badge`, `cn()`.
- **Branding**: `RapidToolLogo`, `ThemeToggle` (framework-agnostic — receives `theme`/`setTheme` as props).
- **Layout**: `DashboardLayout` + config types, `useDashboardLayout`.
- **Sidebar / toolbar**: `SidebarIcon`, `SidebarIconGroup`, `SidebarDivider`, `SidebarSection`, `VerticalToolbar`.
- **Panel primitives**: `CollapsiblePanel`, `LoadingIndicator`, `LoadingOverlay`.
- **Inputs**: `NumberInput`, `PartThumbnail`, `StepProgress`, `SkipStep`.
- **Generic stores** (Zustand): `useWorkflowStore` (configure Nest2D's 6 steps at startup), `useSelectionStore`, `useUIStore`, `useHistoryStore`.

## New candidate for this package — evaluate, don't assume

`docs/PRD.md` §7 flags a **2D pan/zoom viewport** (for step 5, reviewing a nested sheet layout) as the one genuinely new UI surface Nest2D needs that the 3D-viewport-first siblings don't have. Build it in `src/components/Viewport2D/` first. Promote it to `cad-ui` only once a second RapidTool product actually wants a flat 2D layout viewer — don't pre-emptively generalize a component with exactly one consumer.

## Forbidden imports

| Don't import here | Why |
|---|---|
| `next-themes` or any framework-specific theme adapter | Breaks framework portability. Consumer passes theme values as props. |
| Nest2D-specific icons (a sheet/part icon) | Generic icons only. Product-specific icons belong in this app's `src/`. |
| Anything from `@/` or `src/...` | Reverse dependency. Never do this. |
| Direct hex colours in components | Use CSS variables (`bg-background`, `text-foreground`, `border-border`). |

## Composition over modification

If this app needs a variation of a `cad-ui` component, wrap it in `src/` — don't edit `cad-ui` to add a Nest2D-specific prop or branch.
