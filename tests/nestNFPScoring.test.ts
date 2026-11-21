import { describe, it, expect } from 'vitest';
import { scoreCandidate } from '../packages/nest-core/src/nfp/nestNFP';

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

  const noNeighborScore = scoreCandidate(candidateBbox, { placements: [], placed: [] }, currentUsedHeight, normalizer, spacing);

  it('a bbox graze under the 5% floor (4% here) contributes zero bonus — identical score to no intrusion at all', () => {
    // x-overlap 4mm x full 100mm y-overlap = 400mm2 = 4% of the candidate's 10000mm2 own area.
    const grazeState = stateWithNeighborBbox({ minX: 96, minY: 500, maxX: 196, maxY: 600 });
    const grazeScore = scoreCandidate(candidateBbox, grazeState, currentUsedHeight, normalizer, spacing);
    // Both configurations also register as "touching" for contactCount (same
    // flat bonus either way), so an exact match here isolates the intrusion
    // term specifically — contactCount isn't part of what changed.
    expect(grazeScore).toBeCloseTo(noNeighborScore - 5 /* SCORE_DELTA_CONTACT_COUNT, from the one touching neighbor */, 6);
  });

  it('a genuine deep intrusion at/above the 5% floor (6% here) still earns the bonus — the gate does not neuter real pocket-tucking', () => {
    // x-overlap 6mm x full 100mm y-overlap = 600mm2 = 6% of the candidate's own area.
    const deepState = stateWithNeighborBbox({ minX: 94, minY: 500, maxX: 194, maxY: 600 });
    const deepScore = scoreCandidate(candidateBbox, deepState, currentUsedHeight, normalizer, spacing);
    const grazeState = stateWithNeighborBbox({ minX: 96, minY: 500, maxX: 196, maxY: 600 });
    const grazeScore = scoreCandidate(candidateBbox, grazeState, currentUsedHeight, normalizer, spacing);
    // Lower is better — the deeper (6%) intrusion must score strictly lower
    // (more preferred) than the gated-to-zero graze (4%), proving the gate
    // only suppresses incidental grazes, not genuine intrusion depth.
    expect(deepScore).toBeLessThan(grazeScore);
  });
});
