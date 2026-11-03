# `packages/cad-ui/` — Generic UI primitives + workflow scaffolding

Copied in from **RapidTool-Fixture** (Phase 0, per explicit founder direction — the PRD's original plan nominated ShadowBox as the closest architectural analog, superseded), then pruned of every 3D/Three.js module: `controls/`, `transform/`, `viewport/`, `PositionControl`/`RotationControl`/`PartThumbnail` (3D-coordinate and mesh-thumbnail primitives), `transformStore`. Nest has no 3D viewport at all, so none of that applied.

**Important — the "single source of truth" framing overstates reality across the sibling repos.** Fixture's `cad-ui` has no `WorkflowNavigation`, no shadcn primitives (`Button`/`Accordion`/`Badge`/`DropdownMenu`), and no `branding/` folder — its shadcn primitives live app-side and hard-import `next-themes`, making them non-portable as-is. SoftJaws' `cad-ui`, by contrast, built exactly these as framework-agnostic (`Button`/`Badge`/`Accordion`/`DropdownMenu`, `WorkflowNavigation`, `branding/`), with zero `next-themes` coupling — confirmed by direct inspection, not assumed. **This repo ported SoftJaws' versions in (Phase 1), not Fixture's** — don't assume a component documented in Fixture's `CLAUDE.md` exists here; check `src/` in this package first. `RapidToolLogo`/`ThemeToggle` stayed local to this app's own `src/` (already equivalent in spirit — props-driven, no `next-themes` — promoting them gains nothing until a second product needs them).

## Hard rule — what belongs here

A component / hook / store belongs in `cad-ui` if and only if **another RapidTool product would use it unchanged**. The litmus test: would SoftJaws or Fixture import it as-is, without modifying it for their domain?

- **YES** → here.
- **NO** → this app's `src/`.

If you find yourself writing `sheet` or `nestResult` or `partQuantity` in a file under `packages/cad-ui/`, **stop**. It belongs in `src/`, not here.

## What actually lives in this package (verified as of Phase 1 — not aspirational)

**A full-codebase audit (session 29) found roughly a dozen of these exports have zero consumers anywhere in this app's own `src/`.** That's not automatically a bug — per the "Hard rule" above, this package's bar is "would another RapidTool product use it unchanged," not "does Nest currently use it" — but the list below previously read as if everything in it were load-bearing for Nest specifically, which overstated reality. Split accordingly now:

**Actually imported by Nest's `src/`:**
- **Layout**: `DashboardLayout` + config types (`layout/`).
- **Sidebar**: `SidebarIcon`, `SidebarIconGroup` (Nest built its own `src/components/WorkflowToolbar/` on top of these rather than consuming cad-ui's own `VerticalToolbar` — see below).
- **Panel primitives**: `CollapsiblePanel`, `WorkflowNavigation` (ported from SoftJaws — step-progress bar, breadcrumb mini-map, Back/Next nav; takes an optional `nextDisabled`/`nextDisabledReason` pair so a consumer's own workflow gate can block advancing without hijacking the `isLastStep` label logic, and an optional `stepDisabled(id)` predicate for the breadcrumb row).
- **UI** (`components/ui/`, ported from SoftJaws — shadcn/Radix-based, framework-agnostic): `Button` (CVA variants: default/destructive/outline/secondary/ghost/link), `Badge`. `Card`/`CardHeader`/`CardTitle`/`CardDescription`/`CardContent`/`CardFooter` authored fresh here — neither Fixture nor SoftJaws has one in their shared package.
- **Inputs**: `NumberInput`.
- **Loading** (`loading/`): `LoadingOverlay` (+ its `LoadingIndicator` dependency) — used by `src/components/AuthGate.tsx`'s session-check splash, ported in alongside the cross-product auth flow (see root `CLAUDE.md`'s "Cross-product auth").
- **Generic stores** (Zustand): `useWorkflowStore` (configured with Nest's 6 steps at startup, `src/layout/AppShell.tsx`).
- **Utils**: `cn()`-equivalent helper (`utils/utils.ts`).

**Ported from SoftJaws, present and working, but not currently imported by Nest's own `src/` — kept per the Hard rule's "would another product use it" test, not dead-by-mistake:** `Accordion`, `DropdownMenu`, `StepProgress`, `SkipStep`, `VerticalToolbar`, `SidebarDivider`, `SidebarSection`, `useSelectionStore`, `useHistoryStore`. If a future session is tempted to delete these as "dead code," check whether that's actually warranted (another RapidTool product might want them unchanged) before removing — this is a shared design-system package, not application code, so "unused in Nest" and "safe to delete" are not the same question here.

**`useUIStore` — mixed.** `theme`/`panels`/`debug` slices are generic and plausibly reusable the same way the rest of the list above is. Its `viewport` slice (`showGrid`/`showAxes`/`showLabels`/`showWireframe`/`showBoundingBoxes`, `stores/uiStore.ts`) is explicitly 3D-viewport state — the kind of thing Phase 0's "pruned of every 3D/Three.js module" pass (line 3 above) was supposed to catch, and evidently missed, since it directly contradicts this project's own domain convention ("No Z axis, no Three.js scene graph," root `CLAUDE.md`). Worth pruning specifically (not the whole store) the next time this file is touched for an unrelated reason — not done as part of this audit pass since `useUIStore` as a whole is still a plausible candidate for sibling-product reuse and no consumer (Nest or otherwise, in this monorepo) currently reads the `viewport` slice to break.

- **Not here** (still local to this app's own `src/` — see above, promote only once a second product needs them): `RapidToolLogo`, `ThemeToggle`.
- **Known gap**: the `tailwindcss-animate`-style `data-[state=open]:animate-*` transition classes SoftJaws' originals used were dropped (this app's Tailwind v4 CSS-first setup doesn't have that plugin wired up) — Accordion/DropdownMenu open/close instantly instead of sliding/fading. Cosmetic only; add the plugin if it's ever worth the setup. (Affects the ported-but-currently-unused `Accordion`/`DropdownMenu` above, not anything Nest's own UI currently renders.)

## New candidate for this package — evaluate, don't assume

`docs/PRD.md` §7 flags a **2D pan/zoom viewport** (for step 5, reviewing a nested sheet layout) as the one genuinely new UI surface Nest needs that the 3D-viewport-first siblings don't have. Build it in `src/components/Viewport2D/` first. Promote it to `cad-ui` only once a second RapidTool product actually wants a flat 2D layout viewer — don't pre-emptively generalize a component with exactly one consumer.

## Forbidden imports

| Don't import here | Why |
|---|---|
| `next-themes` or any framework-specific theme adapter | Breaks framework portability. Consumer passes theme values as props. |
| Nest-specific icons (a sheet/part icon) | Generic icons only. Product-specific icons belong in this app's `src/`. |
| Anything from `@/` or `src/...` | Reverse dependency. Never do this. |
| Direct hex colours in components | Use CSS variables (`bg-background`, `text-foreground`, `border-border`). |

A hex literal as the **fallback arm of a `var(--token, #hex)` chain** doesn't count as a violation of the rule above — the CSS variable always wins when it's defined (which it always is in a themed consumer app), so the hex never actually renders; it only exists for a context with no theme CSS loaded at all. `NumberInput.tsx`/`sidebar/SidebarIcon.tsx`/etc. use this pattern throughout and it's fine. The real violation — found and fixed in a full-codebase audit (session 29) — is a hex value with **no `var()` wrapper at all**, which genuinely never responds to theme (that was `NumberInput.tsx`'s old `AXIS_COLORS`, a raw `Record<string, string>` of hex literals with zero CSS-variable involvement).

## Composition over modification

If this app needs a variation of a `cad-ui` component, wrap it in `src/` — don't edit `cad-ui` to add a Nest-specific prop or branch.
