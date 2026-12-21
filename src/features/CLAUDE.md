# `src/features/` — Workflow step modules

Each subdirectory here is one of the six workflow steps (`docs/PRD.md` §7). The user's path through the app is a linear walk through them; gates in `src/workflow/gates.ts` (once it exists) enforce ordering — same pattern as SoftJaws' seven steps and Fixture's six.

## The six steps

| # | Dir | Role | Gate to advance |
|---|---|---|---|
| 1 | `import/` | DXF upload, multi-file, part extraction via `nest-core` in a Web Worker (`readDxfInWorker`: Cancel, a time limit per file), per-part thumbnail + dimensions. | ≥1 part imported |
| 2 | `quantities/` | Per-part quantity; per-part or global rotation-allowance setting. | ≥1 part with quantity > 0 |
| 3 | `sheet-setup/` | Sheet width/height, spacing/kerf, sheet count, material preset. | Sheet ≥ largest part's bounding box (nest2d's exact pre-flight check — replicate the error message verbatim: "plate too small, need at least W×H, current is w×h") |
| 4 | `nest/` | Runs the algorithm in Web Workers (root `CLAUDE.md` compute architecture). The other step with a `worker/` adapter, beside `import/`. | Nest completes with ≥1 part placed |
| 5 | `review/` | `Viewport2D` renders the `NestResult`; per-sheet pagination; placed/unplaced readout; re-nest affordance if inputs changed since last run. | — |
| 6 | `export/` | DXF (single) / ZIP (multi-sheet) download; SVG as a stretch goal. | — |

## Mandatory feature shape

```
src/features/<step>/
├── components/<Step>StepContent.tsx     ← imported by ContextOptionsPanel
├── hooks/use<Step>.ts                   ← status + generate() pattern (step 4) or plain state hooks (others)
├── worker/                              ← steps 1 and 4 only — adapter around nest-core, see its CLAUDE.md
├── utils/                               ← step-private helpers
├── data/                                ← step-private static data (e.g. sheet-size presets in sheet-setup/)
└── types.ts                             ← step-local types (optional)
```

## Step-content component pattern

Each `<Step>StepContent.tsx` is the right-panel UI when that step is active. Reads from `nestStore` and/or `sheetStore` via selectors. Calls its hook's `generate()` (step 4) or direct setters (other steps) on user action.

```tsx
export function <Step>StepContent() {
  const { status, error, generate } = use<Step>(); // step 4 only
  const partCount = useNestStore(s => s.parts.length);
  // Store-global, not local `status` — `use<Step>()` has several
  // independent call sites (Nest step, Review step, Viewport2D), so a
  // run started from any one of them must gate every instance's UI.
  const isNestingGlobally = useNestStore(s => s.isNesting);

  const gate = getStepGate('<step>', { partCount /* ... */ });
  const canAdvance = gate.allowed && !isNestingGlobally;

  return ( /* … */ );
}
```

## Compute-hook pattern (Step 4 — the one with real complexity)

`useNest()` returns `{ status, error, generate }` where:
- `status: 'idle' | 'running' | 'success' | 'error'`
- `generate()` is a `useCallback` that:
  1. Picks the engine (`resolveNestAlgorithm`, `src/utils/nestRouting.ts`): `nestNFP` up to `NFP_AUTO_ROUTE_MAX_INSTANCES`, `nestBLF` above it or when Fast Nest is on.
  2. Runs it through the worker adapter (`runNestInWorker`), which streams improving layouts and supports cancel.
  3. Either engine resolves to the same `NestResult` shape (Invariant 1, root `CLAUDE.md`) — `generate()` itself should not care which engine ran once the result lands.
- Validate inputs at the top of `generate()` with specific error messages, matching nest2d's own clarity:
  1. No parts imported.
  2. All quantities are zero.
  3. Sheet smaller than the largest part (should already be gated at step 3, but re-check — belt and suspenders for a value that changed after the gate passed).
  4. `NestResult.failureReason === 'no_solution'` → surface nest2d's exact framing: "no solution found, N of M parts placed."

## Workflow registration

The step is registered in:
1. `src/workflow/steps.ts` — adds to the `NEST_WORKFLOW_STEPS` array.
2. `src/workflow/stepConfig.ts` — labels, description, icon, skippable flag.
3. `src/workflow/gates.ts` — when the step becomes available.
4. `src/components/ContextOptionsPanel/` — maps step id → step content component.

(File names chosen to match SoftJaws' convention exactly — no reason to diverge on naming for something this mechanical.)

## Cache invalidation contract

Step 4 (`nest/`) writes `nestStore.result` on success. Any change to parts, quantities, or sheet config (steps 1–3) must invalidate `nestStore.result = null` via the cross-store subscription described in the root `CLAUDE.md`'s store rules — so step 5 never renders a stale layout against changed inputs. This is the direct analogue of SoftJaws' `jawProfile.generated = false` invalidation.
