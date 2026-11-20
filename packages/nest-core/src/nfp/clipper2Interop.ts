/**
 * `clipper2-wasm`-backed replacements for `clipperInterop.ts`'s
 * `minkowskiSumRaw`/`offsetPolygonOutwardMiter` — the two calls
 * `nfpConstruct.ts`'s `NfpCache.getOrCompute` makes 1,152 times on a real
 * 31-part job, measured directly as ~92% of `nestNFP`'s own runtime
 * (`clipper-lib`'s pure-JS Minkowski-sum/offset implementation). Benchmarked
 * on the exact same real pairs: ~3.5-3.8x faster on the raw Minkowski-sum
 * call alone. Deliberately scoped to ONLY these two call sites —
 * `safeSimplify.ts`'s own `offsetPolygonOutwardMiter` call (the DP-regrowth
 * safety step, ~31 calls per job, not measured as a bottleneck) and
 * `clipperInterop.ts`'s `unionPolygons`/`differencePolygons` (combined
 * ~0.5s, not the dominant cost either) stay on `clipper-lib`, unchanged —
 * migrating them would add integration risk for no measured benefit.
 *
 * Every `clipper2-wasm` object (`Path64`, `Paths64`, etc.) is an Emscripten
 * embind handle, NOT garbage-collected — it must be `.delete()`d explicitly
 * or it leaks in the WASM heap. `Clipper2Scope` (below) tracks every handle
 * created inside one `withScope()` call and disposes all of them in a
 * `finally` block, so an early return or a thrown error can't skip cleanup.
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
