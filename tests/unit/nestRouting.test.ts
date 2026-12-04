import { describe, it, expect } from 'vitest';
import { NFP_AUTO_ROUTE_MAX_INSTANCES, resolveNestAlgorithm } from '../../src/utils/nestRouting';
import type { PartMeta } from '../../src/stores/nestStore';

function part(id: string, quantity: number, groupId?: string): PartMeta {
  return { id, name: id, quantity, rotationAllowed: [0, 90], bbox: { width: 10, height: 10 }, groupId } as PartMeta;
}

// Every full run — Step 4's Nest / Re-Nest, and Viewport2D's or Review's
// Run Nest, Auto-Add Sheets and +1 Sheet — goes through `useNest.generate`,
// which resolves the engine with this one function, whatever the sheet count.
describe('resolveNestAlgorithm', () => {
  it('uses the precise engine up to the limit when Fast Nest is off', () => {
    expect(resolveNestAlgorithm([part('a', 47)], false)).toBe('nfp');
    expect(resolveNestAlgorithm([part('a', NFP_AUTO_ROUTE_MAX_INSTANCES - 1), part('b', 1)], false)).toBe('nfp');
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
