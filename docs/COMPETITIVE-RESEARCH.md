# Competitive research — Nest&Cut (live) + nest2d (source) — combined findings and path to the final phase

**Date:** 2026-10-01 (session 17-18)
**Status:** Living document — this is the synthesis point for every competitor investigation done across this project's history (marketing-page reads, live screenshots, algorithm-literature research, and now firsthand hands-on testing of both reference systems). `docs/PRD.md` holds the product requirements; `PROGRESS.md` holds the session-by-session narrative; this file holds the comparative evidence base those two draw on, so a future session doesn't have to re-derive it.

**Why this exists:** earlier research in this project leaned on marketing copy and static screenshots, and was explicitly called out mid-project for being too abstract ("you're sort of simply hallucinating"). Since then, every claim here was obtained one of three ways: (1) live, authenticated use of the real Nest&Cut product with our own real shop DXF files, screenshotted and/or asserted against in a live browser; (2) direct reading of nest2d's actual current source code (cloned fresh this session, not recalled from an earlier skim); (3) direct inspection of our own real test files' raw bytes. Nothing here is inferred from a feature list or a pricing page.

**Algorithm landscape (session 42):** [research/nesting-algorithm-landscape.md](research/nesting-algorithm-landscape.md) surveys how SigmaNEST, ProNest, Lantek, Nest&Cut, SVGnest/Deepnest, jagua-rs/sparrow and the academic literature approach nesting, and where our NFP + LAHC engine sits. Its source notes are in [research/nesting-algorithm-landscape-notes/](research/nesting-algorithm-landscape-notes/). Unlike the sections below, it works from public claims and published papers, not hands-on testing.

---

## 1. Nest&Cut — live, authenticated, hands-on (app.nestandcut.com)

Logged in with user-supplied credentials, created a fresh project, and uploaded the same 5 real shop DXFs used throughout this project's own testing (`Top_Plate_Sheet_Metal_Section_T_1.2mm.dxf` — the 24-bolt-hole plate — plus 4 `Z_Frame_*.dxf` files).

### 1.1 Flow structure: 3 steps, not 6

**Set → Nest → Cut.** Their "Set" step bundles what we split across three steps (Import, Quantities, Sheet Setup) into one screen. Not necessarily a reason to collapse our own steps — our step-gate model has its own value — but worth naming the difference explicitly rather than assuming parity.

### 1.2 Preview timing — resolves a live question about our own Import step

- Uploading creates **one card per uploaded file** (not exploded per internal part) — same model we use.
- Each card shows a **loading spinner while a thumbnail renders server-side** — confirmed to take 15–30+ seconds for 5 files. This is a materially heavier, server-bound architecture, not just a UI choice; our own client-side parsing is instant by comparison.
- Once ready, each card shows a **real rendered thumbnail of the actual part shape**, directly in the main content area as a **prominent card grid** — not a shared "lay everything out on a sheet" canvas. There is no sheet-shaped preview anywhere in their Set step.
- **Direct implication for us**: our Import step's main content area currently shows nothing (a placeholder message, as of this session's Viewport2D step-awareness fix) while the real preview data already exists in a cramped sidebar list. Nest&Cut's answer to "what goes in the big area right after upload" is a **prominent per-file thumbnail grid**, not a sheet preview and not an empty placeholder. This is a concrete, scoped UI gap — see §4.

### 1.3 Layer-based classification — directly validates this session's parser fix

A left-hand panel lists **every distinct layer name found across all uploaded files** with a per-layer **Cut / Mark / Info** toggle:

```
BEND              [Cut] Mark  Info
INTERIOR_PROFILES [Cut] Mark  Info
OUTER_PROFILES    [Cut] Mark  Info
```

This is the exact `OUTER_PROFILES`/`INTERIOR_PROFILES`/`BEND` convention found in our own real test files, surfaced as a **named, user-adjustable, global classification control** — not a one-shot internal heuristic. Tested live: switching `INTERIOR_PROFILES` to "Mark" triggered a real server-side re-render of the plate's thumbnail. Two confirmations that matter directly to us:

1. **The plate with 24 bolt holes rendered as exactly one card/thumbnail**, with the interior cutout visible as a void, no "N parts" badge — independently confirming the layer-based hole/part classification fix shipped earlier this session (`packages/nest-core/src/dxf/parser.ts`) reaches the *same correct answer* as a real production competitor, on the *same real file*.
2. **Their system exposes this as a user override**, not just an automatic guess. Our fix is automatic-only (no UI to correct a misclassification). This is the one respect in which their design is more mature than ours — see §4.

