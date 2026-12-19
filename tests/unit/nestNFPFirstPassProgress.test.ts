import { describe, it, expect } from 'vitest';
import { nestNFP } from '../../packages/nest-core/src/nfp/nestNFP';
import type { NestResult, Polygon, SheetConfig } from '../../packages/nest-core/src/types';
import { rectOutline, testPart } from './testParts';

function rect(w: number, h: number, x = 0, y = 0): Polygon {
  return [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
}

// Plates with a hole big enough for tabs, so the first pass sub-nests some as it goes.
const parts = [
  testPart('plate', rect(400, 160), 4, undefined, [rect(300, 90, 50, 35)]),
  testPart('tab', rectOutline(90, 30), 16),
  testPart('bar', rectOutline(220, 50), 6, [0, 90]),
];
const sheet = { width: 700, height: 900, spacing: 3, borderGap: 5, sheetCount: 4, bendClearance: 0 } as SheetConfig;
const work = { seed: 1, clock: () => 0, workLimits: { layouts: 3, compactionAttempts: 20 } };

describe('nestNFP onFirstPassProgress', () => {
  it('reports the first pass as it grows: placed counts what it draws, earlier placements stay put, sub-nested parts before their host', async () => {
    const snapshots: NestResult[] = [];
    await nestNFP(parts, sheet, { ...work, onFirstPassProgress: (r) => snapshots.push(r), firstPassProgressIntervalMs: 0 });

    expect(snapshots.length).toBeGreaterThan(5);
    const requested = parts.reduce((sum, p) => sum + p.quantity, 0);
    let previous: NestResult | null = null;
    let sawNested = false;
    for (const s of snapshots) {
      expect(s.requested).toBe(requested);
      expect(s.failureReason).toBeNull();
      expect(s.squeezeAxis).toBe('height');
      expect(s.sheets.flatMap((sh) => sh.placements)).toHaveLength(s.placed);
      if (previous) {
        expect(s.placed).toBeGreaterThan(previous.placed);
        // Nothing placed earlier in the pass moves; a sub-nested part can only be added before its host.
        previous.sheets.forEach((sh, i) => {
          for (const p of sh.placements) expect(s.sheets[i].placements).toContainEqual(p);
        });
      }
      for (const sh of s.sheets) {
        sh.placements.forEach((p, i) => {
          if (!p.nestedInHoleOfPartId) return;
          sawNested = true;
          expect(sh.placements.slice(i + 1).some((q) => !q.nestedInHoleOfPartId && q.partId === p.nestedInHoleOfPartId)).toBe(true);
        });
      }
      previous = s;
    }
    expect(sawNested).toBe(true);
  }, 60000);

  it('leaves the result unchanged: the same layout with or without a listener', async () => {
    const without = await nestNFP(parts, sheet, work);
    let calls = 0;
    const withListener = await nestNFP(parts, sheet, { ...work, onFirstPassProgress: () => calls++, firstPassProgressIntervalMs: 0 });
    expect(calls).toBeGreaterThan(0);
    expect(JSON.stringify(withListener)).toBe(JSON.stringify(without));
  }, 60000);

  it('never reports a pass with every part placed: that layout reads as finished but is not the result yet', async () => {
    const snapshots: NestResult[] = [];
    const result = await nestNFP(parts, sheet, { ...work, onFirstPassProgress: (r) => snapshots.push(r), firstPassProgressIntervalMs: 0 });
    const requested = parts.reduce((sum, p) => sum + p.quantity, 0);
    expect(result.placed).toBe(requested);
    expect(snapshots.length).toBeGreaterThan(0);
    expect(snapshots.every((s) => s.placed < s.requested)).toBe(true);
  }, 60000);

  it('stays quiet when the first pass ends within the interval', async () => {
    let calls = 0;
    await nestNFP(parts, sheet, { ...work, onFirstPassProgress: () => calls++, firstPassProgressIntervalMs: 60_000 });
    expect(calls).toBe(0);
  }, 60000);
});
