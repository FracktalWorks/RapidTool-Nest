import { describe, it, expect, beforeAll } from 'vitest';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { NfpCache, type SimplifiedShape } from '../../packages/nest-core/src/nfp/nfpConstruct';
import { minkowskiSumRaw } from '../../packages/nest-core/src/nfp/clipperInterop';
import { ensureClipper2ModuleLoaded, minkowskiSumRaw2, offsetPolygonOutwardMiter2 } from '../../packages/nest-core/src/nfp/clipper2Interop';
import { simplifyOutlineSafe, nfpEpsilonForSpacing } from '../../packages/nest-core/src/nfp/safeSimplify';
import { parseDXF } from '../../packages/nest-core/src/dxf/parser';
import { area, centroid, polygonMinDistance, polygonsOverlap, pointInPolygon, rotateAbout } from '../../packages/nest-core/src/geometry/polygon';
import type { Polygon } from '../../packages/nest-core/src/types';

const FIXTURES_DIR = join(__dirname, '..', 'fixtures');

// `NfpCache.getOrCompute` now calls through to `clipper2-wasm`
// (`clipper2Interop.ts`) for its Minkowski-sum/offset steps — unlike
// `nestNFP()`, this test file calls `NfpCache` directly, so it must load the
// WASM module itself before any test in this file runs.
beforeAll(async () => {
  await ensureClipper2ModuleLoaded();
});

function extents(paths: Polygon[]): { minX: number; maxX: number; minY: number; maxY: number } {
  const all = paths.flat();
  return {
    minX: Math.min(...all.map((p) => p.x)),
    maxX: Math.max(...all.map((p) => p.x)),
    minY: Math.min(...all.map((p) => p.y)),
    maxY: Math.max(...all.map((p) => p.y)),
  };
}

function totalArea(paths: Polygon[]): number {
  return paths.reduce((sum, p) => sum + Math.abs(area(p)), 0);
}

function unitSquare(partId: string, rotationDeg = 0): SimplifiedShape {
  return { partId, rotationDeg, outline: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }] };
}

describe('NfpCache — hand-computed NFP correctness', () => {
  it('NFP of two unit squares at zero spacing is a 2x2 square centered at the origin, area 4', () => {
    const cache = new NfpCache();
    const result = cache.getOrCompute(unitSquare('A'), unitSquare('B'), 0);
    const { minX, maxX, minY, maxY } = extents(result);
    expect(minX).toBeCloseTo(-1, 6);
    expect(maxX).toBeCloseTo(1, 6);
    expect(minY).toBeCloseTo(-1, 6);
    expect(maxY).toBeCloseTo(1, 6);
    expect(totalArea(result)).toBeCloseTo(4, 2);
  });

  it('spacing grows the NFP range and area by exactly the configured clearance', () => {
    const cache = new NfpCache();
    const spacing = 3;
    const result = cache.getOrCompute(unitSquare('A'), unitSquare('B'), spacing);
    const { minX, maxX } = extents(result);
    // Each shape grows outward by spacing/2 on every side, so each becomes a
    // (1+spacing)-side square; the NFP of two such squares is a square of
    // side 2*(1+spacing) centered at the origin.
    const grownSide = 1 + spacing;
    expect(minX).toBeCloseTo(-grownSide, 1);
    expect(maxX).toBeCloseTo(grownSide, 1);
    expect(totalArea(result)).toBeCloseTo((2 * grownSide) ** 2, -1);
  });
});

