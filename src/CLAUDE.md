# `src/` — Application layer

Nest2D domain code. Knows about parts, sheets, quantities, placements, workflow. Imports `cad-ui`, `cad-core`, and `nest-core`, never the reverse.

## Layer-placement decision

Before adding any new file, answer this in order:

```
Pure logic, no React, no DOM?
   ├─ Nesting/DXF domain (would this run in the Node backend job too?) → packages/nest-core/
   ├─ Generic mesh/file/bbox utility (would PCB/Fixture/SoftJaws also use it?) → packages/cad-core/
   └─ Nest2D UI-adjacent, not portable                                → src/features/<step>/utils/

React component or hook?
   ├─ Zero domain knowledge (Button, NumberInput, ViewCube, cn, generic stores)
   │                                            → packages/cad-ui/
   └─ Mentions parts / sheet / nest / placement → src/

   Inside src/:
   ├─ Workflow step UI       → src/features/<step>/components/
   ├─ Workflow step logic    → src/features/<step>/hooks/
   ├─ Workflow step worker adapter → src/features/<step>/worker/
   ├─ Domain Zustand store   → src/stores/
   ├─ 2D viewport component  → src/components/Viewport2D/
   ├─ Cross-feature utility  → src/utils/
   └─ Layout wiring          → src/layout/
```

## Dependency direction — never reverse

```
src/  →  @rapidtool/cad-ui  →  (nothing else in this repo)
src/  →  @rapidtool/cad-core (narrow: downloadFile, bbox math only — see that package's CLAUDE.md)
src/  →  @rapidtool/nest-core (DXF I/O, polygon math, nesting algorithms)
```

`nest-core` has **zero** dependency on `cad-ui` or `cad-core` — it must stay isomorphic enough to also run inside `RapidTool-Backend`'s Node job runner (see `packages/nest-core/CLAUDE.md`).

**Forbidden imports** (once a verifier exists, it scans for these):
- `@rapidtool/nest-core` importing anything React, DOM-only, or from `cad-ui`/`cad-core`.
- `@rapidtool/cad-ui` importing `next-themes` or any framework binding (must stay framework-agnostic).
- `@rapidtool/*` importing `@/...` or `src/...`.
- `src/features/A` importing from `src/features/B` (cross-feature coupling).

## Feature module shape

Every `src/features/<step>/` follows:
```
src/features/<step>/
├── components/   React UI for the step
├── hooks/        Step-local hooks (e.g. useNest)
├── worker/       Web-worker adapter entry (step 4 only — thin wrapper around nest-core)
├── utils/        Pure helpers private to the step
├── data/         Static catalogs / presets (optional — e.g. sheet material presets)
└── types.ts      Step-local types (optional)
```

Step UI is registered in `src/components/ContextOptionsPanel/` via a `STEP_COMPONENTS` map — same pattern as SoftJaws.

## Hot path — what runs when (once built)

```
DXF upload
  → parse via nest-core (main thread for small files; worker for large ones)
  → geometryCache.set(partId, polygons) + nestStore.addPart(meta)
  → PartList renders extracted parts, quantities, thumbnails
  → User sets quantities + rotation allowance
  → User configures sheet (width/height/spacing/sheet count) → sheetStore
  → User clicks "Nest"
    → useNest() picks client-worker or backend-job path (complexity threshold)
    → Both paths converge on writing a NestResult (Invariant 1) to nestStore
  → Viewport2D renders the NestResult, per-sheet paging, placed/unplaced readout
  → User clicks "Export"
    → useExport reads the NestResult, writes DXF per sheet (+ ZIP if multi-sheet)
```

## Store rules

- One concern per store file. Domain stores: `nestStore` (parts, quantities, results), `sheetStore` (sheet config — mirrors SoftJaws' `viseStore` role as the global config downstream steps depend on). Generic stores (workflow, selection, UI, history) live in `cad-ui`.
- All stores use Zustand + Immer + devtools middleware (match sibling convention).
- `geometryCache` (module-level `Map<partId, Polygon[]>`) holds actual outline data — Invariant 2 in the root `CLAUDE.md`. Every `addPart` MUST pair with `geometryCache.set`; every `removePart` MUST pair with `geometryCache.delete`.
- Cross-store invalidation (e.g. `sheetStore` change → `nestStore.result = null`, forcing a re-nest) lives in the app shell via store subscription — same pattern as SoftJaws' `AppShell.tsx`.

## "Would another RapidTool product need this?" test

If yes and it's generic UI → `cad-ui`. If yes and it's generic mesh/file logic → `cad-core`. If it's nesting/DXF-specific but would also run server-side → `nest-core`. If none of those → `src/`.
