# `packages/storage/` — Client-side persistence

**Wired up as of Phase 1 (pulled forward from Phase 2, user-approved acceleration — see `PROGRESS.md`'s "Undo/Redo + Save/Load" session notes).** Ported from RapidTool-Fixture's own `packages/storage` — `UndoRedoManager`, `FileAutoSave`, `useFileSession` — but properly generalized with type parameters instead of Fixture's hard-coded snapshot/file types, since this package needs to stay as generic as `cad-ui`/`cad-core` per this monorepo's own layering rule.

## What actually lives here

- **`UndoRedoManager<T>`** — generic in-memory undo/redo stack (past/future arrays, capped at `maxStates`, default 50). No IndexedDB, no persistence across reload — that's intentional, matching Fixture's own design (a saved project file, if any, is the durable layer; history is a session-only convenience).
- **`FileAutoSave<TFile>`** — File System Access API wrapper (`showSaveFilePicker`/`showOpenFilePicker`, IndexedDB-persisted file *handle* only — never the project data itself — for silent session restore across reloads, 30s auto-save interval).
- **`useFileSession<TFile>`** — the React hook wrapping `FileAutoSave` for UI consumption (`newFile`/`openFile`/`resumeSession`/`save`/`markDirty`/`download`/`loadFromFile`/`detach`, plus `status`/`fileName`/`needsPermission` for the UI to render against).
- **`types.ts`** — Nest's own concrete file format, `RapidToolNestFile` (extension `.rtnest`, deliberately distinct from Fixture's `.rapidtool` so a Nest project file can't be confused with a Fixture one). Unlike Fixture's format (which stores only S3 references — a 3D mesh is too large to inline, and is re-fetched from S3 on open), a DXF part's outline is a small array of 2D points, so it's embedded directly. No S3, no backend model store, no re-fetch step, no expiry handling.
- **`parseProjectFile`** — like `types.ts`, Nest's own file format, the one Nest-specific part of this package (the mechanism above stays generic: `FileAutoSave` and `useFileSession` take any `parse`). Reads a `.rtnest` file's text and checks every field, copying only known ones; throws an `Error` saying what's wrong. A project file can come from anyone (`docs/SECURITY.md`). `useProjectSession` passes it as `useFileSession`'s `parse`, and `FileAutoSave.read` runs it (with a 100 MB size limit) on every load path **before** a file is attached for auto-save — a file refused after attaching would be overwritten by the next edit.
- **`file-system-access.d.ts`** — minimal ambient declarations for the File System Access API surface used (`showSaveFilePicker`, `showOpenFilePicker`, `queryPermission`/`requestPermission`/`createWritable`); TypeScript's DOM lib doesn't ship these yet. Same pattern as `nest-core`'s ambient declaration for the untyped `dxf` package.

## What does NOT live here

The actual Nest-specific wiring — what a "snapshot" contains (`{ parts, outlines, sheet }`), how to build/apply a `RapidToolNestFile`, the debounced Zustand subscription that drives history recording — lives in `src/hooks/useProjectSession.ts`, per this monorepo's layer-placement rule (generic mechanism in `packages/*`, product-domain glue in `src/`). This package has zero imports from `src/` and zero knowledge of `nestStore`/`sheetStore`/`geometryCache`.

## Known gaps

- No project-name/rename UI yet (`useProjectSession.ts`'s `buildFile()` hard-codes a project name).
- The native-OS file-picker round-trip (`New` → pick a location → close → reopen → resume-session prompt) could not be automated by headless-browser testing (no DOM to script for a real OS dialog) — verified via code review only as of the session that built this. A manual pass is recommended before relying on it in a real workflow.
