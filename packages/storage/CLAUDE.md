# `packages/storage/` — Project persistence (deferred to Phase 2)

Not wired up yet. When Phase 2 starts (`docs/PRD.md` §11), copy this package's implementation from Fixture or ShadowBox rather than reinventing it — `useFileSession`, `FileAutoSave`, `UndoRedoManager` already solve exactly the "named project, reopen later, autosave" behavior nest2d itself has (its own "Change settings or files to generate again" gate is the same idea).

## Why this isn't in the Phase 1 MVP

The Phase 1 exit criterion (`docs/PRD.md` §11) is the core loop working end-to-end for a single session — import, nest, export — without needing named/reopenable projects. Persistence is real scope, not a trivial add-on; building it now would be scope creep against the MVP goal.

## What it will hold, once adopted

- `useFileSession` — the current in-progress project's state (imported parts, sheet config, last `NestResult`) as a single reopenable unit.
- `FileAutoSave` — periodic snapshot so a browser refresh doesn't lose an in-progress nest job.
- `UndoRedoManager` — if the app ends up needing undo/redo on the sheet-setup or quantities steps; evaluate whether Nest2D's linear-workflow shape actually needs this before copying it wholesale.