describe('NfpCache — reflection identity correctness', () => {
  it('NFP(square, triangle) matches a hand-computed expectation, and NFP(triangle, square) is its point-reflection', () => {
    const square = unitSquare('square');
    const triangle: SimplifiedShape = { partId: 'triangle', rotationDeg: 0, outline: [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 1, y: 2 }] };

    const cache = new NfpCache();
    const direct = cache.getOrCompute(square, triangle, 0);
    const reversed = cache.getOrCompute(triangle, square, 0);

    // Hand-computed: NFP(square, triangle) = square (+) reflect(triangle).
    // square x-range [0,1], reflect(triangle) x-range [-3,0] -> sum [-3,1].
    // square y-range [0,1], reflect(triangle) y-range [-2,0] -> sum [-2,1].
    const directExtents = extents(direct);
    expect(directExtents.minX).toBeCloseTo(-3, 4);
    expect(directExtents.maxX).toBeCloseTo(1, 4);
    expect(directExtents.minY).toBeCloseTo(-2, 4);
    expect(directExtents.maxY).toBeCloseTo(1, 4);

    // NFP(triangle, square) must be the point-reflection of NFP(square, triangle) through the origin.
    const reversedExtents = extents(reversed);
    expect(reversedExtents.minX).toBeCloseTo(-directExtents.maxX, 4);
    expect(reversedExtents.maxX).toBeCloseTo(-directExtents.minX, 4);
    expect(reversedExtents.minY).toBeCloseTo(-directExtents.maxY, 4);
    expect(reversedExtents.maxY).toBeCloseTo(-directExtents.minY, 4);

    // Independently computed (bypassing the cache's own reflection logic entirely) as a second ground truth.
    const independentReversed = minkowskiSumRaw(triangle.outline, square.outline);
    const independentExtents = extents(independentReversed);
    expect(reversedExtents.minX).toBeCloseTo(independentExtents.minX, 4);
    expect(reversedExtents.maxX).toBeCloseTo(independentExtents.maxX, 4);
  });
});

describe('NfpCache — caching amortizes repeated-quantity instances', () => {
  it('only grows cache size for genuinely new unordered shape pairs, not repeats or swapped order', () => {
    const cache = new NfpCache();
    const a = unitSquare('A');
    const b = unitSquare('B');
    const c = unitSquare('C');

    cache.getOrCompute(a, b, 3);
    expect(cache.size).toBe(1);
    cache.getOrCompute(a, b, 3); // exact repeat
    expect(cache.size).toBe(1);
    cache.getOrCompute(b, a, 3); // swapped order, same unordered pair
    expect(cache.size).toBe(1);
    cache.getOrCompute(a, c, 3); // genuinely new pair
    expect(cache.size).toBe(2);
    cache.getOrCompute(a, b, 4); // same pair, different spacing — distinct cache entry
    expect(cache.size).toBe(3);
  });

  it('a 20-instance repeated-quantity job needs only 1 distinct NFP, built from FRESH objects sharing the same partId — not relying on object identity', () => {
    // The real defeat mode this guards against: a caller building a new
    // `SimplifiedShape` literal per placed instance (fresh object, same
    // partId/rotation/outline content) rather than reusing one shared
    // reference — caching must still collapse these to one NFP by content,
    // not silently degrade to one-per-instance because keys happen to be
    // string-equal rather than reference-equal (strings always compare by
    // content in JS, but this test exists so that guarantee is asserted,
    // not assumed).
    const makeFreshInstance = (): SimplifiedShape => unitSquare('repeated-part');
    const cache = new NfpCache();
    const instances = Array.from({ length: 20 }, makeFreshInstance);
    for (let i = 0; i < instances.length; i++) {
      for (let j = 0; j < instances.length; j++) {
        if (i === j) continue;
        cache.getOrCompute(instances[i], instances[j], 3);
      }
    }
    expect(cache.size).toBe(1);
  });

  it('throws rather than silently returning a wrong NFP if the same partId+rotation is given two different outlines', () => {
    const cache = new NfpCache();
    const other = unitSquare('other');
    cache.getOrCompute(unitSquare('same-id'), other, 3);
    const differentOutline: SimplifiedShape = { partId: 'same-id', rotationDeg: 0, outline: [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 2 }, { x: 0, y: 2 }] };
    expect(() => cache.getOrCompute(differentOutline, other, 3)).toThrow();
  });
});

