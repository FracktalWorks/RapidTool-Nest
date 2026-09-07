# RapidTool-Nest — Progress

**Last updated:** 2026-09-07 (session 4)
**Branch:** `main`
**This file is the project's memory across sessions until the project ships.** Read it before claiming any step is done; update it proactively after any meaningful change (`/progress` runs the checklist). If this file and a `CLAUDE.md` disagree, this file wins for *current status* — but flag the mismatch so the `CLAUDE.md` gets corrected too.

---

## Where things stand, in one line

Phase 0 is done. Phase 1 is close to the full core loop: Steps 1–5 are all real now (DXF parsing, quantities/rotation, sheet setup + gate, BLF nesting, and a real SVG 2D viewport), `cad-ui` finally has real UI primitives (Button/Badge/Card/Accordion/DropdownMenu/WorkflowNavigation, ported from SoftJaws) instead of raw Tailwind-on-native-elements everywhere, and the whole workflow has been hand-verified end-to-end in a real browser, light and dark. Only Step 6 (DXF export) remains a "not implemented yet" throw — that's the one gap left before the Phase 1 exit criterion ("real shop DXFs in → nested layout → cut-ready files out").

---

## Phase checklist (from `docs/PRD.md` §11)

### Phase 0 — Setup — DONE
- [x] PRD written and reviewed (`docs/PRD.md`)
- [x] Root + per-package `CLAUDE.md` architecture reference written
- [x] `.claude/` harness (settings, hooks, `/progress`, `/verify`, `nest-verifier` agent) in place
- [x] `PROGRESS.md` (this file) established
- [x] `package.json` + npm workspace scaffolded (`packages/*`) — React 18, Vite 7, Tailwind v4, Zustand
- [x] `cad-ui` copied in from **RapidTool-Fixture** (founder's explicit call, not ShadowBox as originally planned in the PRD — Fixture was the base actually used) and pruned of every 3D/Three.js module (`controls/`, `transform/`, `viewport/`, `PositionControl`/`RotationControl`/`PartThumbnail`, `transformStore`) — Nest2D has no 3D viewport at all
- [x] `cad-core` built **minimal**, not copied — deliberate deviation from the PRD's original "copy and prune" plan. Fixture's, SoftJaws', and ShadowBox's cad-core all carry identical heavy peer deps (`three`, `three-bvh-csg`, `three-stdlib`, `manifold-3d`) with no lighter variant anywhere in the family to borrow instead; copying any of them wholesale would drag 3D-mesh tooling into a flat 2D DXF app for zero benefit. Only `downloadFile()` was worth keeping — extracted standalone into `packages/cad-core/src/download.ts`.
- [x] `nest-core` skeleton created — `types.ts` (`NestResult`, `Part`, `Polygon`, `SheetConfig`), `geometry/polygon.ts` (bbox/rotate/translate, implemented), `dxf/parser.ts` + `dxf/writer.ts` + `algorithms/nestBLF.ts` (typed, throw "not implemented yet" — Phase 1)
- [x] Empty `DashboardLayout` shell with the 6 workflow steps registered as stubs, gates wired (`src/workflow/`, `src/components/ContextOptionsPanel/`, one `<Step>StepContent.tsx` per step)
- [x] `nestStore` / `sheetStore` / `geometryCache` (Invariant 2) stood up
- [x] Build pipeline verified working: `npm install`, `npx tsc -b --noEmit`, `npm run lint`, `npm run build`, and a dev-server smoke check (module graph transforms and serves with no errors) all pass clean as of this commit
- [ ] Confirm the design-system-reuse assumption (`docs/PRD.md` §8) holds at real feature scale — Phase 0 only proves the shell; Phase 1's real step logic is the actual test

**Known gap opened by the cad-ui swap — resolved in Phase 1, see "UI/UX overhaul" below.** Fixture's `cad-ui` had no `WorkflowNavigation`, no `Button`/`Accordion`/`Badge`/`DropdownMenu` (shadcn primitives), and no `branding/`. Phase 0 built local, minimal stand-ins (`src/components/RapidToolLogo.tsx`, `src/components/ThemeToggle.tsx`, an inline step-nav footer in `ContextOptionsPanel`) rather than block the scaffold on this. `RapidToolLogo`/`ThemeToggle` turned out fine as-is (already props-driven, no `next-themes`) and stayed local; the inline step-nav and the missing shadcn primitives were replaced with real, portable versions ported from SoftJaws' `cad-ui` once real UI/UX work started.

### Phase 1 — MVP core loop
- [x] Step 1 — Import: DXF parsing spike done — `nest-core`'s `parseDXF` is real, wired into the Import step UI. Thumbnails not done (bbox-only display for now).
- [x] Step 2 — Quantities & rotation — **real now**: per-part `NumberInput` quantity (wired to `nestStore.setQuantity`) and a rotation-allowance checkbox (new `nestStore.setRotationAllowed` action) per part, Card-per-part layout.
- [x] Step 3 — Sheet setup — **UI is real** (`NumberInput` bound to `sheetStore`, now inside a `Card`), **and the pre-flight "sheet too small" gate is real too** — `sheetFitsLargestPart` uses the shared `src/utils/sheetFit.ts` bbox check, and the Next button (not just the step dots) actually respects it.
- [x] Step 4 — BLF nesting algorithm spike done — `nestBLF` is real (axis-aligned bbox collision, corner-point candidate placement, multi-sheet overflow). `useNest()` calls it synchronously; still no Web Worker (client-worker/backend-job path split from root `CLAUDE.md`'s "Compute architecture" not built yet — everything runs on the main thread today).
- [x] Step 5 — 2D result viewport (`Viewport2D`) — **real now**: SVG rendering of the sheet + every placement, per-sheet pagination, a color-coded part legend, and a placed/unplaced readout. See "2D viewport + UI/UX overhaul" below.
- [ ] Step 6 — DXF export, single + multi-sheet ZIP (`writeDXF` throws) — **the one remaining gap before the Phase 1 exit criterion.**
- [ ] **Exit criterion not yet met** (blocked only on Step 6 now): real shop DXFs in → nested layout → cut-ready files out

### Phase 2 — Quality & parity gaps
- [ ] No-fit-polygon placement (`nest-core`'s `nestNFP`)
- [ ] Strip/coil nesting mode
- [ ] SVG export
- [ ] Material/sheet-size presets catalog
- [ ] `packages/storage` wired up for named-project persistence

### Phase 3 — Suite integration & polish
- [ ] `RapidTool-Backend` overflow path: `JobType.NEST_LAYOUT` added, complexity threshold defined and benchmarked
- [ ] Cross-product entry points (e.g. "Send to Nest" from Fixture/SoftJaws), if validated as a real use case
- [ ] Account/entitlement integration (business model — still an open question, see below)

---

## What's done (per workflow step)

| # | Step | Status |
|---|---|---|
| 1 | Import | **Real** — DXF upload, `parseDXF`, parts land in `nestStore`/`geometryCache`; no thumbnails yet |
| 2 | Quantities & Rotation | **Real** — per-part `NumberInput` quantity + rotation-allowance checkbox |
| 3 | Sheet Setup | **Real** — live `NumberInput` controls bound to `sheetStore`, plus a real too-small-sheet gate blocking advance to Step 4 |
| 4 | Nest | **Real** — `nestBLF` runs synchronously via `useNest()`; surfaces `plate_too_small`/`no_solution` with nest2d's exact wording. No Web Worker yet (main-thread only). |
| 5 | Review Results | **Real** — `Viewport2D` (always-mounted main content area) renders the actual `NestResult`: sheet outline, colored placements, per-sheet pagination, legend, placed/unplaced readout |
| 6 | Export | Stub — disabled button, `writeDXF` not implemented |

---

## What's next (priority order)

1. ~~Spike DXF parsing~~ — **Done.** See "DXF parsing spike" below.
2. ~~Spike the BLF nesting algorithm~~ — **Done.** See "BLF algorithm spike" below.
3. ~~Wire the `ContextOptionsPanel` `sheetFitsLargestPart` gate to real bbox data~~ — **Done.** See "Sheet-fit gate + first real browser run" below.
4. ~~Step 5 (`Viewport2D`) — render the real `NestResult`~~ — **Done this session.** See "2D viewport + UI/UX overhaul" below.
5. ~~Step 2 (quantities/rotation UI)~~ — **Done this session.** See below.
6. **Step 6 (`writeDXF`) — the last Phase 1 gap.** Same transform math `Viewport2D` already proved correct (`translate(rotate(part.outline, rotationDeg), x, y)`), different output format (DXF entities instead of SVG). Preserve original part geometry (not re-tessellated — `docs/PRD.md` §9.3), one file per sheet, ZIP when `sheets.length > 1` via `cad-core`'s `downloadFile()`.
7. Wire Step 4 into an actual Web Worker (currently synchronous in `useNest()`) — worth doing once real shop-file job sizes exist to benchmark against, not urgent while parts counts are small.
8. Write down a repeatable "run the app" recipe as a project skill (`/run-skill-generator`) — every session so far has re-set-up the dev-server + headless-Chromium driver from scratch. Still not done, now three sessions in.
9. **New:** per-part thumbnails in the Import step list (currently just bbox text) — `Viewport2D`'s per-placement rendering logic (rotate outline, draw as SVG polygon) is directly reusable at a small scale for a single-part preview; low-risk, cosmetic-only, not blocking.
10. **New:** `tailwindcss-animate` (or equivalent) for the ported Accordion/DropdownMenu open/close transitions — currently instant, no animation, since this app's Tailwind v4 CSS-first setup doesn't have the plugin wired up. Cosmetic only.

### DXF parsing spike — what shipped and what's known-incomplete

- Chose the `dxf` npm package (v5.3.1, pure JS — `commander`/`lodash`/`vecks` deps only, no DOM/Node-only APIs) over hand-rolling a parser. Its `Helper.toPolylines()` already tessellates ARC/CIRCLE/ELLIPSE/SPLINE and bulged LWPOLYLINE/POLYLINE segments into flat point arrays and resolves block-INSERT transforms — exactly the "arcs/polylines/splines → `Polygon[]`" requirement in `docs/PRD.md` §9.3.
- `packages/nest-core/src/dxf/parser.ts` adds the "one `Part` per closed loop" logic on top: entities that are already closed (closed LWPOLYLINE, full circle) map straight to a `Part`; open LINE/ARC/spline segments get greedily chained end-to-end by endpoint matching (`JOIN_TOLERANCE_MM = 0.01`) into closed loops. Verified by hand against a synthetic DXF with all four cases (closed polyline, circle, line+arc chain, 3-line chain) — all four parsed correctly (see session log).
- Added `area()` to `packages/nest-core/src/geometry/polygon.ts` (shoelace formula) to filter degenerate/zero-area loops.
- No TS types ship with the `dxf` package — added a minimal ambient declaration (`packages/nest-core/src/dxf/dxf-lib.d.ts`) covering only the surface actually used.
- **Known limitation, not solved here:** a part with an internal hole is two closed loops (outer boundary + inner hole), but `Part.outline` is a single ring with no hole representation. Today both loops become separate `Part`s, which is wrong for holed parts. Needs a `Part.holes?: Polygon[]` field (or equivalent) before real holed-part DXFs will nest/export correctly — flagged in the parser's own file comment too.
- **Known limitation:** no `$INSUNITS` handling — the parser assumes the DXF's raw coordinate values are already millimetres (per root `CLAUDE.md`'s mm-everywhere convention). A file authored in inches would silently produce parts 25.4x too small. Revisit if real shop DXFs turn out not to be mm already.
- **Known limitation:** the endpoint-chaining is greedy, not a full topology solve — pathological files with many ambiguously-matchable segment endpoints (e.g. two segments sharing exactly the same pair of endpoints) can chain into the wrong loop. Fine for the common case (one part = one closed profile with no ambiguity); revisit if real shop files hit this.
- Multi-file import UX limits (20 files / 5MB each, from `docs/PRD.md` §10) are enforced in `ImportStepContent.tsx`, not `nest-core` (a UI-layer concern, not a parsing concern).

### BLF algorithm spike — what shipped and what's known-incomplete

- Classic corner-point bottom-left-fill: candidates are the sheet origin plus the right/top edges of every already-placed part's bbox; instances (quantity expanded) are placed largest-polygon-area-first (rotation-invariant, unlike bbox area) at the lowest-then-leftmost candidate that fits without overlapping (bbox collision inflated by `sheet.spacing`). Sheets fill first-fit — every already-open sheet is tried before a new one opens, up to `sheet.sheetCount`; a sheet that fits nothing is never opened (no phantom empty sheets in the result).
- **Established the `Placement.{x,y}` contract** (previously undefined — `NestResult`'s doc comment only described the shape, not what `x`/`y` mean numerically): `translate(rotate(part.outline, rotationDeg), x, y)` reconstructs the final placed outline, i.e. `x`/`y` are literally the `translate()` call's `dx`/`dy` args, applied after rotation about the outline's own centroid. This is the contract the DXF writer and `Viewport2D` must both follow once they exist — documented in `nestBLF.ts`'s file comment and in `types.ts`'s `Placement` interface.
- Added `boundingBoxMin()` to `polygon.ts` (bbox's min corner — `boundingBox()` only ever returned width/height) to compute that translation: place the rotated outline's bbox min corner at the chosen candidate point.
- Hand-verified with 5 synthetic test cases (simple pack, multi-sheet overflow, `plate_too_small`, partial placement with `failureReason: null`, and a part that only fits via rotation) — all passed, including a numeric check that the rotation/translation math actually lands the rotated shape's bbox at the intended sheet position.
- `useNest()` was previously a bare passthrough that always reported `status: 'success'`. Now does the compute-hook pattern's belt-and-suspenders "sheet too small" pre-check (bbox-only, before running the algorithm) and branches on `NestResult.failureReason` afterward to surface nest2d's exact wording ("plate too small, need at least W×H, current is w×h" / "no solution found, N of M parts placed").
- **Known limitation, not solved here:** collision is axis-aligned-bbox only (v1, per `docs/PRD.md` §9.2) — a part with `rotationAllowed: 'free'` is approximated with the same four right-angle rotations as a fixed part, since intermediate angles can't improve bbox-based packing without true polygon-fit (NFP) collision. That's the documented v1.1 upgrade (`nestNFP`).
- **Known limitation:** placement is greedy first-fit with no backtracking — a different instance ordering could pack tighter in some cases. Fine for a v1 spike; revisit once real shop-job benchmarks (`docs/PRD.md` §10) show it matters.
- ~~**Not done:** the `ContextOptionsPanel` step-3→step-4 gate (`sheetFitsLargestPart`) still doesn't use this~~ — done this session, see below.

### Sheet-fit gate + first real browser run — what shipped and what's known-incomplete

- **This is the first session the app was actually launched and driven in a browser**, rather than validated by `tsc`/`eslint`/`vite build` alone. Set up: `npm install playwright --no-save` in a scratch directory (playwright isn't a project dependency, and `npx playwright` alone doesn't give a resolvable ESM import target for a custom driver script), `npx playwright install chromium` once, then a headless-Chromium script driving `http://localhost:5173` — file upload via `setInputFiles`, step navigation via `click`, assertions via `textContent`/`isDisabled`, and `page.on('console'/'pageerror')` to catch what `tsc`/`eslint` structurally cannot: runtime errors.
- **That immediately caught a real, launch-blocking bug**: the very first screenshot was a blank white page. `ContextOptionsPanel` and `Viewport2D` — both unconditionally mounted from first paint (`src/layout/AppShell.tsx`) — each had a `useSheetStore((s) => ({ width: s.width, height: s.height }))` selector that allocates a new object literal every call. Zustand v5's `useSyncExternalStore`-based subscription compares snapshots by reference, so a fresh object every render reads as "always changed," which infinite-loops React straight into "Maximum update depth exceeded" before any user interaction — the app never rendered anything. Fixed by wrapping both selectors in `useShallow` (`zustand/react/shallow`). Found and fixed the same latent bug in `useNest.ts`'s sheet selector (not yet triggered on initial load only because the Nest step wasn't mounted yet — would have crashed the instant a user reached Step 4) and the related-but-non-crashing whole-store-subscription anti-pattern in `SheetSetupStepContent.tsx` (`useSheetStore()` with no selector at all).
- **The actual feature task**: added `src/utils/sheetFit.ts` (`fitsSheetInSomeRotation`, `largestByMaxDimension`) — bbox-only, and mathematically *exact* (not approximate) for nestBLF v1's four right-angle rotations, since rotating any shape a multiple of 90° swaps or preserves its axis-aligned bbox width/height exactly, regardless of the shape's real geometry. `ContextOptionsPanel`'s `sheetFitsLargestPart` now uses this for real. `useNest.ts`'s own belt-and-suspenders pre-check was refactored to call the same helper instead of duplicating the comparison inline, so the gate and the algorithm's own check can't drift apart.
- **Second real bug this session's live testing caught, in the gating system itself, not just this one gate:** the "Next" button in `ContextOptionsPanel` only ever checked `disabled={isLastStep}` — it never consulted `getStepGate()` at all. Only the small dot-navigation buttons did. This meant *no* step gate (not just the sheet-fit one) was actually enforced on the primary navigation path — confirmed live by shrinking the sheet to 10×10mm and watching "Next" stay clickable straight through to a plate-too-small Nest failure. Fixed: `nextDisabled` now computes the *next* step's gate and disables/tooltips the button accordingly.
- Hand-verified live end-to-end: DXF upload → 4 parts extracted → default sheet → Nest → 4/4 placed → Review shows "1 sheet(s) used. All parts placed." with zero console errors; shrinking the sheet below the largest part's bbox disables both "Next" and the Nest step's dot, live-reactively, even after already having navigated past Step 3.
- **Known limitation, not solved here:** `fitsSheetInSomeRotation` only checks bbox width/height swap (0° vs 90°), matching nestBLF v1's own rotation set — correct for now, but if `nestNFP`/true free rotation lands later (v1.1), this helper's exactness claim no longer holds and it'll need revisiting alongside that upgrade.
- **Not done:** no project-level "how to run this app" skill exists yet — see "What's next" #8.

### 2D viewport + UI/UX overhaul — what shipped and what's known-incomplete

Prompted directly by user feedback after running the app themselves: "the UI was still not brought up from the RapidTool CAD UI... 2D preview was not working."

- **Investigated both sibling repos before touching anything** (`RapidTool-Fixture`, `RapidTool-SoftJaws`, both present locally as sibling directories). Finding: Fixture's own `cad-ui` package — the one this repo's `cad-ui` was copied from in Phase 0 — never actually had shadcn primitives (`Button`/`Accordion`/`Badge`/`DropdownMenu`) or `WorkflowNavigation`; Fixture's versions of those live app-side and hard-import `next-themes`, making them non-portable as shared-package code. **SoftJaws' `cad-ui`, by contrast, built exactly these as genuinely framework-agnostic** (zero `next-themes` coupling, confirmed by reading its source directly) — that's what got ported in here, not Fixture's.
- **`packages/cad-ui/src/components/ui/`** — `Button` (CVA variants: default/destructive/outline/secondary/ghost/link), `Badge`, `Accordion`, `DropdownMenu` ported near-verbatim from SoftJaws. `Card`/`CardHeader`/`CardTitle`/`CardDescription`/`CardContent`/`CardFooter` authored fresh — neither sibling's shared package has one. New deps: `@radix-ui/react-accordion`, `@radix-ui/react-dropdown-menu`, `@radix-ui/react-slot`, `class-variance-authority`, `lucide-react` (all small, no 3D/Three.js coupling, no `next-themes`).
- **`packages/cad-ui/src/panels/WorkflowNavigation.tsx`** — ported from SoftJaws (step-progress bar, icon breadcrumb mini-map with completed/current/pending states, Back/Next buttons), replacing the inline hand-rolled footer nav that had lived in `ContextOptionsPanel` since Phase 0. Not a verbatim copy: added two new optional, generic props — `nextDisabled`/`nextDisabledReason` (blocks Next independent of `isLastStep`, without hijacking its label) and `stepDisabled(id)` (grays out individual breadcrumb dots) — needed so the real workflow-gate system built two sessions ago keeps working through the swap. Both default to a no-op, so the addition is non-breaking for SoftJaws' own usage if it ever pulled this file forward.
- **`src/index.css`** — added `--ring`/`--input`/`--popover`/`--popover-foreground` tokens (needed by the ported Button/DropdownMenu, light + dark) and an 8-hue `--chart-1`..`--chart-8` categorical palette (the `dataviz` skill's validated default set — CVD-safe adjacent pairs, fixed order) for `Viewport2D`'s per-part coloring.
- **`Viewport2D` is a real SVG renderer now**, not placeholder text: sheet outline + every placement reconstructed via `translate(rotate(outline, placement.rotationDeg), placement.x, placement.y)` — the exact `Placement` contract `nestBLF.ts` documented when the algorithm was built. Y-flipped via an SVG group transform since the domain is bottom-left-origin/Y-up but SVG is top-left/Y-down. Per-sheet pagination (prev/next, only shown when `sheets.length > 1`), a color-coded legend strip (part dimensions + placed/requested count), and a placed/unplaced readout. Colors cycle past 8 distinct parts — a deliberate, documented deviation from the dataviz skill's "never cycle a categorical palette" rule, since a physical cut sheet can't fold a 9th part into "Other" the way a chart legend can.
- **Bugs caught by actually running this in a browser, not just typechecking it** (same lesson as two sessions ago, still paying off):
  - `Viewport2D`'s "Unplaced: ..." readout was unconditional — comparing quantity against a placed-count of 0 — so it showed every part as unplaced *before the user had ever clicked Nest*. Fixed by gating the whole computation on `result` being non-null.
  - `packages/cad-ui/src/primitives/NumberInput.tsx`'s `unit` prop was declared in the TypeScript interface but never destructured or rendered anywhere in the component — every "mm" label passed by every `NumberInput` call site in this app (all of Sheet Setup) had been silently dropped since Phase 0. Fixed by rendering it as an inline suffix.
- **`ContextOptionsPanel`** now wraps its step header in a `Card` and delegates the whole bottom nav section to `WorkflowNavigation`, feeding it the already-verified `sheetFitsLargestPart`-based gate logic. Hand-verified live that gate-blocking still works identically after the rewire (sheet too small → Next disabled + tooltip, step dot disabled).
- **Step 2 (Quantities & Rotation) implemented for real**, not just UI polish — this was still an open Phase 1 item independent of the UI ask. Per-part `NumberInput` quantity (wired to the existing `nestStore.setQuantity`) and a rotation-allowance checkbox (new `nestStore.setRotationAllowed` action — metadata-only, correctly doesn't touch `geometryCache`, matching Invariant 2) inside a `Card` per part.
- Hand-verified the entire six-step tour live in a headless browser, light and dark, with a real multi-part multi-quantity DXF: zero console errors at every step, and the BLF placement itself is now visually inspectable for the first time (confirmed bottom-left clustering behavior matches the algorithm's design).
- **Known limitation, not solved here:** Accordion/DropdownMenu open/close instantly — the `tailwindcss-animate`-style transition classes SoftJaws' originals used were dropped since this app's Tailwind v4 CSS-first setup doesn't have that plugin wired up. Cosmetic only.
- **Not done:** per-part thumbnails in Import (see "What's next" #9); a `tailwindcss-animate` setup (see "What's next" #10).

---

## Open questions still blocking real scoping (from `docs/PRD.md` §12 — unresolved as of this update)

1. Business model — free suite add-on vs. bundled vs. metered, undecided.
2. DXF-only vs. DXF+SVG import scope for v1 — undecided.
3. Cross-suite integration depth/priority — undecided.

**Resolved:**
- Compute location — client-side Web Worker by default, `RapidTool-Backend`'s existing job queue as the overflow path via a new `JobType.NEST_LAYOUT`. See root `CLAUDE.md`'s "Compute architecture" section.
- Product naming — renamed from `RapidTool-Nest2D` to **`RapidTool-Nest`**, deliberately, to avoid a name this close to the reference project's own ("nest2d").
- `cad-ui` source repo — Fixture, per explicit founder direction (PRD originally nominated ShadowBox; superseded).

---

## Known issues

| Issue | Severity | Notes |
|---|---|---|
| GitHub repo rename to `RapidTool-Nest` was pending a manual step | Resolved | Repo is live at `github.com/FracktalWorks/RapidTool-Nest`; confirmed via a successful push in this session. |
| App crashed to a blank white screen on first paint — infinite render loop | **Resolved** (was Critical) | `useSheetStore((s) => ({...}))` selectors in `ContextOptionsPanel`/`Viewport2D`/`useNest.ts` allocated a fresh object every render, which Zustand v5's referential-equality snapshot check reads as "always changed," infinite-looping React. This had been in the codebase since Phase 0 and was never caught because nothing had actually launched the app in a browser before this session — `tsc`/`eslint`/`vite build` all passed the whole time. Fixed with `useShallow`. See "Sheet-fit gate + first real browser run" above. **Lesson: run the app, don't just typecheck it, before calling frontend work done.** |
| Workflow gate system (`getStepGate`) wasn't actually enforced on the primary "Next" button | **Resolved** | Only the small step-dot buttons checked `gate.allowed`; "Next" only checked `isLastStep`. Every gate (not just sheet-fit) was silently decorative for the main navigation path. Fixed alongside the sheet-fit gate work. |
| `Part.outline` has no hole representation | Low, tracked | A closed-loop-per-`Part` DXF parse turns a part's outer boundary and any internal hole into two separate `Part`s. See PROGRESS.md's "DXF parsing spike" notes above. |
| `cad-ui`'s `WorkflowNavigation`/shadcn-primitives/branding gap | **Resolved** | Ported real, framework-agnostic versions from SoftJaws' `cad-ui` (not Fixture's — Fixture never solved this portably). See "2D viewport + UI/UX overhaul" above. |
| `NumberInput`'s `unit` prop silently dropped (never rendered) | **Resolved** | Every "mm" label passed since Phase 0 was invisible. Fixed by rendering it as an inline input suffix. |
| `Viewport2D`'s unplaced-parts readout showed every part as unplaced before any nest had run | **Resolved** | Was comparing quantity vs. an unconditional 0-placed count. Gated the computation on `result` being non-null. |
| No project-level "run the app" skill | Low, tracked | See "What's next" #8 — three sessions in a row have now re-set-up the dev-server + headless-Chromium driver from scratch. |

---

## Session log

| Date | Summary |
|---|---|
| 2026-09-03 | Repo initialized. PRD, root + per-package `CLAUDE.md` files, `.claude/` harness, this file, and `README.md` written and committed. No application code yet. |
| 2026-09-03 | Renamed product/repo from `RapidTool-Nest2D` to `RapidTool-Nest` across all docs and the harness (`nest2d-verifier` → `nest-verifier`), to avoid a name this close to the reference project's own. |
| 2026-09-03 | **Phase 0 complete.** Scaffolded the app (package.json/workspaces, Vite, Tailwind v4, TypeScript). Copied `cad-ui` from Fixture (per founder direction) and pruned its 3D-only modules. Built a deliberately minimal `cad-core` instead of copying one (see Phase 0 notes). Stood up `nest-core`'s typed skeleton. Wired the 6-step `DashboardLayout` shell end-to-end with gates, stores, and stub step content. Verified clean `tsc`, `eslint`, and `vite build`, plus a dev-server smoke check. |
| 2026-09-04 | **DXF parsing spike done (Phase 1, priority #1).** Evaluated `dxf-parser` vs. the `dxf` npm package; picked `dxf` since its `Helper.toPolylines()` already tessellates arcs/circles/ellipses/splines/bulged-polylines and resolves block-INSERT transforms, leaving only "chain open segments into closed loops" as new logic. Implemented `parseDXF` in `packages/nest-core/src/dxf/parser.ts` (greedy endpoint-chaining, `area()` added to `polygon.ts` to filter degenerate loops, ambient types added for the untyped `dxf` package). Wired it into `src/features/import/components/ImportStepContent.tsx` — real file upload, per-file error handling, 20-file/5MB limits from the PRD. Hand-verified against a synthetic DXF covering all four cases (closed polyline, circle, line+arc chain, 3-line chain) — all parsed correctly. `tsc -b --noEmit` and `eslint .` both clean. Known limitations (holes not represented, no `$INSUNITS` handling, greedy not topological chaining) documented above and in the parser's file comment, not solved. Committed as `f191c40`, pushed to `main`. Verified clean by `nest-verifier` (Invariant 2 pairing confirmed correct, zero isomorphism violations). |
| 2026-09-04 | **BLF nesting algorithm spike done (Phase 1, priority #2 — both riskiest Phase 1 unknowns now de-risked).** Implemented `nestBLF` for real: corner-point bottom-left-fill, axis-aligned bbox collision, largest-area-first placement, first-fit multi-sheet overflow. Established the `Placement.{x,y}` = post-rotation `translate()` args contract (previously undefined) and added `boundingBoxMin()` to `polygon.ts` to support it. Rewired `useNest()` to actually branch on `NestResult.failureReason` (previously always reported success) and added the compute-hook pattern's belt-and-suspenders sheet-fit pre-check. Hand-verified with 5 synthetic test cases including a numeric rotation/translation sanity check. `tsc -b --noEmit`, `eslint .`, and `npm run build` all clean. Known limitations (bbox-only collision approximates 'free' rotation with the four right angles, greedy non-backtracking placement) documented in the algorithm's file comment and above, not solved — that's the v1.1 NFP upgrade's job. Committed as `313a1b9`, pushed to `main`. Verified clean by `nest-verifier`, including an independent numeric confirmation of the rotation-sign convention and the `Placement.{x,y}` contract. |
| 2026-09-07 | **First real browser run of the app, plus sheet-fit gate wiring (Phase 1, priority #3).** Launched the dev server and drove it with headless Chromium for the first time this project — immediately hit a blank white screen. Root cause: `useSheetStore((s) => ({...}))` object-returning selectors in `ContextOptionsPanel`/`Viewport2D` (both unconditionally mounted from first paint) infinite-looped React via Zustand v5's referential-equality snapshot check; the exact same latent bug was also sitting in `useNest.ts`, undiscovered because Step 4 hadn't been navigated to yet. Fixed all three with `useShallow`, plus the related non-crashing whole-store-subscription in `SheetSetupStepContent.tsx`. Separately found, live, that the workflow gate system was decorative on the primary "Next" button (it only checked `isLastStep`, never any gate — only the tiny step-dots did). Implemented the actual sheet-fit gate task: `src/utils/sheetFit.ts` (`fitsSheetInSomeRotation`, `largestByMaxDimension` — bbox-only, exact for nestBLF v1's four right-angle rotations), wired into `ContextOptionsPanel`'s `sheetFitsLargestPart` and into a fixed "Next" button that now respects the next step's gate; refactored `useNest.ts` to share the same helper instead of duplicating the check. Hand-verified live: full DXF-upload→nest→review happy path still works with zero console errors; shrinking the sheet below the largest part's bbox correctly and live-reactively disables both "Next" and the Nest step's dot. `tsc -b --noEmit`, `eslint .`, `npm run build` all clean. Committed as `49529c1`, pushed to `main`. Verified clean by `nest-verifier`. |
| 2026-09-07 | **2D viewport + UI/UX overhaul, plus Step 2 (session 4).** Direct response to user feedback after running the app themselves: UI still looked under-designed and the 2D preview didn't work. Investigated both `RapidTool-Fixture` and `RapidTool-SoftJaws` (sibling repos, present locally) before touching anything — found Fixture's `cad-ui` never actually had portable shadcn primitives (its versions are app-side and hard-import `next-themes`), but SoftJaws' `cad-ui` built genuinely framework-agnostic `Button`/`Badge`/`Accordion`/`DropdownMenu`/`WorkflowNavigation`. Ported those in (not Fixture's), authored a new `Card` primitive (neither sibling has one), added the small supporting Radix/CVA deps. Rewired `ContextOptionsPanel` onto the real `WorkflowNavigation` (adding two new generic, non-breaking props — `nextDisabled`/`stepDisabled` — so last session's gate-blocking behavior survives the swap). Built a real SVG `Viewport2D`: sheet outline, every placement drawn via the `Placement` contract from the BLF session, Y-flipped for the domain's bottom-left/Y-up convention, an 8-hue categorical palette (dataviz skill's validated default) for per-part coloring, per-sheet pagination, legend, placed/unplaced readout. Implemented Step 2 (Quantities & Rotation) for real — per-part quantity and a rotation-allowance checkbox, a new `nestStore.setRotationAllowed` action. Caught two more real bugs by actually running the app: `Viewport2D`'s unplaced readout showed every part as unplaced before any nest had run (fixed — gated on `result`), and `NumberInput`'s `unit` prop had been silently dropped since Phase 0, never rendered (fixed). Hand-verified the full six-step tour live, light and dark, zero console errors throughout; the BLF algorithm's bottom-left placement behavior is now visually inspectable for the first time. `tsc -b --noEmit`, `eslint .`, `npm run build` all clean. |
