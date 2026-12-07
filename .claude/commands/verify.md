---
description: Run the nest-verifier subagent on the current working tree
---

Invoke the `nest-verifier` subagent to audit the current state of the codebase.

The subagent will:
1. Run `npx tsc -b --noEmit` and report errors (if any) — once `package.json` exists. Report "not yet scaffolded" instead if it doesn't, rather than failing confusingly. (`-b` is required: the root `tsconfig.json` is references-only and a bare `tsc --noEmit` checks nothing.)
2. Grep the diff for the specific anti-patterns documented in the per-directory `CLAUDE.md` files:
   - `packages/nest-core` importing React, DOM globals, or anything from `cad-ui`/`cad-core`/`src`
   - `NestResult` shape drift between engines (`nestBLF`, `nestNFP`, `holeSubNest`) or in the worker adapter
   - `addPart` / `removePart` without paired `geometryCache.set` / `.delete`
   - Rotation applied after translation, or sign convention inconsistent with "counter-clockwise positive"
   - Whole-store subscriptions (`useNestStore()` / `useSheetStore()`) without a selector
   - Cross-layer imports (`cad-core` → `cad-ui`, `cad-ui` → `src`, `nest-core` → anything in this repo)
3. Verify the two invariants from the root `CLAUDE.md`:
   - One result shape — every engine produces an identical `NestResult` shape
   - Geometry-cache lifecycle — paired `set`/`delete`
4. Return a punch list sorted by severity (BLOCKER / CRITICAL / HIGH / NIT) with file:line refs.

Use this command after non-trivial changes — new features, refactors, anything touching the compute path or the two invariants. The subagent never modifies code; it only reports.

Brief the agent with: the commit / files changed in this session (run `git status` first if unsure), and which invariant the change is most at risk of breaking.
