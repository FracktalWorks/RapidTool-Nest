import { describe, it, expect } from 'vitest';
import { scoreCandidate, buildConcaveHostSeeds } from '../packages/nest-core/src/nfp/nestNFP';
import type { Instance } from '../packages/nest-core/src/algorithms/placementUtils';

/**
 * Isolated unit test of `scoreCandidate`'s `INTRUSION_MIN_AREA_FRACTION`
 * gate — found via a real multi-instance job (5x `Top_Plate`, 25 total
 * instances) where a part landed with a large, genuinely wasted Y-gap
 * beneath it ("floating"): its winning candidate position had only a tiny
 * (well under 5% of its own area) incidental bbox graze against a neighbor,
 * yet `SCORE_GAMMA_AABB_INTRUSION` rewarded that graze as if it were a
 * genuine pocket intrusion, letting it outscore a position that would have
 * sat lower (smaller `usedHeightAfter`). The fix zeroes out the intrusion
 * bonus below that 5% floor; this test checks the gate's arithmetic
 * directly, since forcing the exact Y-band/candidate-pool interaction that
 * triggers it through the full `nestNFP()` entry point isn't practical to
 * do deterministically.
 */
describe('scoreCandidate — INTRUSION_MIN_AREA_FRACTION gate', () => {
  const spacing = 3;
  // 100x100 candidate (area 10000mm2) — 5% threshold is 500mm2.
  const candidateBbox = { minX: 0, minY: 500, maxX: 100, maxY: 600 };
  const normalizer = 100; // sqrt(10000)
  const currentUsedHeight = 0;

  function stateWithNeighborBbox(neighborBbox: { minX: number; minY: number; maxX: number; maxY: number }) {
    return {
      placements: [],
      placed: [
        {
          partId: 'neighbor',
          rotationDeg: 0,
          localSimplifiedOutline: [],
          dx: 0,
          dy: 0,
          trueOutline: [],
          trueHull: [],
          collisionIsConcave: false,
          bbox: neighborBbox,
          hasBendLines: false,
        },
      ],
    };
  }

  const noNeighborScore = scoreCandidate(candidateBbox, { placements: [], placed: [] }, currentUsedHeight, normalizer, spacing, false);

  it('a bbox graze under the 5% floor (4% here) contributes zero bonus — identical score to no intrusion at all', () => {
    // x-overlap 4mm x full 100mm y-overlap = 400mm2 = 4% of the candidate's 10000mm2 own area.
    const grazeState = stateWithNeighborBbox({ minX: 96, minY: 500, maxX: 196, maxY: 600 });
    const grazeScore = scoreCandidate(candidateBbox, grazeState, currentUsedHeight, normalizer, spacing, false);
    // Both configurations also register as "touching" for contactCount (same
    // flat bonus either way), so an exact match here isolates the intrusion
    // term specifically — contactCount isn't part of what changed.
    expect(grazeScore).toBeCloseTo(noNeighborScore - 5 /* SCORE_DELTA_CONTACT_COUNT, from the one touching neighbor */, 6);
  });

  it('a genuine deep intrusion at/above the 5% floor (6% here) still earns the bonus — the gate does not neuter real pocket-tucking', () => {
    // x-overlap 6mm x full 100mm y-overlap = 600mm2 = 6% of the candidate's own area.
    const deepState = stateWithNeighborBbox({ minX: 94, minY: 500, maxX: 194, maxY: 600 });
    const deepScore = scoreCandidate(candidateBbox, deepState, currentUsedHeight, normalizer, spacing, false);
    const grazeState = stateWithNeighborBbox({ minX: 96, minY: 500, maxX: 196, maxY: 600 });
    const grazeScore = scoreCandidate(candidateBbox, grazeState, currentUsedHeight, normalizer, spacing, false);
    // Lower is better — the deeper (6%) intrusion must score strictly lower
    // (more preferred) than the gated-to-zero graze (4%), proving the gate
    // only suppresses incidental grazes, not genuine intrusion depth.
    expect(deepScore).toBeLessThan(grazeScore);
  });
});

/**
 * Isolated unit test of `buildConcaveHostSeeds`'s gating and seed
 * construction — found via a real competitor gap: area-descending ordering
 * alone can place a genuinely concave host late in the sequence relative to
 * other large parts, missing a chance to nest one of them in its cavity.
 * Tests the SEED-BUILDING logic directly, since proving seeding specifically
 * (as opposed to LAHC's own random mutation) caused a given end-to-end
 * result isn't practical to isolate through the full `nestNFP()` entry
 * point — see `tests/e2e-real-dxf.test.ts`'s own concave-host-seeding suite
 * for the end-to-end demonstration.
 */
describe('buildConcaveHostSeeds', () => {
  function rectInstance(partId: string, w: number, h: number, collisionIsConcave: boolean): Instance {
    return {
      partId,
      outline: [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }],
      areaValue: w * h,
      rotations: [0],
      hasBendLines: false,
      collisionIsConcave,
    };
  }

  it('returns no seeds when nothing in the job is genuinely concave', () => {
    const ordering = [rectInstance('a', 100, 100, false), rectInstance('b', 50, 50, false)];
    expect(buildConcaveHostSeeds(ordering)).toEqual([]);
  });

  it('moves the single concave host toward the front in every seed, when exactly one instance is concave', () => {
    // "host" is last in the base ordering (as if area-descending placed two
    // bigger convex parts ahead of it) — every seed must still promote it.
    const host = rectInstance('host', 50, 50, true);
    const ordering = [rectInstance('big-convex', 200, 200, false), rectInstance('medium-convex', 100, 100, false), host];
    const seeds = buildConcaveHostSeeds(ordering);
    expect(seeds.length).toBeGreaterThanOrEqual(2);
    for (const seed of seeds) {
      expect(seed).toHaveLength(ordering.length); // no instance lost or duplicated
      const hostIndex = seed.findIndex((inst) => inst.partId === 'host');
      expect(hostIndex).toBeLessThanOrEqual(1); // at index 0, or right after whatever's first
    }
  });

  it('produces a 3rd seed promoting BOTH concave hosts together, when the job has two distinct concave parts', () => {
    const hostA = rectInstance('host-a', 60, 60, true);
    const hostB = rectInstance('host-b', 50, 50, true);
    const ordering = [rectInstance('big-convex', 200, 200, false), hostA, hostB];
    const seeds = buildConcaveHostSeeds(ordering);
    expect(seeds.length).toBe(3);
    const bothFirst = seeds[2].slice(0, 2).map((inst) => inst.partId).sort();
    expect(bothFirst).toEqual(['host-a', 'host-b']);
  });
});
