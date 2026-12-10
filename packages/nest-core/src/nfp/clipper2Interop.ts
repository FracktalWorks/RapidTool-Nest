/**
 * `clipper2-wasm`-backed replacements for `clipperInterop.ts`'s
 * `minkowskiSumRaw`/`offsetPolygonOutwardMiter` — the two calls
 * `nfpConstruct.ts`'s `NfpCache.getOrCompute` makes 1,152 times on a real
 * 31-part job, measured directly as ~92% of `nestNFP`'s own runtime
 * (`clipper-lib`'s pure-JS Minkowski-sum/offset implementation). Benchmarked
 * on the exact same real pairs: ~3.5-3.8x faster on the raw Minkowski-sum
 * call alone. `safeSimplify.ts`'s own `offsetPolygonOutwardMiter` call (the
 * DP-regrowth safety step, ~31 calls per job) stays on `clipper-lib`,
 * unchanged — not measured as a bottleneck, so migrating it would add
 * integration risk for no measured benefit.
 *
 * Every `clipper2-wasm` object (`Path64`, `Paths64`, etc.) is an Emscripten
 * embind handle, NOT garbage-collected — it must be `.delete()`d explicitly
 * or it leaks in the WASM heap. `Clipper2Scope` (below) tracks every handle
 * created inside one `withScope()` call and disposes all of them in a
 * `finally` block, so an early return or a thrown error can't skip cleanup.
 *
 * `unionPolygons2`/`differencePolygons2` (below) are a later addition,
 * migrating `findBestFit`'s (`placement.ts`) hot-path call (previously
 * `clipperInterop.ts`'s `unionPolygons`/`differencePolygons`) once profiling
 * on a real 33-instance job showed it costing ~5000ms of a 15s budget — this
 * file's original "~0.5s, not the dominant cost" assumption about that call
 * no longer held once the hole-pack gate and unplaced-plateau fixes (see
 * `nestNFP.ts`) freed enough budget for far more LAHC iterations to reach it.
 *
 * `findBestFit` only calls `differencePolygons2`, never `unionPolygons2`
 * composed in front of it — see `differencePolygons2`'s own comment below
 * for why the two must never be chained. `unionPolygons2` remains exported
 * as a standalone primitive (`tests/unit/clipper2Interop.test.ts`) for a caller
 * that needs a real union and doesn't feed the result back through
 * `differencePolygons2`.
 */
import Clipper2ZFactory from 'clipper2-wasm/dist/es/clipper2z.js';
import type { MainModule, Path64, Paths64 } from 'clipper2-wasm/dist/es/clipper2z.js';
import type { Point, Polygon } from '../types';
import { area } from '../geometry/polygon';

/** 1 unit = 1 micron — matches `clipperInterop.ts`'s `CLIPPER_SCALE` so results from the two engines stay on the same real-mm footing. */
const CLIPPER2_SCALE = 1000;

/** Same rationale as `clipperInterop.ts`'s own `MITER_LIMIT` — a much larger-than-default miter limit keeps corner coverage generous (over-coverage only costs a little conservatism, never a correctness violation) rather than truncating into a flat bevel that could under-cover a sharp corner. */
const MITER_LIMIT = 20;

let modulePromise: Promise<MainModule> | null = null;
let loadedModule: MainModule | null = null;

/**
 * Loads the WASM module exactly once, cached across every call for the
 * lifetime of this worker/process — `nestNFP()` awaits this at its own
 * entry point, before any of its internal (synchronous) placement logic
 * runs, so every function below can assume the module is already resolved
 * and call into it synchronously, the same way the rest of this package's
 * geometry code already works.
 */
export async function ensureClipper2ModuleLoaded(): Promise<void> {
  if (loadedModule) return;
  if (!modulePromise) {
    modulePromise = Clipper2ZFactory().then((m) => {
      loadedModule = m;
      return m;
    });
  }
  await modulePromise;
}

function getModule(): MainModule {
  if (!loadedModule) {
    throw new Error('clipper2-wasm module not loaded — call ensureClipper2ModuleLoaded() before any clipper2Interop function.');
  }
  return loadedModule;
}

