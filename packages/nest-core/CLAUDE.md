# `packages/nest-core/` — Pure 2D nesting compute (this repo's own package)

This is Nest's equivalent of `cad-core`, but for the 2D nesting domain instead of 3D mesh ops. It doesn't exist in the sibling repos — it's new, and it's the one package in this monorepo where getting the charter right matters most.

## The hard rule that makes this package different from a normal "pure logic" package

**This code must run in two different hosts with zero changes:**

1. A browser **Web Worker** — the app's only compute path (root `CLAUDE.md`'s "Compute architecture").
2. A plain **Node.js process** — the unit tests, the real-DXF e2e suite and the benchmark harness (`scripts/nest-benchmark/`) import it directly, so what they measure is exactly what the app ships.

That means:

- **No `self`, `window`, `postMessage`, or any Worker/DOM global inside the algorithm itself.** Those belong only in the thin adapter files (`src/features/nest/worker/`, `src/features/import/worker/`) that wrap these pure functions.
- **No React, no DOM, no `three`.** This package doesn't render anything.
- **No import from `cad-ui` or `cad-core` or `src/`.** It has zero dependency on the rest of this monorepo — the whole point is that Node tests and benchmarks run it with nothing from the app attached.
- Standard TypeScript/JS only, plus whatever DXF/geometry libraries are chosen — vetted for **no browser-only or Node-only APIs** before adoption.

If a WASM engine is adopted later (`docs/PRD.md` §9.2 flags this as the v1.1 quality upgrade — either a hand-rolled no-fit-polygon implementation or a WASM port of a Rust NFP engine), the same rule applies: the `.wasm` binary and its JS glue must load identically from a Worker context and a Node context.

## Modules

| Module | Role |
|---|---|
| DXF parser | Reads closed polylines/entities (including arc/spline tessellation) into part outline polygons. `dxf/entities.ts` reads model space one entity at a time — its own INSERT expansion (AutoCAD's layer rule for block contents, nested base points, a depth limit), paper space left out — and reports entities it can't use. A HATCH's boundary paths are drawn edge by edge (clockwise arc and ellipse edges store mirrored angles), and a path whose edges don't join is refused; `dxf/parser.ts` drops a hatch loop that has a drawn outline's shape (a section fill, or a fill of an outline on a left-out layer), and reads the rest as parts, with a warning, only where they overlap and surround no drawn outline and reach into no other hatch's fill — a fill there may mark an area of a part, so it is left out with a warning rather than cut as a hole. A hatch's own islands are its holes. `dxf/parser.ts` also chains, closes gaps up to 0.1 mm, drops duplicates and groups loops into parts with holes. Nothing is skipped silently: entities, paper space, gaps and duplicates come back as warnings, and annotation layers (bend extents, tangent lines, title block, border, Defpoints) show as Ignore in the Import step's Layer Mapping. A drawing frame on any other layer reads as one part with the real parts as its cut-outs. `findDrawingFrames` only warns about one, naming its layer and size and saying how to set it to Ignore: a root axis-aligned rectangle on a layer with no cut role, with a cut-out holding a part, a title block of at least three closed cells tiling one of its corners, and not the outer edge of a border ring. It never changes geometry, because a real blank with corner reliefs or tabs and a part in a cut-out looks the same at any size. `tests/unit/publicDxfCorpus.test.ts` pins the results on public files from several CAD exporters. |
| DXF writer | Writes a `NestResult`'s placements back out as per-sheet DXF. |
| `dxf/dxfCommon` | Shared DXF-writing primitives (`writeDxfHeader` — DXF R12/`AC1009`, deliberately not R2000+, see its own comment — `formatCoord`, `writePolylineR12`) used by both the DXF writer and the remnant exporter — one place for the HEADER section, coordinate precision, and polyline entity format instead of each writer keeping its own. |
| SVG export (`export/svgWriter`) | Cut-ready, multi-layer SVG export mirroring the DXF writer's layer/tab/common-cut handling. |
| Polygon utils | Area, bounding box, rotation, translation, containment/overlap checks — 2D-native, no `THREE.*` types. |
| `nestBLF` (v1) | Bottom-left-fill heuristic, axis-aligned bbox collision, 0°/90°/180°/270° rotation options, guillotine column splitting for parts whose width can never share a shelf with themselves. |
| `algorithms/squeezeAxis` | Which axis a layout packs along (`SqueezeAxis`). `nestBLF` only packs along its sheet's height, so it packs along the width by nesting the job on the sheet turned a quarter turn (`turnedJob`) and mapping the result back (`unturnResult`); `nestNFP` packs along either axis natively (`NestNFPOptions.squeezeAxis`). `compareNestResultCosts` ranks layouts packed along different axes by the offcut they leave, the width winning a tie. |
| `algorithms/strip` | Strip (coil) stock: one sheet `length × coilWidth`, length along x, packed along the width. `stripLengthBound` sizes an open strip (every instance end to end — a cap, not a target); `stripCutLength` is where the strip is cut off after a layout. The app keeps an open strip at `width: Infinity` until the worker adapter sizes it (`src/utils/stock.ts`). |
| `holeSubNest` | Post-pass `nestBLF` calls per sheet: places instances the main pass couldn't fit anywhere into the interior holes of instances it *did* place (e.g. small brackets inside a plate's big central cutout). Exact-polygon containment + clearance, not bbox-approximate. |
| `remnant/remnant` | Guillotine offcut/remnant rectangle calculation per sheet, plus a standalone remnant DXF export. |
| `common-cut/commonCut` + `common-cut/commonCutWriter` | Shared-edge (common-line-cut) detection between adjacent placements, and decomposing a part's outline into the open polylines that still need their own cut once shared seams are removed. |
| `nestNFP` (`nfp/`) | True-shape (no-fit-polygon) engine, one module per stage. `nestNFP.ts` is the entry point (options, budget, the run from first pass to end passes); `nfpPass.ts` places one sequence sheet by sheet; `placement.ts` (`findBestFit`) picks where one part goes; `edgeAlign.ts` snaps candidates flush to neighbours; `holes.ts` handles parts in other parts' holes; `sequenceSearch.ts` costs and ranks passes and runs the LAHC search over placement orders; `compaction.ts` compacts finished sheets; `endPasses.ts` runs once on the final layout (skyline peaks, hole and pocket fill, last-sheet settling); `offcut.ts` scores the offcut a sheet leaves; `nfpCommon.ts` holds the shared types, the outline cache and the true-outline collision check. Dependencies run one way — `edgeAlign` and `offcut` at the bottom, `nfpCommon` above them, `nestNFP` at the top — keep it free of import cycles. |
| `nfp/overlapCompaction` | `compactStrip`: overlap-minimisation strip shrinking (Guided Local Search on NFP penetration depth) that `nestNFP` runs per sheet (`compactSheet`) after the sequence search: on the last sheet, and — when a job uses several — first on each earlier sheet, each followed by a pull-forward of later-sheet parts into the space it freed. Works on simplified outlines; the caller re-checks true outlines before accepting. |

