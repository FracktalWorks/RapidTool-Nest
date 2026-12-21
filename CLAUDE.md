# RapidTool-Nest — Claude Project Brief

Browser-based sheet-nesting app: import flat DXF parts → set quantities → configure a material sheet → auto-nest → export cut-ready DXF/ZIP for laser, plasma, router, or plotter. Same problem [nest2d](https://github.com/VovaStelmashchuk/nest2d) solves, built from scratch in RapidTool's own design system.

**Status: Phase 1 complete, Phase 2 in active progress.** All six workflow steps are fully functional end-to-end (DXF import, quantities & rotation, sheet setup with presets, Web Worker BLF nesting, interactive 2D viewport with yield metrics & part inspection, cut-ready DXF & SVG export, and printable Shop Cut Tickets). See [PROGRESS.md](PROGRESS.md) for full status.

Three-layer monorepo, same shape as Fixture/SoftJaws/ShadowBox, plus one new package specific to this product:

```
src/                      ← nest domain (parts, sheet, workflow)
packages/cad-ui/          ← generic React UI (layout, primitives, branding) — copied from a sibling
packages/cad-core/        ← pure 3D/mesh algorithms — reused narrowly (file-download only)
packages/nest-core/       ← pure 2D nesting compute: DXF I/O, polygon math, BLF/NFP algorithms — NEW, this repo's own package
packages/storage/         ← project persistence (autosave, session) — copied from Fixture/ShadowBox, Phase 2
```

This file is loaded into **every** session, including subagents. Keep it lean — directory-specific rules live in the per-folder `CLAUDE.md` files below, which Claude additively loads when you work inside them.

---

## Where to find what

| File | When it loads | What it covers |
|---|---|---|
| `CLAUDE.md` (this file) | Every session | Domain conventions, the two invariants, compute-path architecture, commands, house style |
| `src/CLAUDE.md` | Working anywhere in `src/` | Layer-placement decision, dependency direction, feature shape, store rules |
| `src/features/CLAUDE.md` | Working in a workflow step | The six steps, mandatory feature shape, step-content + compute-hook patterns, registration |
| `packages/cad-ui/CLAUDE.md` | Editing the cad-ui package | What belongs / doesn't belong here, generic-stores API, forbidden imports |
| `packages/cad-core/CLAUDE.md` | Editing the cad-core package | Why this package is used narrowly here (2D, not 3D) |
| `packages/nest-core/CLAUDE.md` | Editing the nest-core package | The isomorphism rule, DXF I/O, algorithm modules, `NestResult` contract |
| `packages/storage/CLAUDE.md` | Editing the storage package | Undo/redo and save/load (`.rtnest` files) — what's real and the known gaps |
| `PROGRESS.md` | Look up before claiming anything is done | Authoritative status per workflow step and phase, current priorities, known issues — the project's memory across sessions |
| `docs/PRD.md` | Before any scoping decision | Full product requirements: personas, use cases, feature scope, phased plan, open questions |

---

## Domain conventions — get these wrong and every layout silently breaks

This is a flat, 2D-nesting app. No Z axis, no Three.js scene graph for the working geometry (a 3D preview, if ever added, is a display concern layered on top — not the source of truth).

| Concept | Convention |
|---|---|
| Units | **Millimetres**, everywhere — parts, sheet dimensions, spacing/kerf. Matches nest2d and the rest of the RapidTool suite. Never mix in inches without an explicit, labelled conversion at the UI boundary. |
| Sheet origin | `(0, 0)` at the sheet's **bottom-left** corner. `x` grows right, `y` grows up — standard right-handed 2D CAD convention, matching DXF's own coordinate space. |
| Rotation | Degrees, **counter-clockwise positive**, applied about each part's own centroid *before* translating it into place. |
| Part identity | A DXF file may contain multiple closed-loop parts. Each extracted part gets its own id; **quantity** is a separate field from part identity (one imported part, `quantity: 12`, is not twelve stored parts). |

If you ever write a placement as `{x: rotationDeg, y: x}` or apply rotation after translation, you have already shipped the bug.

---

## Two invariants — break either and the system silently corrupts output

### Invariant 1 — one result shape for every engine

Nesting has more than one engine — `nestBLF` (fast), `nestNFP` (true shape) and the `holeSubNest` post-pass — and the true-shape engine runs as several parallel seeded searches in separate Web Workers, keeping the best (see "Compute architecture" below). Every one of them **must** resolve to the exact same result shape:

```ts
interface NestResult {
  sheets: Array<{
    placements: Array<{
      partId: string;
      x: number;
      y: number;
      rotationDeg: number;
      /** Set when this instance is nested inside another placed instance's hole — see packages/nest-core/CLAUDE.md's `holeSubNest` entry. */
      nestedInHoleOfPartId?: string;
    }>;
  }>;
  requested: number;   // total part instances requested
  placed: number;      // total part instances actually placed
  failureReason?: 'plate_too_small' | 'no_solution' | null;
  squeezeAxis?: 'width' | 'height';  // the axis the layout was packed along; every engine sets it (a re-imported DXF layout has none)
}
```

The review viewport and the DXF/ZIP exporter must be able to consume a `NestResult` **without caring which engine produced it**. If an engine ever diverges on this shape (field names, rotation sign, origin convention), the viewport or export will silently misrender for whichever engine the user happened to get. The worker adapter is a thin wrapper around the pure functions in `packages/nest-core/` — see that package's `CLAUDE.md` for why they stay free of any host globals. One ordering contract every engine must preserve once hole sub-nesting is involved: a sub-nested instance's entry in `placements` must come *before* its host's — the DXF/SVG writers emit entities in array order with no other cut-sequencing concept, so a wrong order means a real job could cut the host's hole away before freeing the part nested inside it.

### Invariant 2 — geometry-cache lifecycle (adopt from day one)

Parsed part outlines (polygon vertex arrays) are non-serialisable at any real scale and don't belong in Zustand directly — this is the same lesson SoftJaws already paid for with Three.js `Float32Array`s. Adopt the same pattern from the start:

- A module-level `geometryCache: Map<partId, Polygon[]>` holds the actual outline data.
- The Zustand store holds metadata only (id, name, bbox, quantity, rotation setting).
- Every part added to the store MUST pair with a `geometryCache.set`; every part removed MUST pair with a `geometryCache.delete`.
- Full session reset clears both.

Do not defer this "until it's a problem" — retrofitting it after the store already holds raw geometry is exactly how SoftJaws shipped the bug it now documents as an invariant.

---

## Compute architecture — nesting runs only in the browser

Decided 2026-12-07: Nest has **no server compute path**. Every job, small or large, runs in the user's browser in Web Workers, using `packages/nest-core` (`nestBLF` for the fast engine, `nestNFP` for true shape; `src/utils/nestRouting.ts` picks one).

- **Why workers:** the main thread draws the page; nesting there would freeze it. A worker keeps the page responsive, streams improving layouts and makes Stop work. For true-shape jobs `runNestInWorker` (`src/features/nest/worker/`) starts several seeded searches in parallel (half the logical cores, capped) and keeps the best. DXF reading runs in a worker too (`src/features/import/worker/`), with Cancel and a time limit per file.
- **Why no backend:** client compute costs RapidTool nothing per job, and the true-shape search is time-budgeted (`defaultTimeBudgetMs`), so every job ends in bounded time on the user's machine. A `RapidTool-Backend` `JobType.NEST_LAYOUT` overflow path was planned earlier and dropped; don't reintroduce one without a new decision. Large jobs are handled by making the engine scale, not by moving them to a server.
- `RapidTool-Backend` provides Nest with auth (below) and nothing else.

History and the options considered: `docs/PRD.md` §9.1.

---

## Cross-product auth — same SSO as Fixture/ShadowBox

Nest is gated by `src/components/AuthGate.tsx`, wrapping `AppShell` in `src/App.tsx`. This is **ported near-verbatim from `RapidTool-ShadowBox`** (itself ported from `RapidTool-Fixture`), not a bespoke implementation — the whole point is that logging into any one RapidTool product logs you into all of them, via one shared `.appliedadditive.com` httpOnly session cookie set by `RapidTool-Backend`. No tokens are ever stored client-side; `src/services/api/client.ts`'s axios instance is `withCredentials: true` with a 401→refresh→retry interceptor, same as every sibling app.

- `src/stores/authStore.ts` — session state (Zustand), `fetchCurrentUser()` on mount.
- `src/services/api/{client,auth}.ts` — the HTTP layer, same `/auth/login|register|refresh|me|logout` endpoints the backend already exposes to Fixture/ShadowBox (`RapidTool-Backend/backend/src/middleware/auth.middleware.ts`).
- `AuthGate` no longer renders a local sign-in/register form. When there's no session it redirects (`window.location.replace`) to **Portal's** canonical `/auth/login?returnTo=<this app's URL>` — Portal is the suite's one place to sign in or create an account (see `RapidTool-Portal/src/pages/auth/{Login,Register}.tsx`); Nest never collects credentials or calls `/auth/register` itself. After Portal auth succeeds it sends the user back to `returnTo`. (Nest has no router, so this is a top-level redirect, not a route — same shape as Fixture's `AuthRedirect.tsx`.)
- **`VITE_DISABLE_AUTH=true`** (default in `.env.development`) is a transparent pass-through with a mock user — keeps local dev working without the backend running. Never set this in a production env file.
- Deploying Nest for real SSO to work requires it live under `*.appliedadditive.com` (e.g. `nest.appliedadditive.com`) — that shared parent domain is what makes the cookie auto-apply across products, not anything in this app's own code.
- Licensing is global-per-user in the current backend schema, not product-scoped — Nest inherits whatever tier a user already has; there's no separate "Nest license" concept to wire up for launch.

