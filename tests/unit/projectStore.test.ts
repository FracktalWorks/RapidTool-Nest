import { afterEach, describe, it, expect } from 'vitest';
import { useProjectStore, MAX_PROJECT_NAME_LENGTH } from '../../src/stores/projectStore';

describe('projectStore', () => {
  afterEach(() => useProjectStore.getState().setName(''));

  it('trims the name', () => {
    useProjectStore.getState().setName('  Bracket job 12  ');
    expect(useProjectStore.getState().name).toBe('Bracket job 12');
  });

  it('caps the name, by character, so a name from a project file can be any length', () => {
    useProjectStore.getState().setName('n'.repeat(10_000));
    expect(useProjectStore.getState().name).toHaveLength(MAX_PROJECT_NAME_LENGTH);
    useProjectStore.getState().setName('n'.repeat(MAX_PROJECT_NAME_LENGTH - 1) + '🔩🔩');
    expect(useProjectStore.getState().name).toBe('n'.repeat(MAX_PROJECT_NAME_LENGTH - 1) + '🔩');
    expect(Array.from(useProjectStore.getState().name)).toHaveLength(MAX_PROJECT_NAME_LENGTH);
  });
});
