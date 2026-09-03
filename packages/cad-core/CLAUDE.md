# `packages/cad-core/` — Pure 3D/mesh algorithms (used narrowly here)

This package's charter, inherited from the sibling products, is **3D mesh** compute: STL parsing, CSG boolean ops, mesh export, 3D coordinate helpers. Nest2D is a **2D, DXF-based** app — most of `cad-core` doesn't apply here.

## What Nest2D actually reuses from this package

- `downloadFile(data, name, mime)` — generic browser-download mechanics, used for DXF/ZIP export same as siblings use it for STL export.
- Generic AABB / bounding-box math, if it's dimension-agnostic (2D bbox is a degenerate case of 3D bbox with z=0) — check before assuming; if the existing helper is hardcoded to `THREE.Box3`, write a small 2D-native version in `nest-core` instead of forcing a 3D type through a 2D problem.

## What does NOT belong here

- DXF parsing/writing — this is Nest2D-domain I/O, not a generic mesh algorithm, and it needs to run inside `RapidTool-Backend`'s Node job runner too (see `packages/nest-core/CLAUDE.md`'s isomorphism rule). It lives in `nest-core`, never here.
- The nesting algorithm itself (bottom-left-fill, no-fit-polygon) — domain-specific 2D packing logic, not a mesh operation. Lives in `nest-core`.
- Anything that assumes a `THREE.BufferGeometry` / 3D scene graph as the working representation — Nest2D's working representation is 2D polygons, not meshes.

## Hard rules (unchanged from siblings, still apply to what little of this package Nest2D touches)

- No React, no DOM, no framework imports.
- No app imports (`@/...`, `src/...`).
- If you're extending this package for Nest2D's benefit, ask first whether the extension is genuinely 3D-generic or actually 2D/Nest2D-specific misfiled here — the latter goes in `nest-core`.