## Result contract — the shared schema (Invariant 1, root `CLAUDE.md`)

Every nesting entry point returns exactly this shape, whichever engine ran:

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
  /** The axis the layout was packed along. Both engines set it. A result rebuilt from a re-imported DXF doesn't: `resultSqueezeAxis` reads it as the longer side, and the app's metrics read it from the remnant's first cut. */
  squeezeAxis?: 'width' | 'height';
}
```

No silent partial results — if the algorithm can't place a part, it's reflected in `requested` vs. `placed` and, when nothing at all could be placed, `failureReason`. One exception, and it is never returned: each engine's `onFirstPassProgress` (`NestNFPOptions`, `NestBLFOptions`) reports its first pass as it grows, in this same shape. There, `placed < requested` means the pass hasn't ended, not that the rest don't fit, so the app marks such a layout (`nestStore.resultUnfinished`) and doesn't tell the user those parts didn't fit. Callers (the review viewport, the exporter) should never need engine-specific branching. One ordering contract every engine must preserve once hole sub-nesting is involved: a sub-nested instance's entry in `placements` must come *before* its host's — `writer.ts`/`svgWriter.ts` emit entities in array order with no other cut-sequencing concept, so a wrong order means a real job could cut the host's hole away before freeing the part nested inside it.

## Performance

- BLF (v1) places each part against the parts on its own sheet, so its time grows about linearly with the job once sheets fill: a part skips every sheet where it already found no room and nothing was placed since (#1528; before that, 2,976 parts took 1,004 s).
- NFP is the quality engine and meaningfully more expensive. It runs in the browser for every job size — there is no server fallback — so its cost is bounded by its time budget (`defaultTimeBudgetMs`), and jobs above `NFP_AUTO_ROUTE_MAX_INSTANCES` (`src/utils/nestRouting.ts`) go to BLF by default. Scaling to large jobs is this package's problem to solve.
- Measure before tuning: `scripts/nest-benchmark/` runs the ESICUP instances and the repo fixtures (`docs/research/nfp-baseline.md`). Judge a change across the whole suite, never on one job.

## Build artefacts

Consumed via workspace alias (`@rapidtool/nest-core`) inside this repo, exactly like `cad-core`. Nothing outside this repo imports it.