### 1.4 Nesting settings (from screenshots gathered earlier this session, not yet re-confirmed live due to the paywall below)

Part gap and Sheet border gap as separate fields (matches our own just-shipped `borderGap`); rotation as a mode dropdown + explicit angle-step + flip toggles; a Fast/Balanced/Quality time-budget slider (300s); a Machine profile selector (decorative — see §4 of `docs/PRD.md`, "deliberately not implemented").

### 1.5 Business model — subscription-gated past "Set"

This trial account could not progress to "Nest" (quantities/sheet settings) or "Cut" (export) — repeated attempts either hung on an infinite loading spinner or silently failed to navigate, consistently across several runs, with no real API error in the console (only CSP-blocked ad/analytics calls, irrelevant noise). The red "Please subscribe to continue using Nest&Cut" banner is a real, enforced gate, not just upsell copy — Set-step viewing works, actual nesting compute does not.

---

## 2. nest2d — fresh source read (github.com/VovaStelmashchuk/nest2d, cloned this session)

Earlier project research characterized nest2d from its README and partial source skims. This session cloned it fresh and read the actual current implementation end to end for the parts that matter to us. One correction and several confirmations resulted.

### 2.1 Architecture: Nuxt (Vue) monolith + 4 separate Python microservices, not yet the Kotlin migration the README describes as planned

```
nuxt.config.js, pages/, components/      ← Nuxt frontend + its own Nitro backend (auth, payments, project/job orchestration)
workers/fileprocessing/   (Python)       ← DXF parsing for the "project" (sheet) nesting mode
workers/nesting/          (Python)       ← nesting compute for the "project" mode
workers/stripfileprocessing/ (Python)    ← DXF parsing for "strip" (coil/unbounded-length) mode
workers/stripnesting/     (Python)       ← nesting compute for "strip" mode
```

Each worker is its own Dockerfile/service, coordinated via MongoDB-backed job documents — not a Kotlin rewrite (the README's stated future plan hasn't landed in this clone).

### 2.2 The nesting engine: jagua-rs's `lbf` binary, confirmed directly from the Dockerfile — closes a previously-flagged open question

`workers/nesting/Dockerfile`:
```dockerfile
FROM rust:1.83 as builder
...
WORKDIR /app/jagua-rs
RUN cargo build --release
...
COPY --from=builder /app/jagua-rs/target/release/lbf /usr/local/bin/lbf
```

`workers/nesting/main.py` invokes it via `subprocess.run(['lbf'], input=json_string, capture_output=True, text=True)` — a stdin/stdout JSON protocol, not a library binding. This **directly confirms**, via the actual build pipeline rather than inference, the claim `docs/PRD.md` §9.1 had explicitly flagged for re-verification ("nest2d's main engine described as 'jagua-rs, compiled to a native lbf binary' — predates finding that LBF is explicitly disclaimed for production use; needs a fresh direct read before citing either way again"). **The fresh read confirms it exactly as originally stated.** nest2d's production nesting engine really is jagua-rs's own disclaimed reference placer.

One refinement worth keeping: the actual config passed to `lbf` (`workers/nesting/core/nesting_input_builder.py`, `test_lbf.py`) includes `n_samples: 5000` and `ls_frac: 0.2` (a local-search fraction) alongside the placement call — meaning `lbf` isn't a single-pass naive bottom-left-fill the way "LBF" might suggest in isolation; it samples 5000 candidate configurations and applies local-search refinement to 20% of them. It's a lighter-weight relative of the iterative-improvement family the Sparrow paper (same author, same jagua-rs engine) describes as the real state of the art — genuinely more than naive BLF, genuinely less than Sparrow's full guided local search. Still the same algorithm jagua-rs's own README disclaims for production use; the nuance doesn't overturn that, it just means "pure BLF" was slightly too strong a characterization of what's actually running.

**Correction after reading the `lbf` crate's own source directly (not just the Dockerfile), prompted by this session's pre-nest-preview gap investigation** (`lbf/src/opt/lbf_bpp.rs`, `search.rs`, `loss.rs` — github.com/JeroenGar/jagua-rs): the previous characterization above ("sampled BLF + local-search refinement") still implies a shelf/strip algorithm with sampling bolted on. It isn't one. There are **no shelves or rows anywhere in `lbf`** — every item is placed by sampling random candidate transforms across the *entire* bin (`UniformRectSampler`), validating each against a real Collision Detection Engine (`CDEngine`) checked against the true polygon shapes of every item already placed, then refining around the best valid sample with a shrinking-stddev local search (`LSSampler`). The placement cost (`loss.rs`) is a continuous `x_max * 10 + y_max` — left-biased, then bottom-biased — not "fill this shelf, then open a new one." Items are placed largest-diameter-first (`item_placement_order`), which matches our own largest-first ordering.

