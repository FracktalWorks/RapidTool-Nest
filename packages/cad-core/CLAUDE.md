# `packages/cad-core/` — deliberately minimal, NOT copied from a sibling

**Resolved in Phase 0:** checked all three siblings (Fixture, SoftJaws, ShadowBox) — their `cad-core` packages are all the same shape, all carrying identical heavy peer deps (`three`, `three-bvh-csg`, `three-stdlib`, `manifold-3d`) for STL parsing, CSG, mesh export, 3D coordinate helpers. There's no lighter variant anywhere in the family to borrow. Copying any of them wholesale would drag full 3D-mesh tooling into a flat 2D DXF app for a single function's worth of benefit — so this package was built from scratch, minimal, instead of copied-and-pruned like `cad-ui` was.

## What's actually here

- `downloadFile(data, name, mime)` (`src/download.ts`) — the one piece worth pulling out of the siblings' `exportSTL.ts`, standalone, with its STL-specific neighbors left behind. Zero Three.js dependency in its own body — verified before extracting it.

That's it for now. 2D bbox math lives in `packages/nest-core/src/geometry/polygon.ts` instead (see below) — it never needed a 3D-generic home at all.

## What does NOT belong here

- DXF parsing/writing — this is Nest-domain I/O, not a generic mesh algorithm, and it needs to run inside `RapidTool-Backend`'s Node job runner too (see `packages/nest-core/CLAUDE.md`'s isomorphism rule). It lives in `nest-core`, never here.
- The nesting algorithm itself (bottom-left-fill, no-fit-polygon) — domain-specific 2D packing logic, not a mesh operation. Lives in `nest-core`.
- Anything that assumes a `THREE.BufferGeometry` / 3D scene graph as the working representation — Nest's working representation is 2D polygons, not meshes.

## Hard rules (unchanged from siblings, still apply to what little of this package Nest touches)

- No React, no DOM, no framework imports.
- No app imports (`@/...`, `src/...`).
- If you're extending this package for Nest's benefit, ask first whether the extension is genuinely 3D-generic or actually 2D/Nest-specific misfiled here — the latter goes in `nest-core`.