---

## Commands

```bash
npx tsc -b --noEmit       # typecheck app, packages, tests and scripts — the `-b` matters, a bare `tsc --noEmit` checks zero files (root tsconfig.json is references-only)
npm run lint              # eslint
npm run dev                # vite dev server
npm run build              # vite build
npm test                   # the real-DXF end-to-end suite (tests/real-dxf/e2e-real-dxf.test.ts) — custom script, not a test runner
npm run test:unit          # vitest — small, focused unit tests (tests/unit/*.test.ts)
npm run test:e2e           # Playwright — tests/e2e/*.spec.ts, drives the real app in a browser
npm run bench / bench:job  # engine measurement — scripts/README.md (bench:job takes a DXF folder: real jobs stay out of the repo)
npm run check:deploy       # checks the live site from outside after a release — docs/DEPLOY.md (hosting, env vars, rollback, manual sign-in check)
```

The `nest-verifier` agent (in `.claude/agents/`) runs the typecheck plus an invariant + anti-pattern grep. Invoke via `/verify` after non-trivial changes.

---

## Metorite — tie every code change to a task

Work is tracked in the Metorite project **RapidTool: Nest2D** (`b78c6577-f6b9-4a25-9f1d-0c2b6b77ede2`). The open roadmap is the epic **#1322 "Nest: remaining Phase 2 & 3 roadmap"** — `get_plan` on it gives the next ready slice. Sessions that only read or answer need no task.

