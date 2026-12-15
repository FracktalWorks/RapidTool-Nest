import { describe, it, expect } from 'vitest';
import { NFP_AUTO_ROUTE_MAX_INSTANCES, NFP_PARALLEL_SEARCH_MAX_INSTANCES, nfpSearchCount, resolveNestAlgorithm } from '../../src/utils/nestRouting';
import type { PartMeta } from '../../src/stores/nestStore';

function part(id: string, quantity: number, groupId?: string): PartMeta {
  return { id, sourceFileName: `${id}.dxf`, quantity, rotationAllowed: [0, 90], bbox: { width: 10, height: 10 }, groupId };
}

// Every full run — Step 4's Nest / Re-Nest, and Viewport2D's or Review's
// Run Nest, Auto-Add Sheets and +1 Sheet — goes through `useNest.generate`,
// which resolves the engine with this one function, whatever the sheet count.
describe('resolveNestAlgorithm', () => {
  it('uses the precise engine up to the limit when Fast Nest is off', () => {
    expect(resolveNestAlgorithm([part('a', 47)], false)).toBe('nfp');
    expect(resolveNestAlgorithm([part('a', NFP_AUTO_ROUTE_MAX_INSTANCES - 1), part('b', 1)], false)).toBe('nfp');
    // The 1,224- and 1,280-instance jobs #1485 measured the precise engine on.
    expect(resolveNestAlgorithm([part('a', 1224)], false)).toBe('nfp');
    expect(resolveNestAlgorithm([part('a', 1280)], false)).toBe('nfp');
  });

  it('uses the fast engine above the limit, with Fast Nest on, or with nothing to nest', () => {
    expect(resolveNestAlgorithm([part('a', NFP_AUTO_ROUTE_MAX_INSTANCES + 1)], false)).toBe('blf');
    expect(resolveNestAlgorithm([part('a', 5)], true)).toBe('blf');
    expect(resolveNestAlgorithm([part('a', 0)], false)).toBe('blf');
  });

  it('counts a nest-sheet block as one unit, not its member parts', () => {
    const members = Array.from({ length: NFP_AUTO_ROUTE_MAX_INSTANCES + 10 }, (_, i) => part(`m${i}`, 1, 'block'));
    expect(resolveNestAlgorithm(members, false)).toBe('nfp');
  });
});

describe('nfpSearchCount', () => {
  it('runs one search per physical core, at most four', () => {
    expect(nfpSearchCount(50, 8)).toBe(4);
    expect(nfpSearchCount(50, 4)).toBe(2);
    expect(nfpSearchCount(50, 32)).toBe(4);
    expect(nfpSearchCount(50, 1)).toBe(1);
  });

  it('runs a single search for a large job, which does not vary by seed', () => {
    expect(nfpSearchCount(NFP_PARALLEL_SEARCH_MAX_INSTANCES, 8)).toBe(4);
    expect(nfpSearchCount(NFP_PARALLEL_SEARCH_MAX_INSTANCES + 1, 8)).toBe(1);
    expect(nfpSearchCount(NFP_AUTO_ROUTE_MAX_INSTANCES, 8)).toBe(1);
  });
});
