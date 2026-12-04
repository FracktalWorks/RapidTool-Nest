# `packages/nest-core/` — Pure 2D nesting compute (this repo's own package)

This is Nest's equivalent of `cad-core`, but for the 2D nesting domain instead of 3D mesh ops. It doesn't exist in the sibling repos — it's new, and it's the one package in this monorepo where getting the charter right matters most.

## The hard rule that makes this package different from a normal "pure logic" package

**This code must run in two completely different hosts with zero changes:**

1. A browser **Web Worker** (the default client-side compute path).
2. A plain **Node.js process** inside `RapidTool-Backend`'s job runner (`JobType.NEST_LAYOUT`, the overflow path — see root `CLAUDE.md`'s "Compute architecture").

That means:

- **No `self`, `window`, `postMessage`, or any Worker/DOM global inside the algorithm itself.** Those belong only in the thin adapter files (`src/features/nest/worker/` on the client side, the job-runner handler on the backend side) that wrap these pure functions.
- **No React, no DOM, no `three`.** This package doesn't render anything.
- **No import from `cad-ui` or `cad-core` or `src/`.** It has zero dependency on the rest of this monorepo — the whole point is that `RapidTool-Backend` (a separate repo, separate runtime) can import it too.
- Standard TypeScript/JS only, plus whatever DXF/geometry libraries are chosen — vetted for **no browser-only or Node-only APIs** before adoption.

If a WASM engine is adopted later (`docs/PRD.md` §9.2 flags this as the v1.1 quality upgrade — either a hand-rolled no-fit-polygon implementation or a WASM port of a Rust NFP engine), the same rule applies: the `.wasm` binary and its JS glue must load identically from a Worker context and a Node context.

## Modules

| Module | Role |
|---|---|
| DXF parser | Reads closed polylines/entities (including arc/spline tessellation) into part outline polygons. |
| DXF writer | Writes a `NestResult`'s placements back out as per-sheet DXF. |
| `dxf/dxfCommon` | Shared DXF-writing primitives (`writeDxfHeader` — DXF R12/`AC1009`, deliberately not R2000+, see its own comment — `formatCoord`, `writePolylineR12`) used by both the DXF writer and the remnant exporter — one place for the HEADER section, coordinate precision, and polyline entity format instead of each writer keeping its own. |
| SVG export (`export/svgWriter`) | Cut-ready, multi-layer SVG export mirroring the DXF writer's layer/tab/common-cut handling. |
| Polygon utils | Area, bounding box, rotation, translation, containment/overlap checks — 2D-native, no `THREE.*` types. |
| `nestBLF` (v1) | Bottom-left-fill heuristic, axis-aligned bbox collision, 0°/90°/180°/270° rotation options, guillotine column splitting for parts whose width can never share a shelf with themselves. |
| `holeSubNest` | Post-pass `nestBLF` calls per sheet: places instances the main pass couldn't fit anywhere into the interior holes of instances it *did* place (e.g. small brackets inside a plate's big central cutout). Exact-polygon containment + clearance, not bbox-approximate. |
| `remnant/remnant` | Guillotine offcut/remnant rectangle calculation per sheet, plus a standalone remnant DXF export. |
| `common-cut/commonCut` + `common-cut/commonCutWriter` | Shared-edge (common-line-cut) detection between adjacent placements, and decomposing a part's outline into the open polylines that still need their own cut once shared seams are removed. |
| `nestNFP` (v1.1) | No-fit-polygon based placement for true irregular-shape nesting — the quality upgrade once v1 ships. |
| `nfp/overlapCompaction` | `compactStrip`: overlap-minimisation strip shrinking (Guided Local Search on NFP penetration depth) that `nestNFP` runs per sheet (`compactSheet`) after the sequence search: on the last sheet, and — when a job uses several — first on each earlier sheet, each followed by a pull-forward of later-sheet parts into the space it freed. Works on simplified outlines; the caller re-checks true outlines before accepting. |
| Complexity estimator | Given parts + quantities + sheet config, estimate whether this job should run client-side or route to the backend job queue (root `CLAUDE.md`'s compute-path threshold). |

## Result contract — the shared schema (Invariant 1, root `CLAUDE.md`)

Every nesting entry point returns exactly this shape, whether called from the client worker adapter or the backend job runner:

```ts
interface NestResult {
  sheets: Array<{
    placements: Array<{
      partId: string;
      x: number;
      y: number;
      rotationDeg: number;
      /** Set by `holeSubNest` when this instance is nested inside another placed instance's hole — see that module. */
      nestedInHoleOfPartId?: string;
    }>;
  }>;
  requested: number;
  placed: number;
  failureReason?: 'plate_too_small' | 'no_solution' | null;
}
```

No silent partial results — if the algorithm can't place a part, it's reflected in `requested` vs. `placed` and, when nothing at all could be placed, `failureReason`. Callers (the review viewport, the exporter) should never need engine-specific branching. One ordering contract both engines must preserve once hole sub-nesting is involved: a sub-nested instance's entry in `placements` must come *before* its host's — `writer.ts`/`svgWriter.ts` emit entities in array order with no other cut-sequencing concept, so a wrong order means a real job could cut the host's hole away before freeing the part nested inside it.

## Performance

- BLF (v1) is O(n²)-ish per placement attempt but simple and fast enough for typical shop jobs — ship this first.
- NFP (v1.1) is the real quality upgrade but meaningfully more expensive; this is exactly the kind of job that should trip the complexity threshold into the backend path for large part counts, rather than freezing a browser tab.
- Don't optimize prematurely — get BLF correct and shipped, benchmark real job sizes (`docs/PRD.md` §10), then decide where NFP's cost actually needs the backend escape hatch versus running fine client-side.

## Build artefacts

Consumed via workspace alias (`@rapidtool/nest-core`) inside this repo, exactly like `cad-core`. For `RapidTool-Backend` to import it, it needs either a proper npm package boundary or a git-submodule/copy strategy — not decided yet; flag this as an open question before Phase 2's backend integration work starts (`docs/PRD.md` §11, Phase 3).