/**
 * Tracks every embind handle created during one `withScope()` call and
 * deletes all of them in a `finally` block — including handles whose
 * geometry was already read out and converted to a plain `Polygon`, since
 * the WASM-side object still exists until explicitly deleted regardless of
 * whether JS still holds a reference to it.
 */
class Clipper2Scope {
  private handles: Array<{ delete(): void }> = [];

  track<T extends { delete(): void }>(handle: T): T {
    this.handles.push(handle);
    return handle;
  }

  disposeAll(): void {
    for (const handle of this.handles) {
      handle.delete();
    }
    this.handles.length = 0;
  }
}

function withScope<T>(fn: (Module: MainModule, scope: Clipper2Scope) => T): T {
  const Module = getModule();
  const scope = new Clipper2Scope();
  try {
    return fn(Module, scope);
  } finally {
    scope.disposeAll();
  }
}

/**
 * `clipper2-wasm`'s Minkowski-sum/inflate operations are documented against
 * positively-wound (CCW, positive shoelace area) input — normalizing here,
 * once, before every call rather than trusting each caller's own outline to
 * already be CCW (true today, since this package's DXF parser and
 * simplification pipeline are internally consistent, but this makes that an
 * enforced invariant of this module's own API rather than an assumption a
 * future caller could silently violate). Idempotent and geometry-preserving
 * — reversing vertex order changes winding direction only, never the shape.
 */
function ensurePositiveWinding(polygon: Polygon): Polygon {
  return area(polygon) < 0 ? [...polygon].reverse() : polygon;
}

function toPath64(Module: MainModule, polygon: Polygon, scale: number): Path64 {
  const flat: bigint[] = new Array(polygon.length * 2);
  for (let i = 0; i < polygon.length; i++) {
    flat[i * 2] = BigInt(Math.round(polygon[i].x * scale));
    flat[i * 2 + 1] = BigInt(Math.round(polygon[i].y * scale));
  }
  return Module.MakePath64(flat);
}

/**
 * `.view()` is a bulk typed-array read (`BigInt64Array`) — far cheaper than
 * calling `.get(i)` once per point, which is what makes marshaling the
 * result back out cheap enough for this to be worth it on a hot path.
 *
 * Stride is 3 (x, y, z), not 2 — this package's `Path64` always stores a z
 * component internally (confirmed directly: `MakePath64` with a 2-per-point
 * input array still reads back as 3-per-point via `.view()`, z defaulted to
 * 0), even though `MakePath64`'s own INPUT convention is 2-per-point. Only
 * the read side needs the z slot skipped — z is never written or used by
 * this module's 2D geometry.
 */
function fromPath64(path: Path64, scale: number): Polygon {
  const view = path.view();
  const poly: Point[] = new Array(view.length / 3);
  for (let i = 0; i < view.length; i += 3) {
    poly[i / 3] = { x: Number(view[i]) / scale, y: Number(view[i + 1]) / scale };
  }
  return poly;
}

/** Every retrieved `Path64` is tracked for disposal, not just the ones a caller ends up using — `Paths64.get()` hands back an owned handle regardless of whether the caller keeps or discards its geometry. */
function readAllPaths64(paths: Paths64, scope: Clipper2Scope, scale: number): Polygon[] {
  const n = paths.size();
  const out: Polygon[] = new Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = fromPath64(scope.track(paths.get(i)), scale);
  }
  return out;
}

function onePath64ToPaths64(Module: MainModule, scope: Clipper2Scope, path: Path64): Paths64 {
  const paths = scope.track(new Module.Paths64());
  paths.push_back(path);
  return paths;
}

/**
 * Raw Minkowski sum of `stationary` and the reflection of `moving` through
 * the origin — the exact same NFP identity `clipperInterop.ts`'s
 * `minkowskiSumRaw` computes, kept as a drop-in replacement for
 * `nfpConstruct.ts`'s own call site (same 2-argument signature, no caller
 * changes needed beyond the import). Reflecting through the origin (negate
 * both x and y) is a 180° rotation, not a mirror — an orientation-preserving
 * transform (determinant +1), so it never flips the reflected shape's
 * winding; no extra re-winding is needed after the negation itself.
 */
