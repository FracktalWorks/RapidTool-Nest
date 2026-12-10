# RapidTool Nest

Browser-based sheet-nesting app. Import flat DXF parts → set quantities → configure a material sheet → auto-nest → export cut-ready files for laser, plasma, router, or plotter cutting.

> Part of the **RapidTool** product family (alongside [Fixture](https://github.com/FracktalWorks/RapidTool-Fixture), [SoftJaws](https://github.com/FracktalWorks/RapidTool-SoftJaws), and [ShadowBox](https://github.com/FracktalWorks/RapidTool-ShadowBox)) — same design system, same workflow-step UX, shared component packages.
>
> Solves the same problem as [nest2d](https://github.com/VovaStelmashchuk/nest2d) — used throughout as a reference for scope, feature parity, and lessons already paid for — but is not a fork of it: different stack (React/TypeScript vs. Nuxt/Vue), different architecture, built to fit inside the RapidTool suite rather than as a standalone SaaS.

---

## Status

**Phase 1 is complete and Phase 2 is in progress.** All six workflow steps work end-to-end on real shop DXFs: import (holes and cutouts recognised), quantities and rotation, sheet setup with presets, nesting with two engines — a fast bottom-left fill and a true-shape no-fit-polygon engine running several seeded searches in parallel Web Workers — a pan/zoom review viewport with yield and a stepped (L-shaped) reusable remnant, and cut-ready DXF/SVG/ZIP export with printable cut tickets. Projects save and load, with undo/redo. [`PROGRESS.md`](PROGRESS.md) is the authoritative status of every step, known issues and what is next.

---

## What it does

```
📐 Import DXF  →  🔢 Quantities & Rotation  →  🗂️ Sheet Setup  →  ⚙️ Nest  →  🔍 Review  →  💾 Export
```

1. **Import** — upload one or more DXF files; each closed-loop part inside is extracted individually, with internal holes/cutouts correctly recognized as part of their parent shape, not separate parts.
2. **Quantities & Rotation** — set how many of each part you need, and whether it's allowed to rotate.
3. **Sheet Setup** — material sheet width/height, spacing (kerf), sheet count.
4. **Nest** — the parts are arranged to minimise waste, computed in Web Workers in your browser, so the page stays responsive, the layout improves as you watch, and Stop keeps the best layout so far.
5. **Review** — see the nested layout per sheet in a real pan/zoom viewport, with a placed/unplaced part count and a clear error if the sheet is too small.
6. **Export** — download cut-ready DXF (single sheet) or a ZIP of DXFs (multi-sheet).

Full spec: [`docs/PRD.md`](docs/PRD.md).

---

## Architecture

Three-layer monorepo, same shape as the rest of the RapidTool suite, plus one new package specific to this product:

```
src/                      ← nest domain: parts, sheet config, workflow steps, stores
packages/cad-ui/          ← generic React UI (layout, primitives, branding) — shared across the suite
packages/cad-core/        ← pure 3D/mesh algorithms — reused narrowly here (file-download, bbox math)
packages/nest-core/       ← pure 2D nesting compute: DXF I/O, polygon math, BLF/NFP engines, remnant — new
packages/storage/         ← project persistence (undo/redo, save/load)
```

**The one architecture decision worth knowing up front:** nesting runs only in the browser, in Web Workers — there is no server compute path (decided 2026-12-07; [`docs/PRD.md` §9.1](docs/PRD.md#91-where-does-the-nesting-computation-run--resolved)). Client compute costs nothing per job, and the true-shape search is time-budgeted, so every job ends in bounded time on the user's machine; large jobs are handled by making the engine scale. `packages/nest-core` stays free of browser and Node globals, so the same functions run in a Worker, a test or a benchmark script.

For the Claude Code project brief (conventions, invariants, dependency rules), start at [`CLAUDE.md`](CLAUDE.md) — it links to every per-package brief from there.

---

## Tech stack

| Layer | Technology | Status |
|---|---|---|
| Framework | React 18 / TypeScript / Vite 7 | In place |
| State | Zustand | In place |
| Styling | Tailwind CSS v4 (`@tailwindcss/vite`), shadcn-style primitives ported from SoftJaws' `cad-ui` | In place |
| 2D rendering | SVG viewport for sheet layouts (`Viewport2D`) — pan/zoom, per-sheet pagination, live preview before nesting | Real |
| Nesting engines | `nestBLF` (fast bottom-left fill) and `nestNFP` (true-shape no-fit-polygon search, parallel seeded Web Workers) | Real |
| Geometry | Clipper2 (WASM) Minkowski sums and offsets, Clipper for simplification | Real |
| Auth | Shared RapidTool SSO via [RapidTool-Backend](https://github.com/FracktalWorks/RapidTool-Backend) (sign-in on Portal) | Real |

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
| [`packages/storage/CLAUDE.md`](packages/storage/CLAUDE.md) | Undo/redo, save/load — what's real and what's still a known gap |
| [`docs/research/`](docs/research/) | Engine measurements and design decisions (`nfp-baseline.md`), nesting-algorithm landscape |
| [`scripts/README.md`](scripts/README.md) | Benchmark, job-measurement and simulation tools |
| [`PROGRESS.md`](PROGRESS.md) | Live status per workflow step and phase — the project's memory across sessions |

---

## Repository layout

```
src/                 app: workflow steps (features/), stores, viewport, layout, API client
packages/            cad-ui, cad-core, nest-core, storage — see Architecture above
tests/unit/          vitest unit tests (npm run test:unit)
tests/real-dxf/      end-to-end engine suite on real DXF files (npm test)
tests/e2e/           Playwright browser tests (npm run test:e2e)
tests/fixtures/      the sheet-metal and artwork DXFs the suites use
scripts/             benchmark, job measurement and simulation tools (scripts/README.md)
docs/                PRD, competitive research, engine research log
```

## Getting started

```bash
npm install
npm run dev          # http://localhost:5173 (auth is off by default in .env.development)
```

| Command | What it does |
|---|---|
| `npm run typecheck` | `tsc -b`: app, packages, tests and scripts |
| `npm run lint` | ESLint |
| `npm run test:unit` | Unit tests |
| `npm test` | Real-DXF end-to-end engine suite |
| `npm run test:e2e` | Browser tests |
| `npm run build` | Production build |
| `npm run bench`, `bench:job`, `simulate` | Engine measurement tools — see [`scripts/README.md`](scripts/README.md) |

CI runs typecheck, lint, unit tests and the real-DXF suite on every pull request. Check [`PROGRESS.md`](PROGRESS.md) for current status and priorities before picking up work.