describe('NfpCache — quarter-turn reuse', () => {
  // Concave and with no symmetry, so a wrong turn or shift would show.
  const ell: Polygon = [{ x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 14 }, { x: 18, y: 14 }, { x: 18, y: 40 }, { x: 0, y: 40 }];
  const notch: Polygon = [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 25 }, { x: 20, y: 25 }, { x: 20, y: 9 }, { x: 8, y: 9 }, { x: 8, y: 25 }, { x: 0, y: 25 }];
  const spacing = 3;

  /** What `getOrCompute` built before quarter-turn reuse: one Minkowski sum straight from the given outlines. */
  function direct(stationary: Polygon, moving: Polygon): Polygon[] {
    const raw = minkowskiSumRaw2(offsetPolygonOutwardMiter2(stationary, spacing / 2), offsetPolygonOutwardMiter2(moving, spacing / 2));
    return raw.map((path) => (area(path) < 0 ? [...path].reverse() : path));
  }

  function forbidden(paths: Polygon[], x: number, y: number): boolean {
    return paths.some((path) => pointInPolygon({ x, y }, path));
  }

  /** Same forbidden region, sampled on a grid: only points within a hair of the boundary may disagree (Clipper's 1 µm grid). */
  function expectSameRegion(actual: Polygon[], expected: Polygon[]): void {
    const box = extents(expected);
    expect(extents(actual).minX).toBeCloseTo(box.minX, 2);
    expect(extents(actual).maxY).toBeCloseTo(box.maxY, 2);
    let mismatches = 0;
    for (let x = box.minX - 1.13; x <= box.maxX + 1; x += 1.37) {
      for (let y = box.minY - 1.07; y <= box.maxY + 1; y += 1.29) {
        if (forbidden(actual, x, y) !== forbidden(expected, x, y)) mismatches++;
      }
    }
    expect(mismatches).toBe(0);
  }

  it('matches a direct build for every pair of quarter turns about each part’s own centroid', () => {
    const cache = new NfpCache();
    const turns = [0, 90, 180, 270];
    const shape = (partId: string, outline: Polygon, rotationDeg: number): SimplifiedShape =>
      ({ partId, rotationDeg, outline: rotateAbout(outline, rotationDeg, centroid(outline)) });
    for (const ra of turns) {
      for (const rb of turns) {
        const a = shape('ell', ell, ra);
        const b = shape('notch', notch, rb);
        expectSameRegion(cache.getOrCompute(a, b, spacing), direct(a.outline, b.outline));
        expectSameRegion(cache.getOrCompute(b, a, spacing), direct(b.outline, a.outline));
        const a2 = shape('ell', ell, rb);
        expectSameRegion(cache.getOrCompute(a, a2, spacing), direct(a.outline, a2.outline));
      }
    }
  });

  it('builds directly when a part’s turned outlines are not copies of each other', () => {
    const cache = new NfpCache();
    const other0: SimplifiedShape = { partId: 'other', rotationDeg: 0, outline: notch };
    const other90: SimplifiedShape = { partId: 'other', rotationDeg: 90, outline: rotateAbout(notch, 90, centroid(notch)) };
    const upright: SimplifiedShape = { partId: 'odd', rotationDeg: 0, outline: ell };
    // Same partId at 90°, but a different shape rather than `ell` turned — so
    // its turned-back outline must not reuse the NFP built for `upright`.
    const turned: SimplifiedShape = { partId: 'odd', rotationDeg: 90, outline: notch.map((p) => ({ x: p.x * 2, y: p.y })) };
    expectSameRegion(cache.getOrCompute(upright, other0, spacing), direct(ell, notch));
    expectSameRegion(cache.getOrCompute(turned, other90, spacing), direct(turned.outline, other90.outline));
  });
});

