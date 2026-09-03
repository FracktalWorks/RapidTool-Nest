# `packages/cad-ui/` — Generic UI primitives + workflow scaffolding

Copied in from **RapidTool-Fixture** (Phase 0, per explicit founder direction — the PRD's original plan nominated ShadowBox as the closest architectural analog, superseded), then pruned of every 3D/Three.js module: `controls/`, `transform/`, `viewport/`, `PositionControl`/`RotationControl`/`PartThumbnail` (3D-coordinate and mesh-thumbnail primitives), `transformStore`. Nest has no 3D viewport at all, so none of that applied.

**Important, discovered during the copy — the "single source of truth" framing overstates reality.** Fixture's `cad-ui` has no `WorkflowNavigation`, no shadcn primitives (`Button`/`Accordion`/`Badge`/`DropdownMenu`), and no `branding/` folder — SoftJaws' copy has some of these, ShadowBox's has none either. The three sibling repos' `cad-ui` packages have genuinely diverged, not just theoretically. Don't assume a component documented in another repo's `CLAUDE.md` actually exists here — check `src/` in this package first. Missing pieces this repo needed were built locally in this app's own `src/` instead (`RapidToolLogo.tsx`, `ThemeToggle.tsx`, an inline step-nav in `ContextOptionsPanel`) — see `PROGRESS.md`'s Phase 0 notes for the full list and the promote-later plan.

## Hard rule — what belongs here

A component / hook / store belongs in `cad-ui` if and only if **another RapidTool product would use it unchanged**. The litmus test: would SoftJaws or Fixture import it as-is, without modifying it for their domain?

- **YES** → here.
- **NO** → this app's `src/`.

If you find yourself writing `sheet` or `nestResult` or `partQuantity` in a file under `packages/cad-ui/`, **stop**. It belongs in `src/`, not here.

## What actually lives in this package (verified as of Phase 0 — not aspirational)

- **Layout**: `DashboardLayout` + config types (`layout/`).
- **Sidebar / toolbar**: `SidebarIcon`, `SidebarIconGroup`, `SidebarDivider`, `SidebarSection`, `VerticalToolbar`.
- **Panel primitives**: `CollapsiblePanel`, `LoadingIndicator`, `LoadingOverlay`.
- **Inputs**: `NumberInput`, `StepProgress`, `SkipStep`. (Not here: `PartThumbnail` — dropped, it rendered a 3D mesh preview; a 2D DXF part thumbnail would need a different, SVG-outline-based component, not built yet.)
- **Generic stores** (Zustand): `useWorkflowStore` (configured with Nest's 6 steps at startup, `src/layout/AppShell.tsx`), `useSelectionStore`, `useUIStore`, `useHistoryStore`.
- **Utils**: `cn()`-equivalent helper (`utils/utils.ts`).
- **Not here** (built locally in this app's `src/` instead, see above): shadcn primitives (`Button`/`Accordion`/`Badge`/`DropdownMenu`), branding (`RapidToolLogo`/`ThemeToggle`), `WorkflowNavigation`.

## New candidate for this package — evaluate, don't assume

`docs/PRD.md` §7 flags a **2D pan/zoom viewport** (for step 5, reviewing a nested sheet layout) as the one genuinely new UI surface Nest needs that the 3D-viewport-first siblings don't have. Build it in `src/components/Viewport2D/` first. Promote it to `cad-ui` only once a second RapidTool product actually wants a flat 2D layout viewer — don't pre-emptively generalize a component with exactly one consumer.

## Forbidden imports

| Don't import here | Why |
|---|---|
| `next-themes` or any framework-specific theme adapter | Breaks framework portability. Consumer passes theme values as props. |
| Nest-specific icons (a sheet/part icon) | Generic icons only. Product-specific icons belong in this app's `src/`. |
| Anything from `@/` or `src/...` | Reverse dependency. Never do this. |
| Direct hex colours in components | Use CSS variables (`bg-background`, `text-foreground`, `border-border`). |

## Composition over modification

If this app needs a variation of a `cad-ui` component, wrap it in `src/` — don't edit `cad-ui` to add a Nest-specific prop or branch.
