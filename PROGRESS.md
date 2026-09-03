# RapidTool-Nest — Progress

**Last updated:** 2026-09-03
**Branch:** `claude/phase-0-scaffold` (PR pending)
**This file is the project's memory across sessions until the project ships.** Read it before claiming any step is done; update it proactively after any meaningful change (`/progress` runs the checklist). If this file and a `CLAUDE.md` disagree, this file wins for *current status* — but flag the mismatch so the `CLAUDE.md` gets corrected too.

---

## Where things stand, in one line

Phase 0 is functionally done: the app scaffolds, builds, typechecks, and lints clean, with all 6 workflow steps wired end-to-end as stubs. Every actual feature (DXF parsing, the nesting algorithm, DXF export) is still a documented "not implemented yet" throw — Phase 1 work, not started.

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

**Known gap opened by the cad-ui swap:** Fixture's `cad-ui` has no `WorkflowNavigation`, no `Button`/`Accordion`/`Badge`/`DropdownMenu` (shadcn primitives), and no `branding/` (SoftJaws' `cad-ui` has some of these; ShadowBox's has none either — the three sibling copies have genuinely diverged, not just theoretically). Built local, minimal stand-ins instead of pulling more from other repos: `src/components/RapidToolLogo.tsx`, `src/components/ThemeToggle.tsx` (plain button + `data-theme`, no `next-themes`), and an inline step-nav footer in `ContextOptionsPanel` (no shared `WorkflowNavigation`). Candidates to promote to `cad-ui` — or reconcile with the sibling repos' versions — once a second thing needs them; not a Phase 0 blocker.

### Phase 1 — MVP core loop
- [ ] Step 1 — Import: DXF parsing spike (`nest-core`'s `parseDXF`, currently throws), part extraction, thumbnails
- [ ] Step 2 — Quantities & rotation (UI stub exists, no real controls yet)
- [ ] Step 3 — Sheet setup — **UI is real**, wired to `sheetStore` (width/height/spacing/sheetCount via `NumberInput`); pre-flight "sheet too small" validation against actual part bboxes still stubbed (`sheetFitsLargestPart` in `ContextOptionsPanel` is a placeholder `true`)
- [ ] Step 4 — BLF nesting algorithm in a Web Worker, `NestResult` contract implemented — `useNest()` hook exists and calls `nestBLF()` synchronously (no worker yet, `nestBLF` itself throws)
- [ ] Step 5 — 2D result viewport (`Viewport2D`) — placeholder text only, no real sheet rendering
- [ ] Step 6 — DXF export, single + multi-sheet ZIP (`writeDXF` throws)
- [ ] **Exit criterion not yet met**: real shop DXFs in → nested layout → cut-ready files out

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
| 1 | Import | Stub UI wired into the real workflow; no upload/parsing logic |
| 2 | Quantities & Rotation | Stub UI; no controls yet |
| 3 | Sheet Setup | **Real** — live `NumberInput` controls bound to `sheetStore` |
| 4 | Nest | Stub UI + a real `useNest()` hook shape; underlying algorithm not implemented |
| 5 | Review Results | Stub — reads `nestStore.result` correctly, nothing to show yet since nothing can produce a result |
| 6 | Export | Stub — disabled button, `writeDXF` not implemented |

---

## What's next (priority order)

1. Spike DXF parsing in `nest-core`'s `parseDXF` — the riskiest remaining unknown (arc/spline tessellation, which JS DXF library to lean on). Do this before investing more in Step 1's UI.
2. Spike the BLF nesting algorithm (`nestBLF`) — second-riskiest item, de-risk alongside DXF parsing per the PRD's sequencing rationale.
3. Once both spike results land: wire Step 4 into an actual Web Worker (currently synchronous in `useNest()`), and implement the sheet-fit pre-flight check in Step 3/`ContextOptionsPanel` using real part bboxes instead of the placeholder `true`.
4. Steps 2, 5, 6 follow once 1 and 4 produce real data to build against.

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
| `sheetFitsLargestPart` gate is a placeholder (`true` whenever the sheet has positive dimensions) | Low, tracked | Real check needs per-part bbox data, which doesn't exist until Step 1 is real. Flagged inline in `ContextOptionsPanel`. |
| `cad-ui`'s `WorkflowNavigation`/shadcn-primitives/branding gap (see Phase 0 notes above) | Low, tracked | Working around it locally in `src/`; not blocking. |

---

## Session log

| Date | Summary |
|---|---|
| 2026-09-03 | Repo initialized. PRD, root + per-package `CLAUDE.md` files, `.claude/` harness, this file, and `README.md` written and committed. No application code yet. |
| 2026-09-03 | Renamed product/repo from `RapidTool-Nest2D` to `RapidTool-Nest` across all docs and the harness (`nest2d-verifier` → `nest-verifier`), to avoid a name this close to the reference project's own. |
| 2026-09-03 | **Phase 0 complete.** Scaffolded the app (package.json/workspaces, Vite, Tailwind v4, TypeScript). Copied `cad-ui` from Fixture (per founder direction) and pruned its 3D-only modules. Built a deliberately minimal `cad-core` instead of copying one (see Phase 0 notes). Stood up `nest-core`'s typed skeleton. Wired the 6-step `DashboardLayout` shell end-to-end with gates, stores, and stub step content. Verified clean `tsc`, `eslint`, and `vite build`, plus a dev-server smoke check. |