describe('NfpCache — clearance holds at a sharp corner', () => {
  it('every OUTER-boundary touching position keeps the real outlines at least `spacing` apart, including at a ~6deg sharp spike', () => {
    // A deliberately needle-sharp spike, well past where a truncated miter
    // join (a flat bevel instead of a full sharp extension) becomes
    // geometrically possible. `MITER_LIMIT` is a defensive choice — a large
    // miter limit can only make the grown shape MORE generous, never less,
    // so this test's job is to confirm clearance still holds correctly at
    // an extreme corner, not to prove a specific prior defect existed on
    // this exact shape (checked directly: this construction's actual
    // coverage at this geometry doesn't vary with the miter limit).
    //
    // Checked against the OUTER path only (largest |area|) — this shape's
    // long collinear base edges also trip a SEPARATE, unrelated Clipper
    // limitation (a spurious inner "hole" path, see the next `describe`
    // block below), which isn't what this specific test is checking.
    const spikeWedge: SimplifiedShape = {
      partId: 'spike',
      rotationDeg: 0,
      outline: [
        { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 },
        { x: 52, y: 100 }, { x: 50, y: 140 }, { x: 48, y: 100 },
        { x: 0, y: 100 },
      ],
    };
    const smallSquare: SimplifiedShape = {
      partId: 'small-square',
      rotationDeg: 0,
      outline: [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 5 }, { x: 0, y: 5 }],
    };
    const spacing = 3;

    const cache = new NfpCache();
    const nfp = cache.getOrCompute(spikeWedge, smallSquare, spacing);
    expect(nfp.length).toBeGreaterThan(0);
    const outerPath = nfp.reduce((a, b) => (Math.abs(area(a)) >= Math.abs(area(b)) ? a : b));

    for (const t of outerPath) {
      const translatedSquare = smallSquare.outline.map((p) => ({ x: p.x + t.x, y: p.y + t.y }));
      const realDistance = polygonMinDistance(spikeWedge.outline, translatedSquare);
      // Small float/integer-scale tolerance only.
      expect(realDistance).toBeGreaterThanOrEqual(spacing - 0.05);
    }
  });
});

describe('NfpCache — Clipper MinkowskiSum can produce a spurious hole for collinear-edge-heavy concave shapes, and NfpCache forces it closed', () => {
  it('every returned path has non-negative area, and a translation deep inside solid overlapping material is still correctly forbidden', () => {
    // This spike shape's long flat base (many collinear points along y=0
    // and y=100) is exactly the kind of input that trips a real limitation
    // in Clipper's quad-per-edge-pair Minkowski construction: confirmed
    // directly, the RAW (pre-fix) output for this exact case was 2 paths,
    // the second a 4-vertex rectangle wound OPPOSITE to the first —
    // Clipper's own "this is a hole, subtract it" signal — even though a
    // translation deep inside that "hole" places the moving square
    // entirely within the spike's own solid rectangular base, unambiguous
    // real overlap. `NfpCache` now re-winds every path to positive before
    // caching (see its module header), so this is no longer observable as
    // a negative-area path at all — this test locks that fix in.
    const spikeWedge: SimplifiedShape = {
      partId: 'spike-hole-case',
      rotationDeg: 0,
      outline: [
        { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 },
        { x: 52, y: 100 }, { x: 50, y: 140 }, { x: 48, y: 100 },
        { x: 0, y: 100 },
      ],
    };
    const smallSquare: SimplifiedShape = {
      partId: 'small-square-2',
      rotationDeg: 0,
      outline: [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 5 }, { x: 0, y: 5 }],
    };
    const cache = new NfpCache();
    const nfp = cache.getOrCompute(spikeWedge, smallSquare, 3);
    expect(nfp.length).toBeGreaterThan(1); // confirms this case still produces the multi-path output being tested
    for (const path of nfp) {
      expect(area(path)).toBeGreaterThanOrEqual(0); // no negative-wound (hole-signalling) path survives the cache
    }

    const deepOverlapTranslation = { x: 50, y: 50 }; // square ends up at [50,55]x[50,55] — entirely inside the spike's solid base
    const translatedSquare = smallSquare.outline.map((p) => ({ x: p.x + deepOverlapTranslation.x, y: p.y + deepOverlapTranslation.y }));
    // `polygonMinDistance` alone measures edge-to-edge distance only — a
    // shape fully CONTAINED inside another (no edges crossing) can still
    // read as a large edge-to-edge distance, so overlap must be checked via
    // `polygonsOverlap` (crossing OR containment), same as `polygonsCollide` does.
    expect(polygonsOverlap(spikeWedge.outline, translatedSquare)).toBe(true); // genuinely overlapping, fully contained in solid material

    // "Forbidden if inside ANY returned path" — automatically correct for
    // every caller now, not a convention a caller has to remember.
    const correctlyForbidden = nfp.some((path) => pointInPolygon(deepOverlapTranslation, path));
    expect(correctlyForbidden).toBe(true);
  });
});

