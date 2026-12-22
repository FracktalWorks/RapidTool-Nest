import { describe, expect, it } from 'vitest';
import type { NestResult, NestResultCost } from '../../packages/nest-core/src';
import { mulberry32 } from '../../packages/nest-core/src/nfp/sequenceSearch';
import { nearBandCosts } from './costSamples';
import { createLayoutPicker, type LayoutEntry } from '../../src/features/nest/worker/layoutPicker';

function entry(index: number, unfinished: boolean, placed: number, usedLength: number, squeezeAxis: 'height' | 'width' = 'height'): LayoutEntry {
  const result: NestResult = { sheets: [{ placements: [] }, { placements: [] }, { placements: [] }], requested: 100, placed, failureReason: null, squeezeAxis };
  const cost: NestResultCost = { placed, sheets: 3, squeezeAxis, usedLength, offcutArea: 0, stairArea: 0, usedAcross: 0 };
  return { result, cost, index, unfinished };
}

describe('createLayoutPicker', () => {
  it('ends on the best finished layout, even when a first pass partial outranked it and that search then finished worse', () => {
    const picker = createLayoutPicker();
    const partial = entry(0, true, 60, 500);
    const otherFinal = entry(2, false, 60, 900);
    const ownFinal = entry(0, false, 60, 1200);

    expect(picker.offer(partial)).toBe(true);
    expect(picker.best()).toBe(partial);
    // A finished layout is kept, and shown, although the partial ranks above it.
    expect(picker.offer(otherFinal)).toBe(true);
    expect(picker.best()).toBe(otherFinal);
    // The partial's own search finishes below it: the better finished layout stays.
    expect(picker.offer(ownFinal)).toBe(false);
    expect(picker.best()).toBe(otherFinal);
  });

  it('shows unfinished layouts only until a finished one exists, and keeps the newest best for Stop', () => {
    const picker = createLayoutPicker();
    const early = entry(0, true, 20, 400);
    const later = entry(0, true, 40, 800);
    expect(picker.offer(early)).toBe(true);
    expect(picker.offer(later)).toBe(true);
    expect(picker.best()).toEqual(later);
    expect(picker.best()?.unfinished).toBe(true);

    const finished = entry(0, false, 40, 800);
    expect(picker.offer(finished)).toBe(true);
    expect(picker.best()?.unfinished).toBe(false);
    // A partial that ranks higher no longer replaces it.
    expect(picker.offer(entry(1, true, 90, 300, 'width'))).toBe(false);
    expect(picker.best()).toBe(finished);
  });

  it('gives equal finished layouts to the lower worker', () => {
    const picker = createLayoutPicker();
    picker.offer(entry(1, false, 100, 900, 'width'));
    const lower = entry(0, false, 100, 900, 'width');
    expect(picker.offer(lower)).toBe(true);
    expect(picker.offer(entry(2, false, 100, 900, 'width'))).toBe(false);
    expect(picker.best()).toBe(lower);
  });
});

describe('createLayoutPicker arrival order', () => {
  function finished(cost: NestResultCost, index: number): LayoutEntry {
    const result: NestResult = { sheets: [{ placements: [] }], requested: 30, placed: cost.placed, failureReason: null, squeezeAxis: cost.squeezeAxis };
    return { result, cost, index, unfinished: false };
  }

  function permutations<T>(items: T[]): T[][] {
    if (items.length <= 1) return [items];
    return items.flatMap((item, i) => permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]));
  }

  function bestInEveryOrder(entries: LayoutEntry[]): Set<LayoutEntry | null> {
    const chosen = new Set<LayoutEntry | null>();
    for (const order of permutations(entries)) {
      const picker = createLayoutPicker();
      for (const e of order) picker.offer(e);
      chosen.add(picker.best());
    }
    return chosen;
  }

  it('ends on one layout whichever order three layouts that each beat the next inside a 1 mm band arrive in', () => {
    const base: NestResultCost = { placed: 30, sheets: 1, squeezeAxis: 'height', usedLength: 600.2, offcutArea: 1_000_000, stairArea: 0, usedAcross: 900 };
    const entries = [base, { ...base, usedLength: 601.0, offcutArea: 1_002_000 }, { ...base, usedLength: 601.8, offcutArea: 1_004_000 }].map(finished);
    expect(bestInEveryOrder(entries).size).toBe(1);
  });

  it('ends on one layout in every order of searches along both axes', () => {
    const rand = mulberry32(1528);
    for (let set = 0; set < 100; set++) {
      const costs = [...nearBandCosts(rand, 4, 'height'), ...nearBandCosts(rand, 2, 'width')];
      expect(bestInEveryOrder(costs.map(finished)).size).toBe(1);
    }
  });
});