1. `my_work` at session start; take the top row.
2. Work asked for in chat: `search_tasks` first, else `create_task` in the project above (under #1322 if it's roadmap work, with a **Done when:** line).
3. `claim_task` → `get_task_context` → work, posting a `post_agent_activity` thought about once a minute.
4. Branch name carries the task's `short_id`; PR description carries its `url`; `add_task_reference` for both.
5. End with exactly one disposition: `set_task_status` to Done, `ask_on_task`, or `release_task` (comment done / left / next first). Then `finish_agent_run`.

Keep `PROGRESS.md` and Metorite in step: a new Known issue or "What's next" item gets a task; a task moved to Done gets its PROGRESS.md entry.

---

## House style

- Comments only when the WHY is non-obvious. Never explain WHAT (well-named identifiers do that).
- No backwards-compat shims, no `// removed because…` comments, no half-implementations.
- Match scope to the request — a bug fix is one fix, not surrounding cleanup.
- File references in chat: markdown links `[file.tsx:42](src/file.tsx#L42)`, never bare paths or backticks.
- After meaningful changes, update `PROGRESS.md` proactively. Don't ask first. (`/progress` runs this.)
- After non-trivial changes to compute-path or invariant-touching code, run `/verify`.

When in doubt, **read `docs/PRD.md` and `PROGRESS.md`**, not your assumptions about what's already built.