describe('NfpCache — the "forbidden if inside any returned path" rule never misses a real violation, on real DXF fixture pairs', () => {
  it('grid-samples translations across two real fixture shapes and confirms zero missed violations (over-conservative false positives are fine, false negatives are not)', { timeout: 30000 }, () => {
    const spacing = 3;
    const eps = nfpEpsilonForSpacing(spacing);
    const loadShape = (fileName: string): SimplifiedShape => {
      const content = readFileSync(join(FIXTURES_DIR, fileName), 'utf-8');
      const { parts } = parseDXF(content, fileName);
      return { partId: fileName, rotationDeg: 0, outline: simplifyOutlineSafe(parts[0].outline, eps) };
    };
    const stationary = loadShape('Top_Plate_Sheet_Metal_Section_T_1.2mm.dxf');
    const moving = loadShape('Z_Frame 1_T_1.2mm.dxf');

    const cache = new NfpCache();
    const nfp = cache.getOrCompute(stationary, moving, spacing);
    const { minX, maxX, minY, maxY } = extents(nfp);
    const step = 5; // mm — coarse enough to keep this test fast, fine enough to sample both paths' interiors and boundaries

    let missedViolations = 0;
    for (let x = minX; x <= maxX; x += step) {
      for (let y = minY; y <= maxY; y += step) {
        const t = { x, y };
        const translatedMoving = moving.outline.map((p) => ({ x: p.x + t.x, y: p.y + t.y }));
        const tooClose = polygonsOverlap(stationary.outline, translatedMoving) || polygonMinDistance(stationary.outline, translatedMoving) < spacing;
        if (!tooClose) continue;
        const flaggedForbidden = nfp.some((path) => pointInPolygon(t, path));
        if (!flaggedForbidden) missedViolations++;
      }
    }
    expect(missedViolations).toBe(0);
  });
});

describe('NfpCache — performance regression gate on real DXF fixtures', () => {
  it('constructs a non-empty, correct NFP for every pair of real fixture parts, well within a generous budget', () => {
    const files = readdirSync(FIXTURES_DIR).filter((f) => f.toLowerCase().endsWith('.dxf'));
    const spacing = 3;
    const eps = nfpEpsilonForSpacing(spacing);
    const shapes: SimplifiedShape[] = files.map((f) => {
      const content = readFileSync(join(FIXTURES_DIR, f), 'utf-8');
      const { parts } = parseDXF(content, f);
      return { partId: f, rotationDeg: 0, outline: simplifyOutlineSafe(parts[0].outline, eps) };
    });

    const cache = new NfpCache();
    const t0 = performance.now();
    for (let i = 0; i < shapes.length; i++) {
      for (let j = 0; j < shapes.length; j++) {
        if (i === j) continue;
        const nfp = cache.getOrCompute(shapes[i], shapes[j], spacing);
        expect(nfp.length).toBeGreaterThan(0);
        // A Minkowski sum always contains a translate of each input, so its
        // area can never be smaller than either input's own simplified area.
        expect(totalArea(nfp)).toBeGreaterThanOrEqual(Math.abs(area(shapes[i].outline)));
      }
    }
    const elapsedMs = performance.now() - t0;
    const pairCount = shapes.length * (shapes.length - 1);

    // A ~10x margin over measured real-job pairwise cost (not a tight
    // budget, to stay robust against this machine's own measured timing
    // variance under load — see PROGRESS.md's Known Issues) still catches
    // a real order-of-magnitude
    // regression without false-failing on noise.
    expect(elapsedMs).toBeLessThan(pairCount * 500);
  });
});