export function minkowskiSumRaw2(stationary: Polygon, moving: Polygon): Polygon[] {
  return withScope((Module, scope) => {
    const stationaryWound = ensurePositiveWinding(stationary);
    const movingWound = ensurePositiveWinding(moving);
    const reflectedMoving: Polygon = movingWound.map((p): Point => ({ x: -p.x, y: -p.y }));

    const stationaryPath = scope.track(toPath64(Module, stationaryWound, CLIPPER2_SCALE));
    const reflectedMovingPath = scope.track(toPath64(Module, reflectedMoving, CLIPPER2_SCALE));
    const solution = scope.track(Module.MinkowskiSum64(reflectedMovingPath, stationaryPath, true));
    return readAllPaths64(solution, scope, CLIPPER2_SCALE);
  });
}

function largestByArea(paths: Polygon[]): Polygon {
  if (paths.length === 0) return [];
  let best = paths[0];
  let bestArea = Math.abs(area(best));
  for (const path of paths) {
    const a = Math.abs(area(path));
    if (a > bestArea) {
      best = path;
      bestArea = a;
    }
  }
  return best;
}

/**
 * Outward offset by `deltaMm`, always a **miter** join (never round — see
 * `clipperInterop.ts`'s own comment on why: round re-tessellates corners
 * into several small arc segments, cancelling the vertex-count win this is
 * meant to buy). Drop-in replacement for `nfpConstruct.ts`'s call site.
 */
export function offsetPolygonOutwardMiter2(polygon: Polygon, deltaMm: number): Polygon {
  if (polygon.length === 0 || deltaMm <= 0) return polygon;
  return withScope((Module, scope) => {
    const wound = ensurePositiveWinding(polygon);
    const path = scope.track(toPath64(Module, wound, CLIPPER2_SCALE));
    const paths = onePath64ToPaths64(Module, scope, path);
    const solution = scope.track(
      Module.InflatePaths64(paths, deltaMm * CLIPPER2_SCALE, Module.JoinType.Miter, Module.EndType.Polygon, MITER_LIMIT, 0),
    );
    return largestByArea(readAllPaths64(solution, scope, CLIPPER2_SCALE));
  });
}

/**
 * Every path re-wound positive before being added — NOT parity with
 * `clipperInterop.ts`'s `unionPolygons`/`differencePolygons`, which trust
 * the caller's winding as-is (that module's own `unionPolygons` comment
 * documents this as the caller's responsibility, specifically so a
 * negative-wound path can never reach its plain-nonzero union and cancel
 * part of the result). This module normalizes instead, matching every
 * other function here (`ensurePositiveWinding` is already applied by
 * `minkowskiSumRaw2`/`offsetPolygonOutwardMiter2`) — an intentional,
 * stricter behavior, not an accidental difference: a genuinely mixed-
 * winding multi-path input (e.g. a negative-wound inner ring meant to
 * represent a hole) will fill under `unionPolygons2`/`differencePolygons2`
 * rather than cancel out the way it would under `clipperInterop.ts`'s
 * trust-the-caller versions. Harmless at the current call site —
 * `findBestFit`'s NFP paths already arrive positively wound — but a future
 * caller passing real hole geometry through these two functions needs to
 * know winding is normalized away, not preserved.
 */
function toPaths64(Module: MainModule, scope: Clipper2Scope, polygons: Polygon[]): Paths64 {
  const paths = scope.track(new Module.Paths64());
  for (const polygon of polygons) {
    paths.push_back(scope.track(toPath64(Module, ensurePositiveWinding(polygon), CLIPPER2_SCALE)));
  }
  return paths;
}

