import { beforeEach, describe, expect, it } from 'vitest';
import { MAX_PROJECT_INSTANCES } from '../../packages/storage/src/parseProjectFile';
import { useNestStore } from '../../src/stores/nestStore';

// A saved project over the cap can't be opened again (parseProjectFile), so the quantity controls must never reach it.
describe('quantities stay within what a project file can hold', () => {
  beforeEach(() => {
    useNestStore.getState().restoreParts(['a', 'b', 'c'].map((id) => ({ id, sourceFileName: `${id}.dxf`, bbox: { width: 10, height: 10 }, quantity: 1, rotationAllowed: [0] })));
  });

  const total = () => useNestStore.getState().parts.reduce((sum, p) => sum + p.quantity, 0);

  it('caps one part at what the others leave', () => {
    useNestStore.getState().setQuantity('a', 1e12);
    expect(total()).toBe(MAX_PROJECT_INSTANCES);
    expect(useNestStore.getState().parts.find((p) => p.id === 'a')!.quantity).toBe(MAX_PROJECT_INSTANCES - 2);
  });

  it('caps setting every part at once', () => {
    useNestStore.getState().setAllQuantities(1e9);
    expect(total()).toBeLessThanOrEqual(MAX_PROJECT_INSTANCES);
  });

  it('keeps ordinary quantities as typed', () => {
    useNestStore.getState().setQuantity('b', 250);
    useNestStore.getState().setAllQuantities(12);
    useNestStore.getState().setQuantity('c', 7);
    expect(useNestStore.getState().parts.map((p) => p.quantity)).toEqual([12, 12, 7]);
  });

  const entry = (id: string, quantity: number) => ({
    meta: { id, sourceFileName: `${id}.dxf`, bbox: { width: 10, height: 10 }, quantity, rotationAllowed: [0] },
    outline: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }],
  });

  it('trims parts added past the cap and says how many copies were left off', () => {
    useNestStore.getState().setQuantity('a', 60_000);
    const trimmed = useNestStore.getState().addParts([entry('d', 30_000), entry('e', 30_000)]);
    expect(total()).toBe(MAX_PROJECT_INSTANCES);
    expect(trimmed).toBe(60_002 + 60_000 - MAX_PROJECT_INSTANCES);
    expect(useNestStore.getState().parts.find((p) => p.id === 'd')!.quantity).toBe(30_000);
    expect(useNestStore.getState().parts.find((p) => p.id === 'e')!.quantity).toBe(MAX_PROJECT_INSTANCES - 90_002);
  });

  it('adds ordinary imports untouched', () => {
    expect(useNestStore.getState().addParts([entry('d', 4), entry('e', 1)])).toBe(0);
    expect(useNestStore.getState().parts.map((p) => p.quantity)).toEqual([1, 1, 1, 4, 1]);
  });
});
