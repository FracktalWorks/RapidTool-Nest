/**
 * Assembles a synthetic nesting job — a `Part[]` mixing every shape family
 * in shapeCatalog.ts at varied sizes/quantities/mirror-pairs — for the
 * nest-simulation tool. Deterministic (seeded PRNG) so a given seed always
 * reproduces the exact same job, same reasoning as the engine's own
 * `mulberry32(42)` (`nfp/sequenceSearch.ts`) use for repeatable benchmarks.
 */
import type { Part, Polygon } from '../../packages/nest-core/src/types';
import { boundingBox } from '../../packages/nest-core/src/geometry/polygon';
import {
  ALL_FAMILIES,
  MIRRORABLE_FAMILIES,
  type ShapeFamily,
  rectangle,
  lBracket,
  tBracket,
  uChannel,
  disc,
  mountingPlate,
  trapezoid,
  star,
  truss,
  mirrorHorizontal,
} from './shapeCatalog';

// mulberry32 — not exported from nest-core (`nfp/sequenceSearch.ts`'s copy is module-local),
// so duplicated here rather than reaching into that package's internals for
// a one-function PRNG. Same algorithm, same determinism guarantee.
function mulberry32(seed: number): () => number {
  let a = seed;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randRange(rand: () => number, min: number, max: number): number {
  return min + rand() * (max - min);
}

export interface SyntheticPartMeta {
  family: ShapeFamily;
  isMirror: boolean;
}

export interface SyntheticJob {
  parts: Part[];
  /** partId -> family/mirror tag, for the report's shape-family breakdown. */
  meta: Map<string, SyntheticPartMeta>;
  totalInstances: number;
}

/** Builds a synthetic job totaling at least `targetInstances` part instances across every shape family. */
export function buildSyntheticJob(targetInstances = 250, seed = 42): SyntheticJob {
  const rand = mulberry32(seed);
  const parts: Part[] = [];
  const meta = new Map<string, SyntheticPartMeta>();
  let totalInstances = 0;
  let partIndex = 0;

  function addPart(family: ShapeFamily, outline: Polygon, holes: Polygon[], isMirror: boolean): void {
    partIndex += 1;
    const id = `synthetic-${partIndex}-${family}${isMirror ? '-mirror' : ''}`;
    const quantity = 1 + Math.floor(rand() * 6); // 1-6, varied like a real mixed job
    parts.push({
      id,
      sourceFileName: `synthetic/${family}${isMirror ? '-mirror' : ''}-${partIndex}.dxf`,
      outline,
      holes: holes.length > 0 ? holes : undefined,
      bbox: boundingBox(outline),
      quantity,
      rotationAllowed: [0, 90, 180, 270],
    });
    meta.set(id, { family, isMirror });
    totalInstances += quantity;
  }

  while (totalInstances < targetInstances) {
    const family = ALL_FAMILIES[Math.floor(rand() * ALL_FAMILIES.length)];
    let shape: { outline: Polygon; holes: Polygon[] };

    switch (family) {
      case 'rectangle': {
        const w = randRange(rand, 40, 500);
        const h = randRange(rand, 40, 500);
        shape = { outline: rectangle(w, h), holes: [] };
        break;
      }
      case 'l-bracket': {
        const w = randRange(rand, 80, 400);
        const h = randRange(rand, 80, 400);
        shape = { outline: lBracket(w, h, w * randRange(rand, 0.3, 0.6), h * randRange(rand, 0.3, 0.6)), holes: [] };
        break;
      }
      case 't-bracket': {
        const w = randRange(rand, 80, 350);
        const h = randRange(rand, 80, 350);
        shape = { outline: tBracket(w, h, w * randRange(rand, 0.25, 0.45), h * randRange(rand, 0.25, 0.45)), holes: [] };
        break;
      }
      case 'u-channel': {
        const w = randRange(rand, 80, 350);
        const h = randRange(rand, 80, 350);
        shape = { outline: uChannel(w, h, w * randRange(rand, 0.3, 0.55), h * randRange(rand, 0.3, 0.55)), holes: [] };
        break;
      }
      case 'disc': {
        const r = randRange(rand, 30, 200);
        shape = disc(r, 1 + Math.floor(rand() * 4), r * 0.08, rand);
        break;
      }
      case 'mounting-plate': {
        const w = randRange(rand, 100, 450);
        const h = randRange(rand, 100, 450);
        shape = mountingPlate(
          w,
          h,
          2 + Math.floor(rand() * 3),
          2 + Math.floor(rand() * 3),
          Math.min(w, h) * 0.04,
          Math.min(w, h) * 0.12,
        );
        break;
      }
      case 'trapezoid': {
        const wBottom = randRange(rand, 100, 450);
        const wTop = wBottom * randRange(rand, 0.3, 0.8);
        const h = randRange(rand, 60, 300);
        shape = { outline: trapezoid(wBottom, wTop, h), holes: [] };
        break;
      }
      case 'star': {
        const outerR = randRange(rand, 50, 220);
        shape = { outline: star(outerR, outerR * randRange(rand, 0.35, 0.6), 5 + Math.floor(rand() * 4)), holes: [] };
        break;
      }
      case 'truss': {
        const length = randRange(rand, 250, 900);
        const width = randRange(rand, 60, 180);
        shape = truss(
          length,
          width,
          4 + Math.floor(rand() * 5),
          width * randRange(rand, 0.3, 0.55),
          2 + Math.floor(rand() * 4),
          width * 0.06,
          rand,
        );
        break;
      }
    }

    addPart(family, shape.outline, shape.holes, false);

    // Asymmetric families also get their mirrored twin most of the time —
    // a real job mixing e.g. left/right brackets, not just one-handed parts.
    if (MIRRORABLE_FAMILIES.includes(family) && rand() < 0.7) {
      const mirrored = mirrorHorizontal(shape);
      addPart(family, mirrored.outline, mirrored.holes, true);
    }
  }

  return { parts, meta, totalInstances };
}
