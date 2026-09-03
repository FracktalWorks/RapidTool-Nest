# RapidTool Nest

Browser-based sheet-nesting app. Import flat DXF parts → set quantities → configure a material sheet → auto-nest → export cut-ready files for laser, plasma, router, or plotter cutting.

> Part of the **RapidTool** product family (alongside [Fixture](https://github.com/FracktalWorks/RapidTool-Fixture), [SoftJaws](https://github.com/FracktalWorks/RapidTool-SoftJaws), and [ShadowBox](https://github.com/FracktalWorks/RapidTool-ShadowBox)) — same design system, same workflow-step UX, shared component packages.
>
> Solves the same problem as [nest2d](https://github.com/VovaStelmashchuk/nest2d) — used throughout as a reference for scope, feature parity, and lessons already paid for — but is not a fork of it: different stack (React/TypeScript vs. Nuxt/Vue), different architecture, built to fit inside the RapidTool suite rather than as a standalone SaaS.

---

## Status

**Phase 0 (scaffold) done. Phase 1 (real features) not started.** The app builds, typechecks, lints clean, and runs — all 6 workflow steps are wired end-to-end — but DXF parsing, the nesting algorithm, and DXF export are all documented stubs. See [`PROGRESS.md`](PROGRESS.md) for the live, authoritative status of every workflow step and project phase before assuming anything described below actually works.

---

## What it does (once built)

```
📐 Import DXF  →  🔢 Quantities & Rotation  →  🗂️ Sheet Setup  →  ⚙️ Nest  →  🔍 Review  →  💾 Export
```

1. **Import** — upload one or more DXF files; each closed-loop part inside is extracted individually.
2. **Quantities & Rotation** — set how many of each part you need, and whether it's allowed to rotate.
3. **Sheet Setup** — material sheet width/height, spacing (kerf), sheet count.
4. **Nest** — the parts are automatically arranged to minimize waste, computed either in your browser or, for large jobs, on RapidTool's shared backend.
5. **Review** — see the nested layout per sheet, with a placed/unplaced part count and a clear error if the sheet is too small.
6. **Export** — download cut-ready DXF (single sheet) or a ZIP of DXFs (multi-sheet).

Full spec: [`docs/PRD.md`](docs/PRD.md).

---

## Architecture

Three-layer monorepo, same shape as the rest of the RapidTool suite, plus one new package specific to this product:

```
src/                      ← nest domain: parts, sheet config, workflow steps, stores
packages/cad-ui/          ← generic React UI (layout, primitives, branding) — shared across the suite
packages/cad-core/        ← pure 3D/mesh algorithms — reused narrowly here (file-download, bbox math)
packages/nest-core/       ← pure 2D nesting compute: DXF I/O, polygon math, BLF/NFP algorithms — new
packages/storage/         ← project persistence (autosave, session) — shared pattern, wired up in Phase 2
```

**The one architecture decision worth knowing up front:** nesting computation defaults to running client-side in a Web Worker (matching the rest of the suite — no server compute cost, works the same way SoftJaws' CSG and ShadowBox's OpenCV.js already do). For jobs past a complexity threshold, it overflows to [RapidTool-Backend](https://github.com/FracktalWorks/RapidTool-Backend)'s existing durable job queue rather than standing up new infrastructure. `packages/nest-core` is written to be **isomorphic** — the same pure functions run in a browser Worker and in that backend's Node job runner — specifically so this works without a second implementation of the algorithm. Full rationale: [`docs/PRD.md` §9.1](docs/PRD.md#91-where-does-the-nesting-computation-run--resolved).

For the Claude Code project brief (conventions, invariants, dependency rules), start at [`CLAUDE.md`](CLAUDE.md) — it links to every per-package brief from there.

---

## Tech stack

| Layer | Technology | Status |
|---|---|---|
| Framework | React 18 / TypeScript / Vite 7 | In place |
| State | Zustand | In place |
| Styling | Tailwind CSS v4 (`@tailwindcss/vite`) — no shadcn/ui yet, see `PROGRESS.md`'s Phase 0 notes on the `cad-ui` gap | In place, minimal |
| 2D rendering | SVG/Canvas viewport for sheet layouts (new — the suite's other products are 3D-first) | Placeholder only (`Viewport2D`) |
| Nesting engine | Hand-rolled bottom-left-fill (v1), no-fit-polygon (v1.1), possibly WASM-accelerated | Not implemented — Phase 1 |
| Overflow compute | [RapidTool-Backend](https://github.com/FracktalWorks/RapidTool-Backend) job queue (Postgres + SSE + S3) | Not wired up — Phase 3 |

---

## Documentation map

| File | What it covers |
|---|---|
| [`docs/PRD.md`](docs/PRD.md) | Full product requirements: problem, personas, feature scope, UX flow, architecture, phased plan, open questions |
| [`CLAUDE.md`](CLAUDE.md) | Project brief for AI-assisted development: domain conventions, invariants, compute architecture, house style |
| [`src/CLAUDE.md`](src/CLAUDE.md) | Application-layer rules: layer placement, dependency direction, store rules |
| [`src/features/CLAUDE.md`](src/features/CLAUDE.md) | The six workflow steps, feature module shape, registration |
| [`packages/cad-ui/CLAUDE.md`](packages/cad-ui/CLAUDE.md) | What belongs in the shared UI package |
| [`packages/cad-core/CLAUDE.md`](packages/cad-core/CLAUDE.md) | Why it's used narrowly here (2D product, 3D-mesh package) |
| [`packages/nest-core/CLAUDE.md`](packages/nest-core/CLAUDE.md) | The isomorphism rule, DXF I/O, algorithm modules, result contract |
| [`packages/storage/CLAUDE.md`](packages/storage/CLAUDE.md) | Deferred persistence plan |
| [`PROGRESS.md`](PROGRESS.md) | Live status per workflow step and phase — the project's memory across sessions |

---

## Getting started

```bash
npm install
npm run dev       # http://localhost:5173
```

The app runs — 6-step shell, real Sheet Setup controls, everything else a labeled stub. Check [`PROGRESS.md`](PROGRESS.md) for exactly what's real vs. stubbed and current priorities before picking up work.
