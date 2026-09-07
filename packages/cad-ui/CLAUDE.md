# `packages/cad-ui/` — Generic UI primitives + workflow scaffolding

Copied in from **RapidTool-Fixture** (Phase 0, per explicit founder direction — the PRD's original plan nominated ShadowBox as the closest architectural analog, superseded), then pruned of every 3D/Three.js module: `controls/`, `transform/`, `viewport/`, `PositionControl`/`RotationControl`/`PartThumbnail` (3D-coordinate and mesh-thumbnail primitives), `transformStore`. Nest has no 3D viewport at all, so none of that applied.

**Important — the "single source of truth" framing overstates reality across the sibling repos.** Fixture's `cad-ui` has no `WorkflowNavigation`, no shadcn primitives (`Button`/`Accordion`/`Badge`/`DropdownMenu`), and no `branding/` folder — its shadcn primitives live app-side and hard-import `next-themes`, making them non-portable as-is. SoftJaws' `cad-ui`, by contrast, built exactly these as framework-agnostic (`Button`/`Badge`/`Accordion`/`DropdownMenu`, `WorkflowNavigation`, `branding/`), with zero `next-themes` coupling — confirmed by direct inspection, not assumed. **This repo ported SoftJaws' versions in (Phase 1), not Fixture's** — don't assume a component documented in Fixture's `CLAUDE.md` exists here; check `src/` in this package first. `RapidToolLogo`/`ThemeToggle` stayed local to this app's own `src/` (already equivalent in spirit — props-driven, no `next-themes` — promoting them gains nothing until a second product needs them).

## Hard rule — what belongs here

A component / hook / store belongs in `cad-ui` if and only if **another RapidTool product would use it unchanged**. The litmus test: would SoftJaws or Fixture import it as-is, without modifying it for their domain?

- **YES** → here.
- **NO** → this app's `src/`.

If you find yourself writing `sheet` or `nestResult` or `partQuantity` in a file under `packages/cad-ui/`, **stop**. It belongs in `src/`, not here.

## What actually lives in this package (verified as of Phase 1 — not aspirational)

- **Layout**: `DashboardLayout` + config types (`layout/`).
- **Sidebar / toolbar**: `SidebarIcon`, `SidebarIconGroup`, `SidebarDivider`, `SidebarSection`, `VerticalToolbar`.
- **Panel primitives**: `CollapsiblePanel`, `WorkflowNavigation` (ported from SoftJaws — step-progress bar, breadcrumb mini-map, Back/Next nav; takes an optional `nextDisabled`/`nextDisabledReason` pair so a consumer's own workflow gate can block advancing without hijacking the `isLastStep` label logic, and an optional `stepDisabled(id)` predicate for the breadcrumb row), `LoadingIndicator`, `LoadingOverlay`.
- **UI** (`components/ui/`, ported from SoftJaws — shadcn/Radix-based, framework-agnostic): `Button` (CVA variants: default/destructive/outline/secondary/ghost/link), `Badge`, `Accordion`, `DropdownMenu`. `Card`/`CardHeader`/`CardTitle`/`CardDescription`/`CardContent`/`CardFooter` authored fresh here — neither Fixture nor SoftJaws has one in their shared package.
- **Inputs**: `NumberInput`, `StepProgress`, `SkipStep`. (Not here: `PartThumbnail` — dropped, it rendered a 3D mesh preview; a 2D DXF part thumbnail would need a different, SVG-outline-based component, not built yet.)
- **Generic stores** (Zustand): `useWorkflowStore` (configured with Nest's 6 steps at startup, `src/layout/AppShell.tsx`), `useSelectionStore`, `useUIStore`, `useHistoryStore`.
- **Utils**: `cn()`-equivalent helper (`utils/utils.ts`).
- **Not here** (still local to this app's own `src/` — see above, promote only once a second product needs them): `RapidToolLogo`, `ThemeToggle`.
- **Known gap**: the `tailwindcss-animate`-style `data-[state=open]:animate-*` transition classes SoftJaws' originals used were dropped (this app's Tailwind v4 CSS-first setup doesn't have that plugin wired up) — Accordion/DropdownMenu open/close instantly instead of sliding/fading. Cosmetic only; add the plugin if it's ever worth the setup.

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