**Why this matters directly to us**: this session's pre-nest-preview investigation found visible blank space to the right of individual shelf rows in our own `nestBLF` output — confirmed as a real, structural property of shelf-based packing (a shelf's leftover width can't be reclaimed by a later, differently-sized item) rather than a bug. `lbf`'s actual mechanism — collision-checked against real already-placed shapes rather than a shelf's reserved height — has no such limitation by construction: a later item can legally slot in beside or below an earlier, taller one if it fits. This is concrete, sourced confirmation that the fix for our own shelf-waste limitation isn't a shelf-algorithm tweak; it's dropping the shelf concept entirely in favor of real-shape collision checking (NFP-based or sampled-search-based, either family gets there) — exactly the direction §9.2's already-planned v1.1 upgrade points, now with a working reference implementation's actual mechanism as evidence, not just a paper citation.

### 2.3 Job-queue pattern — matches this project's own planned `RapidTool-Backend` overflow path almost exactly

`workers/nesting/main.py`: a poll loop (`find_one_and_update` claiming a `"pending"` job atomically, Mongo's equivalent of Postgres's `SELECT ... FOR UPDATE SKIP LOCKED`), a background keep-alive heartbeat thread, graceful `SIGTERM` handling that resets an in-flight job back to `"pending"` rather than losing it. This is independent validation that the job-queue architecture `docs/PRD.md` §9.1 already committed to (reusing `RapidTool-Backend`'s existing pattern) is the right shape — a second real system converged on the same design.

### 2.4 Credit economics — confirms a previously cited, now independently re-confirmed detail

Same file, on successful completion:
```python
db["users"].update_one({"id": doc["ownerId"]}, {"$inc": {"nesting_count": 1, "balance": -10}})
```
This is the exact "-10 balance per completed job" figure `docs/PRD.md` §12 cited from an earlier marketing/UI read — now confirmed from the actual charging code itself, not just observed copy.

### 2.5 Hole/part classification — a real gap in nest2d's own open-source implementation, which our just-shipped fix doesn't share

`workers/fileprocessing/core/geometry/build_geometry.py` does **not** use closed-loop/even-odd containment logic or layer names at all. Instead: every raw DXF entity is individually turned into a **convex hull**, then repeatedly **unioned with any other entity whose convex hull intersects it**, taking the convex hull of each union, until nothing more merges. A bolt hole — a circle that sits entirely inside a plate's boundary without touching or crossing it — never intersects the outer boundary's hull under this rule, so it **never merges into the plate's part** and surfaces as its own independent polygon in the output.

Grepped the entire `fileprocessing` worker for "hole," "interior," and "layer": **zero matches.** There is no separate mechanism elsewhere that compensates for this. This is, as far as this source read shows, the same class of bug this project fixed this session for its own parser — present, unaddressed, in nest2d's public reference implementation. (This describes the open-source repo as published; it says nothing about whether nest2d's own *hosted* product has since patched this in code not in this repo — treat as a property of the open-source reference, not a confirmed live-product behavior, since that wasn't independently tested.)

### 2.6 Nesting settings UI — simpler than both Nest&Cut and our own current implementation

`components/MainSettings.vue`: Width, Height, a single `Spacing` field (not split into part-gap/border-gap), Sheet Count, and an "Add out shape" checkbox (adds an outer boundary/frame shape to the output — a small feature neither we nor, as far as observed, Nest&Cut has). No border-gap concept at all. **Our recently-shipped `SheetConfig.borderGap` puts this project ahead of nest2d's own public settings richness on that one dimension**, while still behind Nest&Cut's fuller settings surface (quality slider, machine profile, rotation-mode dropdown) — none of which we've added, deliberately, per `docs/PRD.md`'s explicit non-goals.

### 2.7 Rotation model — confirms our own approach is not behind either reference

`workers/nesting/core/main.py`: a global `allowRotation` boolean defaulting to `[0, 90, 180, 270]` vs. `[0]`, with an optional **per-file** override array. Functionally identical to our own per-`Part` `rotationAllowed: number[] | 'free'` model. No arbitrary-angle "free rotation" in nest2d either — a third independent data point (after our own `nestBLF` and Nest&Cut's own UI implying the same four-angle ceiling) that a simple checkbox/per-part list, not a fake "free rotation" dial, is the honest, industry-normal choice at this algorithm tier.

---

## 3. Side-by-side summary

| Dimension | RapidTool-Nest (us) | Nest&Cut (live, commercial) | nest2d (open-source reference) |
|---|---|---|---|
| Hole vs. independent-part classification | Layer-tag primary signal (`OUTER_PROFILES`/`INTERIOR_PROFILES`), even-odd geometric fallback — **shipped this session** | Layer-tag based, **user-overridable** via Cut/Mark/Info | Convex-hull entity merging only — **no hole handling at all**, same bug class we just fixed, unaddressed in their public repo |
| Part gap vs. sheet border gap | Both, separate fields — **shipped last session** | Both, separate fields | One combined `Spacing` field only |
| Rotation model | Per-part `number[] \| 'free'`, `'free'` honestly approximated with 4 right angles | Mode dropdown + angle step + flip (UI richer; real capability ceiling unconfirmed) | Per-file `[0,90,180,270]` vs `[0]`, boolean toggle |
| Nesting algorithm | `nestBLF` — shelf-based BLF, single-shot, structurally can't reclaim a shelf's unused width | jagua-rs `lbf` (unconfirmed directly; inferred shared lineage with nest2d) | jagua-rs `lbf` — **confirmed via its own source** (`lbf_bpp.rs`/`search.rs`/`loss.rs`): shelf-free, real-shape collision detection (CDE) + uniform/local-search sampling, left-then-bottom cost — no shelf-waste limitation by construction |
| Compute location | Client-side Web Worker (default), backend overflow planned, not built | Server-side (confirmed: multi-second thumbnail render, subscription-gated compute) | Server-side Python microservices, Mongo job queue, confirmed `-10` balance per job |
| Import-step preview | Placeholder text only (post this session's Viewport2D fix) — **real gap** | Prominent per-file thumbnail card grid, immediate | Not independently observed this session |
| Time/quality budget control | None — correctly, since `nestBLF` has no iterative budget to spend | Yes, "Fast/Balanced/Quality" slider, 300s | None observed |
| Classification override UI | None — automatic only | Yes — Cut/Mark/Info per layer, global | None observed |
| Multi/named sheet types per job | No — one uniform sheet × count | Not confirmed (paywalled before reaching Nest step) | No — one bin shape × stock count (jagua-rs's own schema *does* support per-bin `cost`/`stock`, suggesting the underlying engine could; nest2d's own UI doesn't expose it) |

---

## 4. Path to the final phase — prioritized, combining this research with the standing backlog

This supersedes nothing in `docs/PRD.md`'s Phase 2/3 backlog — it adds two concretely-scoped items and gives firmer evidence for the ones already queued.

**Newly scoped, from this research:**

1. **Import-step thumbnail grid** (§1.2). Replace the current placeholder main-content area for the `import` workflow step with a prominent card grid of real per-part thumbnails (reusing the existing `PartThumbnail` component, enlarged, laid out as a responsive grid matching Nest&Cut's actual Set-step layout) — not a sheet-shaped preview, not an empty message. Small, well-scoped, already-agreed with the user.
2. **Layer-classification override UI** (§1.3). Our parser fix is automatic-only; Nest&Cut's is automatic *and* user-correctable. No pure-geometry or pure-layer heuristic will be right 100% of the time (this project has now hit that limit twice — the Bauhaus false-positive and the bolt-hole false-negative). The durable fix, already flagged as the real answer back when this was first discussed, is a manual override: a way to look at a layer or a loop and say "treat this as a hole" / "treat this as a part" when the automatic classifier guesses wrong. Not yet scoped in detail — candidate for the next dedicated design pass.

**Re-confirmed, no change to existing priority:**

- Remnant/offcut tracking, common-line cutting (docs/PRD.md Phase 3) — unaffected by this research.
- The §9.2 algorithm-family decision (BLF vs. iterative-improvement) — this research *strengthens* the case for eventually moving past BLF: both real-world reference systems (Nest&Cut, inferred; nest2d, confirmed) already run something beyond naive single-pass BLF (sampled placement + partial local search), while our own `nestBLF` is pure single-pass. Still correctly deferred to its own dedicated design pass, not bundled in here — but this is a concrete data point for when that pass happens.
- Explicit non-goals already documented (time/quality slider, machine profiles, multi-sheet types, free rotation) — this research found **zero evidence to reverse any of these calls**. If anything, nest2d's own simpler settings surface (one spacing field, no border gap, no quality slider) is further confirmation that matching Nest&Cut feature-for-feature isn't the bar — matching the *honest, load-bearing* parts of it is.
