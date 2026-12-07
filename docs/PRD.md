# RapidTool Nest — Product Requirements Document
### A sheet-nesting workflow app for the RapidTool suite, built to nest2d's problem, RapidTool's design system

**Status:** Living document — architecture decisions get updated here as they're resolved, not left stale
**Date:** 2026-09-03 (compute architecture revised 2026-12-07: browser only, no backend path — §9.1)
**Related:** [nest2d](https://github.com/VovaStelmashchuk/nest2d) (reference implementation), RapidTool-Fixture, RapidTool-SoftJaws, RapidTool-ShadowBox (sibling products / shared design system), [RapidTool-Backend](https://github.com/FracktalWorks/RapidTool-Backend) (shared auth only)

---

## 1. Executive summary

Build a new RapidTool product that solves the same problem as [nest2d](https://nest2d.stelmashchuk.dev/): given a set of flat parts (DXF/SVG) and a sheet of material, automatically arrange ("nest") the parts on the sheet(s) to minimize waste, so a shop can cut them on a laser, plasma, router, or plotter.

This is **not** a fork of nest2d's Nuxt/Vue/MongoDB codebase. It is a ground-up React/TypeScript app that follows the exact three-layer architecture, workflow-step UX pattern, and design system already proven across RapidTool-Fixture, RapidTool-SoftJaws, and RapidTool-ShadowBox — so it looks, feels, and is built like the rest of the suite, and can share `cad-ui` / `cad-core` code with them.

nest2d is the closest working reference for scope and pitfalls (it has shipped, has paying users, and its git history documents real mistakes worth avoiding — a Java→Rust→Nuxt migration, a strip-nesting mode added after the fact, a credit-based billing system). Treat it as a **spec by example**, not a template to copy structurally.

---

## 2. Problem statement

Sheet-based CNC cutting (laser, plasma, router, waterjet, vinyl/plotter) always starts with the same question: *how do I lay these parts out on my sheet so I waste the least material and make the fewest cuts?* Doing this by hand in CAD is slow and gets worse as part count grows. Dedicated nesting software exists (SigmaNEST, ProNest, Deepnest, SVGnest, nest2d) but:

- **Industrial tools** (SigmaNEST, ProNest) are expensive, desktop-only, and overkill for small shops and makers.
- **Free tools** (Deepnest, SVGnest) are unmaintained-feeling, have rough UX, and run entirely client-side with no project persistence.
- **nest2d** is the most modern free/open option, but it is a single-purpose SaaS with its own account system, billing, and UI — it doesn't fit inside a shop's existing RapidTool workflow (design a fixture, design soft jaws, design a tool organizer, now separately go nest sheet parts on a different site with a different login).

RapidTool's opportunity: users who already fixture, soft-jaw, or organize their tools in RapidTool are exactly the users who also cut sheet parts. Owning nesting inside the same suite — same login, same design language, same "workflow steps" mental model — removes a tool-switching tax and is a natural cross-sell.

---

## 3. Goals

1. **Functional parity with nest2d's core loop**: import DXF/SVG parts → set quantities → configure sheet material & size → auto-nest → review result (placed vs. unplaced parts) → export cut-ready files.
2. **Same design system as the rest of RapidTool**: `DashboardLayout`, workflow steps + gates, `cad-ui` primitives, dark/light theme, RapidTool branding — indistinguishable in polish from Fixture/SoftJaws/ShadowBox.
3. **Shared, not duplicated, infrastructure**: reuse `packages/cad-core` (narrowly — file-download, bbox math), `packages/cad-ui` (generic components + stores), `packages/storage` (autosave/session pattern from Fixture/ShadowBox), and `RapidTool-Backend`'s existing job queue for compute overflow — wherever the "would another RapidTool product/service use this unchanged?" test passes.
4. **Ship an MVP that a real shop can use**: single-sheet nesting of DXF parts with rotation, spacing, and quantity controls, producing a downloadable cut-ready DXF/SVG.

### Non-goals (v1)

- Multi-tenant billing/credits system (defer — RapidTool's existing account/entitlement model, if any, should be reused rather than nest2d's Stripe+credits scheme being copied verbatim; flagged as an open question in §12).
- G-code generation / CAM (nest2d doesn't do this either — output is cut-ready vector files, not toolpaths).
- Server-side multi-user real-time collaboration.
- True optimality guarantees — like nest2d, this is a heuristic nesting problem (NP-hard); "good enough, fast enough" is the bar, not provably optimal packing.

---

## 4. Reference: what nest2d actually does

(From reading the [nest2d source](https://github.com/VovaStelmashchuk/nest2d) directly — its README undersells the current feature set.)

| Area | What nest2d does today |
|---|---|
| **Input** | DXF upload only (SVG mentioned as a legacy/preview-only format in the README, not really user-facing anymore). Up to 20 files, 5MB each. Each DXF may contain one or more closed-loop parts; the app extracts them individually and lets the user set a **quantity** per part. |
| **Two nesting modes** | **Project (2D bin nesting)**: fixed width × height plate, spacing, sheet count (multi-sheet), "add out shape" option. **Strip nesting**: fixed height only, unbounded length — for stock material sold as a continuous strip/coil, common in sheet metal. |
| **Engine** | Python worker wrapping [`jagua-rs`](https://github.com/JeroenGar/jagua-rs) (Rust, irregular 2D cutting/packing via collision-detection + local search). Jobs are queued in MongoDB (`nesting_jobs` collection, status: `pending → processing → done/error`), picked up by a polling worker process. Async — user waits (with an optional email notification on completion) rather than the browser computing the layout. |
| **Result** | DXF viewer (via `dxf-viewer` + Three.js) showing the nested layout; single-sheet → direct DXF download; multi-sheet → per-sheet DXF + "download all" ZIP. Shows requested-vs-placed part counts and a clear "no solution found — increase plate size or reduce part count" failure state. |
| **Persistence** | Named "projects", listed per user, re-nest-able after changing files/settings ("Change settings or files to generate again" gate — mirrors RapidTool's own step-invalidation pattern). |
| **Auth & billing** | Google/GitHub OAuth. 3 free nests, then $7.99/mo subscription with 7-day trial, 30-day refund policy, credit-based accounting server-side (`balance -= 10` per completed nest). |
| **UX texture worth stealing** | The disabled-button-with-reason pattern ("Change settings or files to generate again"), the plate-too-small inline error with the exact required dimensions, the requested/placed part count readout, per-sheet pagination in the result modal. |

---

## 5. Personas & use cases

**Primary persona, and the one every feature decision should be checked against: a CNC/laser/plasma cut job shop — the same persona nest2d and Nest&Cut both build for — including the ones who bend what they cut.** **Revised from an earlier draft of this section** (which had scoped bending out entirely, reasoning that a "cut shop" persona shouldn't need it): confirmed directly that a meaningful share of this persona's real workflow is cut-then-bend on a press brake, not cut-only. That makes bend-line recognition and bend-aware nesting a real, in-scope part of the primary persona, not a different audience's feature — see §6 below. Earlier drafts of this PRD also spread attention across five loosely-related personas as if they were equally weighted; they aren't — the other four below are variations *within* that same cut-shop persona (different file source, different moment in the sales cycle, different material-buying pattern), not independent audiences with their own competing feature demands. When a feature choice only serves one of the secondary personas at the expense of the primary one, the primary one wins.

| Persona | Use case |
|---|---|
| **Cut (and often bend) job shop owner (primary)** | Has 40 unique bracket DXFs from a customer order, quantities vary per part, several with a bend line that needs to survive nesting unmistaken for a cut. Needs to know how many 4×8 ft sheets to buy and get cut-ready files for the laser/plasma/router. |
| Maker / hobbyist with a plasma or router | Same primary persona, smaller scale: designed a batch of parts in Fusion360/OnShape, exported DXFs, wants to lay them out on the one sheet of plywood/aluminum they have without doing math by hand. |
| Existing RapidTool-Fixture / SoftJaws user | Same primary persona, sourcing parts from inside the suite instead of an external CAD export — already exports flat baseplate or bracket profiles from a fixture design; wants to nest them without leaving RapidTool or creating a second account. |
| Shop estimator | Same primary persona, earlier in the sales cycle: wants a quick "will this order fit on N sheets of this size" answer before quoting a job — doesn't need to finalize the layout, just the sheet count. |
| Strip/coil stock user (sheet metal specifically) | Same primary persona, different material-buying pattern: buys material as a continuous strip of fixed width (or height, per nest2d's convention) rather than fixed sheets; needs 1D strip-packing, not 2D bin-packing. |

**Confirmed in scope (session where this was revised): bend-line recognition and bend-aware nesting positions** — classifying a DXF's outer-profile/interior-profile/bend-line geometry, and factoring bend clearance into where a part can be placed relative to its neighbors. **Still not confirmed, and not assumed just because a competitor (Nest&Cut) has them**: 3D STEP-to-flat-pattern unfolding and structural-steel exchange formats (DSTV/NC1) — these are larger, separable capabilities (a 3D-model-derived flat pattern vs. an already-flat DXF with bend lines drawn on it) that weren't part of this confirmation. Revisit only when scoping those specifically, not by default.

---

## 6. Feature scope (v1 / MVP)

Mapped to nest2d parity, minus what's genuinely out of scope for a v1:

**In scope:**
- DXF import, multi-file, multi-part-per-file extraction, per-part quantity.
- Single sheet-size nesting mode (the "Project" mode — this is the 80% use case; strip mode deferred to v1.1, see §11 phasing).
- Sheet width/height, part gap (kerf between parts) and sheet border gap (margin reserved on all four sheet edges) as separate adjustable parameters, sheet count (multi-sheet overflow).
- Rotation allowance per part. **Correction from a later re-read of nest2d's actual source** (originally this line claimed nest2d didn't expose this — wrong): nest2d's engine (`jagua-rs`/`lbf`) supports full 4-way rotation by default and accepts a custom per-item `allowed_orientations` array, exposed in its UI per-file via a modal (`components/FileModal.vue`/`FileParts.vue`). Parity here means matching that per-part granularity, not introducing a feature nest2d lacks — still worth doing well (0°/90°/180°/270° as a per-part setting), just not "exceeding" anything.
- Run nest → progress/loading state → result view with placed/unplaced counts and the "plate too small" pre-flight check nest2d already does well.
- Export: single-sheet DXF, multi-sheet ZIP of DXFs. SVG export as a stretch (useful for laser software that prefers SVG).
- Project-style persistence consistent with whatever session/storage pattern RapidTool already uses (see `packages/storage` in Fixture/ShadowBox — `useFileSession`, `FileAutoSave`).
- **Bend-line recognition and bend-aware nesting** (§5's revised persona scope — beyond nest2d parity, since nest2d itself has no bend concept; the closer reference here is Nest&Cut's cut/mark/bend classification). A DXF's bend lines need to survive import without being mistaken for cut geometry (a hole, or a separate stray part), and the nesting algorithm needs to leave enough clearance around a bend for the part to actually fold without its press-brake tooling fouling a neighboring part. Not yet designed — see "Open questions" and `PROGRESS.md` for where this stands.

**Explicitly deferred (v1.1+):**
- Strip/coil nesting mode.
- SVG import (nest2d itself is DXF-first now).
- Any billing/credits UI.
- Email notification for long-running jobs.

---

## 7. UX flow — expressed as RapidTool workflow steps

RapidTool's established pattern (SoftJaws' 7 steps, Fixture's 6, ShadowBox's `Photo → Detect Paper → Trace Tools → Layout → 3D Design → Export`) is a **linear, gated workflow** rendered via `DashboardLayout` + `useWorkflowStore`, with a right-side `ContextOptionsPanel` per step. This product should be no exception:

| # | Step | Role | Gate to advance |
|---|---|---|---|
| 1 | **Import Parts** | Upload DXF file(s); parse and extract closed-loop parts; per-part thumbnail + dimensions (mirrors SoftJaws' `import/` step and nest2d's `FileParts.vue`/`ProjectFiles.vue`). | ≥1 part imported |
| 2 | **Part Quantities & Rotation** | Set quantity per part; per-part or global rotation-allowance setting. | ≥1 part with quantity > 0 |
| 3 | **Sheet Setup** | Sheet width/height, **part gap** (kerf between parts) and **sheet border gap** (margin reserved on all four sheet edges — a real geometric constraint, not just spacing's alias; added session 16 after a direct competitor-screenshot comparison showed these as two independent controls, not one) as separate settings, sheet count, material preset (optional — nice-to-have catalog of common sheet sizes/materials). | Sheet dimensions, minus the border gap, valid and ≥ largest part's bounding box (nest2d's exact pre-flight check, extended to account for the usable area) |
| 4 | **Nest** | Run the algorithm in the browser's Web Workers (§9.1); progress indicator; `status: idle/running/success/error`. | Nest completes with ≥1 part placed |
| 5 | **Review Results** | 2D viewport (not 3D — this is a flat-nesting problem) showing the nested sheet(s); per-sheet pagination if multi-sheet; placed/unplaced count; re-nest affordance if settings changed since last run (nest2d's "Change settings or files to generate again" pattern, reused as an `isNewParams`-style gate). | — |
| 6 | **Export** | Download DXF (single) / ZIP (multi-sheet); SVG stretch goal. | — |

This is a straight adaptation of nest2d's actual UX (which is good — via `MainSettings`/`StripSettings`, `ResultModal`, the requested/placed readout) into RapidTool's step-gate idiom instead of nest2d's single-page-with-modal-result idiom. The 2D viewport in step 5 is the one genuinely new UI surface relative to Fixture/SoftJaws/ShadowBox (which are all 3D-viewport-first); it should be a new `cad-ui` primitive if another future 2D-layout product would want it too (candidate: an SVG/canvas pan-zoom viewer), otherwise it stays local to this app's `src/` (`Viewport2D`).

---

## 8. Design system reuse plan

Following the "would another RapidTool product use this unchanged?" test from `packages/cad-ui/CLAUDE.md`:

**Reuse as-is from `cad-ui`:**
`DashboardLayout`, `useWorkflowStore` (configure the 6 steps above), `useUIStore`, `CollapsiblePanel`, `NumberInput`, `PartThumbnail`, `StepProgress`, `SkipStep`, `LoadingIndicator`/`LoadingOverlay`, `Button`/`Accordion`/`Badge`/`DropdownMenu`, `RapidToolLogo`, `ThemeToggle`.

**Reuse from `cad-core`, narrowly:** the STL parser and CSG engine aren't relevant here (DXF, not STL/mesh), but the file-download utility (`downloadFile(data, name, mime)`) and any dimension-agnostic bbox helpers are directly reusable.

**New pure-algorithm package — `packages/nest-core`:** DXF parsing/writing, 2D polygon math, and the nesting algorithms (BLF, then NFP) live here, not in `cad-core` — `cad-core`'s own charter is 3D mesh algorithms, and more importantly, this code needs to be **isomorphic**: it has to run identically in a browser Web Worker (the app) and in plain Node (the tests and benchmarks). That constraint alone argues for a dedicated package with zero dependency on anything React/DOM/Three.js — see `packages/nest-core/CLAUDE.md`.

**New, app-local (`src/`):** part-extraction/dedup UI logic, the 2D sheet viewport component, sheet/material presets, all nest-domain Zustand stores (`nestStore`, `sheetStore`).

**Storage pattern:** copy Fixture/ShadowBox's `packages/storage` (`useFileSession`, `FileAutoSave`, `UndoRedoManager`) rather than reinventing project persistence — this is exactly the "named project, re-open later, autosave" behavior nest2d also has, and RapidTool already has a working implementation of it. Deferred to Phase 2 (§11) — not needed for the Phase 1 MVP loop.

---

## 9. Technical architecture

**See also `docs/COMPETITIVE-RESEARCH.md`** — the combined, hands-on findings from live-testing Nest&Cut's actual product and reading nest2d's actual current source code (both session 17-18), including direct confirmation of nest2d's jagua-rs/`lbf` engine, its job-queue and credit-system patterns, and a real gap in its own hole/part classification that this project's parser no longer shares.

### 9.1 Where does the nesting computation run? — RESOLVED: browser only

**Decision (2026-12-07): nesting runs only in the browser, in Web Workers. There is no backend compute path.** This replaces the 2026-09-03 plan below, kept for history, which added a `RapidTool-Backend` `JobType.NEST_LAYOUT` overflow path past a complexity threshold. Why it was dropped:
- The true-shape engine is an anytime search with a time budget, not a one-shot computation whose cost grows without bound, so a browser always finishes a job in bounded time; a server would only buy more search time, at a per-job cost RapidTool otherwise never pays.
- The shared backend pool (5 concurrent jobs across every product) would turn Nest's heavy jobs into a queue shared with Fixture exports.
- Client compute keeps Nest on the same cost model as SoftJaws and ShadowBox, and keeps business-model choices (§12, question 3) free of a compute bill.

Large jobs are therefore an engine-scaling problem (`packages/nest-core`), not a routing one. The backend tasks that followed from the old plan were closed with this decision.

**Superseded plan (2026-09-03), for history:**

**Decision: client-side Web Worker by default; `RapidTool-Backend`'s existing job queue as the overflow path.** This was an open decision in earlier drafts of this PRD; resolved after reading `RapidTool-Backend`'s `backend/src/services/jobQueue.service.ts` (BACK-SCALE-02) directly.

**What already exists there, reusable as-is:** a generic, durable, Postgres-backed job queue — `SELECT ... FOR UPDATE SKIP LOCKED` claiming, max 5 concurrent jobs, SSE progress streaming per job, S3 input/output, presigned download URLs, priority + queue-position estimate. It currently supports one `JobType`: `EXPORT_WORKPIECE`, built for Fixture designs exceeding a complexity threshold (ADR-03: triangles × components > 2,000,000).

**Important nuance, not to gloss over:** `EXPORT_WORKPIECE` today is a durable-async *wrapper*, not a compute backend — read `runExportWorkpiece()` in that file. Phase 1 (current, there) is "client pre-computes the export and uploads to S3; backend just verifies the file and hands back a durable download URL." Actual server-side *compute* is explicitly still a "Phase 2 (future)" note in that file. So adding Nest's overflow path gets durable async + progress + resumable download for free, but if it needs to actually *compute* server-side (rather than just track a client-computed result), someone has to write that runner.

**The plan:**
- **Default path:** nesting runs in a Web Worker in the browser, using `packages/nest-core`'s algorithm (BLF for v1, NFP for v1.1). Zero marginal server cost — matches how SoftJaws (CSG) and ShadowBox (OpenCV.js) already do heavy compute.
- **Overflow path:** define a Nest-equivalent complexity threshold (e.g. total placed-part instances × average polygon vertex count, or a wall-clock estimate reported by the client worker itself before committing to a full run). Past it, submit to `RapidTool-Backend` as a new `JobType.NEST_LAYOUT`, following `EXPORT_WORKPIECE`'s exact pattern. **Reference data point from nest2d's own implementation:** it routes by raw DXF entity count, not part/vertex count — files ≤999 entities go to a "normal" worker pool, files above that get re-tagged (`worker_tag`) and re-queued to a second pool configured for up to 999,999 entities (`workers/fileprocessing/core/main.py`, `MAX_ENTITY_LIMIT` env var per pool in `docker-stack.yml`). Simpler than the vertex-count/wall-clock ideas above, and cheap to compute before any real parsing — worth considering as a first-pass heuristic once real benchmarking data exists (§10).
- **The overflow runner reuses `packages/nest-core`**, not a second hand-written Node algorithm — this is *why* `nest-core` must stay isomorphic (§8, and see its own `CLAUDE.md`).
- **Capacity note:** the backend's worker pool caps at 5 concurrent jobs, shared across *all* job types in the whole backend, not per-product. Large Nest jobs will compete with large Fixture exports for the same slots — a real capacity-planning input, not a hypothetical.

Options considered and why Option A (client-first) won over a from-scratch backend (nest2d's own approach) or a naive hybrid: client-side compute costs RapidTool nothing per job regardless of concurrent users, matching every other RapidTool product's cost model; nest2d's own server-cost/credit-metering model is a symptom of *not* having this option, not evidence it's necessary. The "hybrid" isn't even new work — it's already-existing shared infrastructure once `NEST_LAYOUT` is added.

**Confirmed via direct re-read of nest2d's actual implementation**, not assumed: nest2d runs 100% of its nesting and DXF parsing on the backend — "No client resource require — All calculation done by server" is literally their own marketing copy. Their engine (`jagua-rs`, compiled to a native `lbf` binary) is invoked as a subprocess with a 3600-second timeout; they never attempted a WASM port either, going full-server instead — independent confirmation that WASM-porting a Rust NFP engine is genuinely hard, not just a RapidTool assumption (§9.2). This is the direct cause of nest2d needing a credit/subscription system at all (§12, open question 3) — a cost this architecture is specifically designed to avoid inheriting.

### 9.2 Algorithm approach

- **v1 (shipped):** Bottom-left-fill (BLF) heuristic, evolved from axis-aligned bbox collision to hull-accurate collision plus shelf-based row packing (see `PROGRESS.md` sessions 10/13) and bend-clearance spacing (session 14). Simple, fast, well-understood, and — per direct research into the algorithm literature behind this exact category (below) — an honestly-limited *construction heuristic*, not a ceiling to chase past with more tuning.
- **v1.1 (quality upgrade) — RECONSIDERED, not yet NFP by default.** This PRD previously assumed the next upgrade was straightforwardly "No-fit-polygon (NFP) based placement." Direct research into the actual engines behind nest2d and the wider open-source nesting space (not assumed — read `jagua-rs`'s own README and the `Sparrow` paper, arXiv 2509.13329, both by the same authors nest2d's strip mode depends on) complicates that plan:
  - `jagua-rs`'s own bundled reference placer is literally called **LBF ("left-bottom-fill")** — the same algorithm family ours is built on — and its README states outright it "should **not** be used as an optimization algorithm for any real-world use case" due to "very chaotic" solution quality. Independent, credible confirmation that a v1-family heuristic (ours included) has a real, acknowledged ceiling — not surprising, but now sourced rather than assumed.
  - The Sparrow paper is equally direct that **NFP-based and raster-based placement have "serious limitations regarding robustness and precision,"** and that construction heuristics (BLF) "lag significantly behind" the actual state of the art. The approach that wins on published benchmarks (5%+ denser than prior best, 11 of 13 benchmark instances improved) is a third family: **iterative improvement / guided local search** — start from a placement that's allowed temporary overlaps, then iteratively resolve collisions via guided local search with escalating cost weights on persistent conflicts, in two phases (aggressive-shrink exploration, then fine-tune compression).
  - `SVGnest` (the JS-native NFP+genetic-algorithm reference implementation this project's own tech stack could most directly draw from) independently confirms the NFP path's real cost: reaching commercial-comparable density took it **~5 minutes of optimization runtime** in-browser — a concrete data point on what "just do NFP" actually costs, separate from the robustness concern above.
  - **Net effect on this PRD:** v1.1's target algorithm family is now an open, evidence-backed question rather than a settled "NFP" default. A Sparrow-style iterative-improvement approach is the better-supported target on paper, but porting it isn't a drop-in either — Sparrow itself is Rust, so the exact same WASM-isomorphism problem this PRD already flags for a Rust NFP engine applies here too (a hand-rolled TS implementation of the *technique* — sampling, temporary overlaps, guided local search — is more realistic than porting Sparrow itself). Do not silently build toward NFP on the old assumption; this needs its own short design pass (candidate algorithms, a small benchmark set, a go/no-go on hand-rolling vs. WASM) before committing engineering time, given how large the gap between "sounds right" and "actually competitive" turned out to be for this specific category.
  - ~~One claim flagged for re-verification~~ — **Re-verified directly (session 17-18), confirmed exactly as originally stated.** §9.1 below states nest2d's main engine is "`jagua-rs`, compiled to a native `lbf` binary" — cloned nest2d's current source fresh and read `workers/nesting/Dockerfile` directly: it builds `jagua-rs` via `cargo build --release` and copies the resulting `lbf` binary into the runtime image; `main.py` invokes it via `subprocess.run(['lbf'], ...)` over stdin/stdout JSON. nest2d did *not* write its own placer on top of `jagua-rs` — it ships the bundled, disclaimed `lbf` reference implementation as-is (with a 5000-sample, 20%-local-search config, not pure single-pass BLF — see `docs/COMPETITIVE-RESEARCH.md` §2.2 for the nuance). This is now a confirmed fact, not a claim to re-check again.
- **Multi-sheet overflow:** once a sheet is full, start a new sheet, up to the configured sheet count — same behavior as nest2d's `sheetCount` parameter.
- **Strip mode (deferred):** 1D strip packing (fixed height/width, unbounded other dimension) is a materially different algorithm from 2D bin packing, not a parameter tweak — treat it as its own feature in v1.1+, exactly as nest2d's own git history shows it arrived after the core 2D mode.

### 9.3 File format handling

- **DXF import:** parse closed polylines/entities into part outlines. This needs a real DXF parser (arcs, polylines, splines-to-polyline tessellation) — evaluate an existing JS DXF library before hand-rolling one; nest2d's own dependency list (`dxf-viewer` for *display*) is a useful pointer but their *parsing* is server-side Python (`dxf_utils.py`), which we won't reuse directly since this is a JS/TS stack.
- **DXF export:** write the nested layout back out per-sheet as DXF (and SVG as a stretch), preserving original part geometry (not re-tessellated/lossy).
- Reuse `cad-core`'s `downloadFile()` for the browser-download mechanics either way.

### 9.4 New stores

- `nestStore` (Zustand): imported parts (geometry metadata + bbox + quantity + rotation setting), the current `NestResult` (§9.1, `packages/nest-core/CLAUDE.md`).
- `sheetStore` (Zustand): width/height, part gap (spacing), sheet border gap, sheet count, material preset — mirrors SoftJaws' `viseStore` role (global config that downstream steps depend on).
- The `NestResult` shape is the shared contract between the two compute paths — see root `CLAUDE.md`'s Invariant 1.

---

## 10. Non-functional requirements

- **File limits:** match or exceed nest2d's stated limits as a starting bar (20 files, 5MB each — confirmed still the current UI copy verbatim, `components/DxfUpload.vue`) — revisit once real DXF part-count/complexity data exists. **Note:** nest2d's own limit is UI-copy only, not enforced server-side anywhere in its API — RapidTool-Nest's client-side enforcement (`ImportStepContent.tsx`) already matches or exceeds nest2d's actual behavior here, not just its stated intent.
- **Performance budget:** a nest run should give the user feedback (progress or at least a spinner with elapsed time) within 1–2s of starting, and the v1 BLF algorithm should complete typical shop jobs (≤50 unique parts, ≤500 total placed instances) well under nest2d's own async-job UX threshold (they added email notification specifically because jobs can take minutes) — target seconds, not minutes, for the client-side v1 algorithm's target job sizes; document the practical part-count ceiling once benchmarked, and use that data to set the §9.1 overflow threshold rather than guessing it.
- **Failure UX:** replicate nest2d's clear pre-flight ("plate too small: need at least W×H, current plate is w×h") and post-run ("no solution found, N of M parts placed") messaging — this is genuinely good UX worth matching exactly, not reinventing.
- **Theming/accessibility:** same bar as the rest of the suite (CSS-variable theming, dark/light).

---

## 11. Engineering project plan

### Phase 0 — Setup
- Scaffold `package.json` + workspaces in this repo (`RapidTool-Nest`) following the Fixture/SoftJaws/ShadowBox monorepo shape: `src/`, `packages/cad-ui/`, `packages/cad-core/`, `packages/nest-core/`, `packages/storage/`.
- Copy `cad-ui` and `cad-core` from the most structurally similar sibling as the starting point, then prune what's irrelevant. **Superseded in execution:** `cad-ui` was copied from Fixture per explicit founder direction, not ShadowBox as planned here; `cad-core` was built minimal rather than copied at all, once all three siblings turned out to share the same heavy 3D-mesh peer deps with nothing lighter to borrow. See `PROGRESS.md`'s Phase 0 notes and `packages/cad-core/CLAUDE.md` for the reasoning.
- Stand up the empty `DashboardLayout` shell with the 6 workflow steps registered (stubs) and step gates wired, before any real feature logic — fastest way to get something demoable and to validate the design-system reuse assumption (§8) early.
- **Status: not started.** See `PROGRESS.md` for the live checklist — that file is authoritative over this section for day-to-day status; this section is the plan, not the tracker.

### Phase 1 — MVP core loop (largest phase)
1. DXF import + part extraction (step 1) — riskiest new dependency (DXF parsing is fiddly); spike it first.
2. Quantities & rotation (step 2).
3. Sheet setup + pre-flight validation (step 3) — straightforward, low risk, do in parallel with #1.
4. BLF nesting algorithm in a Web Worker (step 4) — second-riskiest item; spike alongside DXF parsing since both gate everything downstream.
5. 2D result viewport + placed/unplaced readout (step 5).
6. DXF export, single + multi-sheet ZIP (step 6).

**Exit criterion:** a user can upload real shop DXFs, set a sheet size, get a nested layout, and download cut-ready files — full parity with nest2d's core loop, BLF quality (not yet NFP quality).

### Phase 2 — Quality & parity gaps
- A genuine packing-density upgrade past BLF — target algorithm family now an open question, see §9.2's reconsideration above (not a default "do NFP" anymore). Partially addressed (session 25): `nestBLF` gained a downward gravity-compaction pass closing dead space the shelf model leaves — still not NFP, but a real density improvement within the BLF family, not a stand-in for the still-open algorithm-family decision.
- Strip/coil nesting mode.
- ~~SVG export~~ — **implemented (session 20).** `packages/nest-core/src/export/svgWriter.ts`, true mm scaling, laser/CNC CAM layers (cut-interior, cut-outer, bend-lines, sheet-boundary, common-cut). See `PROGRESS.md` session 20.
- ~~Material/sheet-size presets catalog~~ — **implemented (session 19).** `src/features/sheet-setup/presets.ts` — Imperial & Metric standard sheet sizes plus material kerf recommendations. See `PROGRESS.md` session 19.
- ~~Project persistence via `packages/storage`~~ — **implemented**, pulled forward into Phase 1 (see Phase 1 notes above and `PROGRESS.md`'s "Undo/Redo + Save/Load").
- ~~Micro-joints / holding tabs~~ — **implemented (session 16).** Small uncut bridges left in the cut path so a part doesn't fall through the cutting bed or shift from gas-jet pressure before the operator manually snaps it free — a real, practical gap for the confirmed cut-*and*-bend persona (docs/PRD.md §5). Pure export-time transform (`packages/nest-core`'s `applyTabs` + `writeDXF`'s `TabConfig`), a toggle in the Export step, defaults of 4 tabs × 3mm adjustable per export. See `PROGRESS.md`'s session 16 entry.
- ~~Sheet border gap~~ — **implemented (session 16).** Direct competitor-screenshot comparison (Nest&Cut) showed part-gap and sheet-border-gap as two independent controls; this app previously had only one (`spacing`, part-to-part only). `nest-core`'s `SheetConfig.borderGap` is a real geometric constraint (no placement may ever enter the margin), not cosmetic — see `PROGRESS.md`'s session 16 entry.
- **Nesting settings still deliberately NOT added this session, to avoid a repeat of a past false-capability claim already caught and fixed in this codebase** (`PROGRESS.md`'s "Nest step's help text claimed a backend-overflow path exists" entry): a time/quality budget slider (the competitor's screenshot shows one, "Fast/Balanced/Quality," 300s) — this only means something honest once there's a genuinely iterative/anytime algorithm to budget time against, which is exactly the still-open §9.2 algorithm-family decision, not something `nestBLF` (a one-shot heuristic) can honestly expose. Revisit together with §9.2, not before it. Also deferred, lower priority: a richer rotation-mode UI (current binary "allow 90° rotation or not" checkbox is honest for what `nestBLF` actually supports — `rotationAllowed: 'free'` is already silently approximated with the same four right angles, so a UI that *looks* like it offers true free rotation would overclaim), a "Machine" profile selector (decorative even in the competitor's own screenshot — no real per-machine export behavior differs yet on either side), and multiple independently-sized named sheets in one job (bigger data-model change — `sheetStore`/`SheetConfig`/export all currently assume one uniform sheet × count).

### Phase 3 — Suite integration & polish
- ~~`RapidTool-Backend` overflow path~~ — **dropped (2026-12-07).** Nesting runs only in the browser; see §9.1.
- Cross-product entry points (e.g. "Send to Nest" from a Fixture/SoftJaws flat-profile export, if that's a real workflow — validate with users before building).
- Whatever RapidTool's shared account/entitlement system is (this PRD deliberately does not assume nest2d's Stripe+credits model — see open question in §12).
- ~~Remnant / offcut tracking~~ — **implemented (session 22).** `packages/nest-core/src/remnant/remnant.ts` (`calculateSheetRemnant` — guillotine shear-cut rectangular remnant extraction — and `writeRemnantDXF`), `src/stores/remnantStore.ts` (persisted saved-remnant inventory), a viewport overlay toggle, a Step 5 dashboard card, a Step 6 direct DXF download, and saved remnants offered back as Step 3 sheet options — the full loop from "cut a sheet" to "nest into its own leftover" described below, not just an algorithm change. See `PROGRESS.md` session 22.
- ~~Common-line cutting~~ — **implemented (session 23).** `packages/nest-core/src/common-cut/commonCut.ts` (`findSheetCommonCuts`/`getCollinearOverlap`, 0.05mm tolerance, >=1.0mm minimum overlap) and `commonCutWriter.ts` (outline decomposition + shared-interval subtraction), a dedicated `COMMON_CUT` DXF layer, SVG export support, a Step 5 savings readout, and an opt-in/opt-out Step 6 toggle. Implemented within the existing BLF placement (shared edges detected post-placement, not targeted as a placement objective) — revisiting this to actively *target* edge-coincidence during placement is still open, tied to the §9.2 algorithm-family decision. See `PROGRESS.md` session 23.

### Suggested sequencing rationale
DXF parsing and the nesting algorithm are the two components with no RapidTool precedent to lean on (everything else — layout, gates, stores, file download, project persistence — is "do what SoftJaws/ShadowBox/Fixture already do"). De-risk those two first with throwaway spikes before investing in the full step-by-step UI around them.

---

## 12. Open questions

1. ~~Compute location~~ — **Resolved**, see §9.1: browser only (revised 2026-12-07; the backend overflow path was dropped).
2. ~~Product naming~~ — **Resolved.** Renamed from the repo's initial `RapidTool-Nest2D` to **`RapidTool-Nest`**, specifically to put clear distance between this product and the reference project's own name ("nest2d") — a deliberate call, not left to momentum from how the repo happened to be created.
3. **Business model:** does this ship free (loss-leader / suite-value-add), bundled into an existing RapidTool plan, or does it need its own metering like nest2d's credit system? Affects whether Phase 3 needs real billing work, and interacts with §9.1's compute-cost model (client-side compute is "free" to RapidTool regardless of the business model chosen, which somewhat decouples this decision from the architecture one). **Reference data point, not a recommendation:** nest2d currently runs two overlapping models mid-migration — a legacy pay-per-nest credit system (-10 balance per completed job) and a newer subscription model (3 free nesting operations, then $7.99/month with a 7-day free trial, 30-day no-questions refund policy). Its own server-side-only compute architecture (§9.1) is *why* it needs metering at all — a cost RapidTool's client-first architecture deliberately avoids inheriting, regardless of whatever business model gets picked.
4. **DXF-only or DXF+SVG import?** nest2d has drifted to DXF-only in practice; confirm that's the right v1 scope for this audience.
5. **Cross-suite integration depth:** is "nest a profile exported from another RapidTool product" a real, prioritized use case, or a nice-to-have for later? Changes whether Phase 3's integration work should move earlier.
6. ~~Bend-line convention~~ — **Resolved (session 14), confirmed and extended on real files (session 17).** Session 14 researched and shipped layer/linetype-based bend-line detection (`BEND`/`fold` keyword matching). This question had also speculatively named `INTERIOR_PROFILES`/`OUTER_PROFILES` as a possible vendor layer convention for part-boundary-vs-cutout classification, based only on what Nest&Cut's UI implied. Session 17 confirmed this directly (all 5 real shop DXFs tested use exactly `OUTER_PROFILES`/`INTERIOR_PROFILES`/`BEND` as their literal layer names) and shipped the extension: `groupLoopsIntoParts` now reads this convention as the primary signal for hole-vs-part classification, ahead of the pre-existing geometric even-odd heuristic — sourced against Autodesk Inventor/Solid Edge/Onshape's real default export conventions, not just this one file. See `PROGRESS.md` session 17.

---

## 13. Success metrics (draft — refine as real usage data exists)

- Time from DXF upload to downloaded cut-ready file (target: under a few minutes end-to-end for a typical job, matching nest2d's own "in under 10 minutes" framing style used elsewhere in the RapidTool family, e.g. ShadowBox's README).
- Packing efficiency (used sheet area / total sheet area) on a benchmark part set — track BLF (v1) vs. whatever v1.1 algorithm family gets chosen (§9.2 — no longer assumed to be NFP) to justify the Phase 2 investment.
- % of nest runs that place 100% of requested parts on the first try (pre-flight validation should push this high).
- Adoption by existing Fixture/SoftJaws/ShadowBox users (suite cross-sell signal) vs. net-new users (standalone-tool signal) — different growth stories, worth tracking separately from day one.