/**
 * Union of every input path under `NonZero` fill — drop-in replacement for
 * `clipperInterop.ts`'s `unionPolygons` at `placement.ts`'s `findBestFit` hot
 * path. `UnionSelf64` (not `Union64`) matches that function's own shape: one
 * subject set, no separate clip set, exactly like `clipper-lib`'s single
 * `AddPaths(..., ptSubject)` + `ctUnion` call it replaces.
 */
export function unionPolygons2(paths: Polygon[]): Polygon[] {
  if (paths.length === 0) return [];
  return withScope((Module, scope) => {
    const subjects = toPaths64(Module, scope, paths);
    const solution = scope.track(Module.UnionSelf64(subjects, Module.FillRule.NonZero));
    return readAllPaths64(solution, scope, CLIPPER2_SCALE);
  });
}

/**
 * `subject` minus `clip` under `NonZero` fill on both sides — drop-in
 * replacement for `clipperInterop.ts`'s `differencePolygons` at `placement.ts`'s
 * `findBestFit` hot path (carves the forbidden NFP region out of the
 * sheet-boundary rectangle, leaving the feasible region).
 *
 * `clip` must be the RAW, never-unioned list of individual NFP paths, not
 * a pre-unioned `unionPolygons2(...)` result. `Difference64`'s own `NonZero`
 * fill already computes the union-with-holes of multiple clip paths from
 * winding numbers in one pass — an enclosed pocket fully surrounded by
 * several forbidden paths (winding 0 — inside none of them) comes out
 * correctly preserved as feasible. Pre-unioning first and passing THAT
 * result as `clip` is wrong whenever the union legitimately produces a hole
 * (a negative-wound path): `toPaths64` above re-winds every input path
 * positive, silently turning that hole into a second solid forbidden shape
 * and sealing the enclosed pocket shut. Each individual raw NFP path is
 * itself a genuine simple positively-wound polygon with no holes of its
 * own, so `toPaths64`'s re-winding is always safe on THIS input — the
 * danger is only in chaining this function's own output (or
 * `unionPolygons2`'s) back through `toPaths64` a second time.
 */
export function differencePolygons2(subject: Polygon[], clip: Polygon[]): Polygon[] {
  if (subject.length === 0) return [];
  return withScope((Module, scope) => {
    const subjects = toPaths64(Module, scope, subject);
    const clips = clip.length > 0 ? toPaths64(Module, scope, clip) : scope.track(new Module.Paths64());
    const solution = scope.track(Module.Difference64(subjects, clips, Module.FillRule.NonZero));
    return readAllPaths64(solution, scope, CLIPPER2_SCALE);
  });
}

/** 1 unit = 10 nm, for `overlapWiderThan2` only — still far inside 64-bit range for sheet-sized coordinates. */
const OVERLAP_SCALE = 100000;

/**
 * True when `a` and `b` overlap by more than `widthMm` anywhere: their
 * intersection, shrunk inward by half of `widthMm`, still has area. That is
 * the width of the widest disc that fits inside the overlap, so a corner or
 * needle-shaped overlap is measured by how deep it reaches, not averaged
 * over its outline. Outlines that only touch have no intersection at all.
 */
export function overlapWiderThan2(a: Polygon, b: Polygon, widthMm: number): boolean {
  if (a.length < 3 || b.length < 3) return false;
  return withScope((Module, scope) => {
    // A finer grid than CLIPPER2_SCALE: the overlaps judged here are a few µm
    // across, and shrinking by 1 µm on a 1 µm grid rounds them away.
    const one = (polygon: Polygon) => onePath64ToPaths64(Module, scope, scope.track(toPath64(Module, ensurePositiveWinding(polygon), OVERLAP_SCALE)));
    const overlap = scope.track(Module.Intersect64(one(a), one(b), Module.FillRule.NonZero));
    if (overlap.size() === 0) return false;
    const core = scope.track(Module.InflatePaths64(overlap, -(widthMm / 2) * OVERLAP_SCALE, Module.JoinType.Miter, Module.EndType.Polygon, MITER_LIMIT, 0));
    return core.size() > 0 && readAllPaths64(core, scope, OVERLAP_SCALE).some((piece) => Math.abs(area(piece)) > 0);
  });
}
