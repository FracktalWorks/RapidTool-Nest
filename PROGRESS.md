# RapidTool-Nest — Progress

**Last updated:** 2026-09-03
**Branch:** `main`
**This file is the project's memory across sessions until the project ships.** Read it before claiming any step is done; update it proactively after any meaningful change (`/progress` runs the checklist). If this file and a `CLAUDE.md` disagree, this file wins for *current status* — but flag the mismatch so the `CLAUDE.md` gets corrected too.

---

## Where things stand, in one line

Architecture, harness, and planning docs exist. No application code exists yet. Nothing has been scaffolded — no `package.json`, no build, no dev server. Phase 0 (below) has not started.

---

## Phase checklist (from `docs/PRD.md` §11)

### Phase 0 — Setup
- [x] PRD written and reviewed (`docs/PRD.md`)
- [x] Root + per-package `CLAUDE.md` architecture reference written
- [x] `.claude/` harness (settings, hooks, `/progress`, `/verify`, `nest-verifier` agent) in place
- [x] `PROGRESS.md` (this file) established
- [ ] `package.json` + monorepo workspace scaffolded
- [ ] `cad-ui` and `cad-core` copied in from a sibling repo (ShadowBox is the nominated closest analog) and pruned
- [ ] Empty `DashboardLayout` shell with the 6 workflow steps registered as stubs, gates wired
- [ ] Confirm the design-system-reuse assumption (`docs/PRD.md` §8) holds once real code lands here

### Phase 1 — MVP core loop
- [ ] Step 1 — Import: DXF parsing spike (`nest-core`), part extraction, thumbnails
- [ ] Step 2 — Quantities & rotation
- [ ] Step 3 — Sheet setup + pre-flight validation
- [ ] Step 4 — BLF nesting algorithm in a Web Worker, `NestResult` contract implemented
- [ ] Step 5 — 2D result viewport (`Viewport2D`), placed/unplaced readout
- [ ] Step 6 — DXF export, single + multi-sheet ZIP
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
| 1 | Import | Not started — spec in `docs/PRD.md` §7, dir shape in `src/features/CLAUDE.md` |
| 2 | Quantities & Rotation | Not started |
| 3 | Sheet Setup | Not started |
| 4 | Nest | Not started — this is where the compute-path architecture (root `CLAUDE.md`) actually gets exercised for the first time |
| 5 | Review Results | Not started |
| 6 | Export | Not started |

---

## What's next (priority order)

1. Scaffold `package.json` + workspaces, copy `cad-ui`/`cad-core` from ShadowBox, stand up the empty step shell (rest of Phase 0).
2. Spike DXF parsing in `nest-core` — flagged in the PRD as the riskiest new dependency; do this before committing to a full Step 1 UI.
3. Spike the BLF nesting algorithm in a Worker — second-riskiest item, de-risk alongside DXF parsing.
4. Everything else in Phase 1 follows once those two spikes de-risk the unknowns.

---

## Open questions still blocking real scoping (from `docs/PRD.md` §12 — unresolved as of this update)

1. Business model — free suite add-on vs. bundled vs. metered, undecided.
2. DXF-only vs. DXF+SVG import scope for v1 — undecided.
3. Cross-suite integration depth/priority — undecided.

**Resolved this session:**
- Compute location — client-side Web Worker by default, `RapidTool-Backend`'s existing job queue as the overflow path via a new `JobType.NEST_LAYOUT`. See root `CLAUDE.md`'s "Compute architecture" section.
- Product naming — renamed from `RapidTool-Nest2D` to **`RapidTool-Nest`**, deliberately, to avoid a name this close to the reference project's own ("nest2d").

---

## Known issues

None yet — no code exists to have issues in.

---

## Session log

| Date | Summary |
|---|---|
| 2026-09-03 | Repo initialized. PRD, root + per-package `CLAUDE.md` files, `.claude/` harness, this file, and `README.md` written and committed. No application code yet. |
| 2026-09-03 | Renamed product/repo from `RapidTool-Nest2D` to `RapidTool-Nest` across all docs and the harness (`nest2d-verifier` → `nest-verifier`), to avoid a name this close to the reference project's own. GitHub-side repo rename still pending — no tool available in this session to do it directly; needs a manual rename in repo Settings (see note to founder). |
