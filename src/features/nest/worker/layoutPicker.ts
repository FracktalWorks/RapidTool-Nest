import { compareNestResultCosts, type NestResult, type NestResultCost, type SqueezeAxis } from '@rapidtool/nest-core';

export interface LayoutEntry {
  result: NestResult;
  cost: NestResultCost;
  /** The worker it came from; equal costs go to the lower index. */
  index: number;
  /** A first pass's layout so far, not a result. */
  unfinished: boolean;
}

/**
 * Keeps the best layout `runNestInWorker`'s searches have reported. Finished
 * and unfinished layouts are kept apart, and any finished one is preferred:
 * an unfinished layout is shown only until a finished one exists, so a run
 * always ends on the best finished layout seen, however well a first pass's
 * partial layout ranked. Within each, layouts are kept per axis and then
 * compared across the two: one axis ranks by used length first, two axes by
 * offcut, and keeping them apart stops a layout along one axis from
 * replacing the other axis's best on a measure that axis isn't ranked by.
 */
export function createLayoutPicker() {
  const finished = new Map<SqueezeAxis, LayoutEntry>();
  const unfinished = new Map<SqueezeAxis, LayoutEntry>();
  const order = (a: LayoutEntry, b: LayoutEntry) => compareNestResultCosts(a.cost, b.cost) || a.index - b.index;
  const bestOf = (pool: Map<SqueezeAxis, LayoutEntry>): LayoutEntry | null => [...pool.values()].sort(order)[0] ?? null;
  let best: LayoutEntry | null = null;
  return {
    /** Returns whether `best` changed. */
    offer(entry: LayoutEntry): boolean {
      const pool = entry.unfinished ? unfinished : finished;
      const kept = pool.get(entry.cost.squeezeAxis);
      if (kept && order(entry, kept) >= 0) return false;
      pool.set(entry.cost.squeezeAxis, entry);
      const next = bestOf(finished) ?? bestOf(unfinished);
      if (next === best) return false;
      best = next;
      return true;
    },
    best: (): LayoutEntry | null => best,
  };
}
