import { afterEach, describe, expect, it, vi } from 'vitest';
import { nestBLF, nestBLFAlong } from '../../packages/nest-core/src/algorithms/nestBLF';
import type { NestResult, Part, Polygon, SheetConfig } from '../../packages/nest-core/src/types';
import { rectOutline, testPart } from './testParts';

const lShape: Polygon = [{ x: 0, y: 0 }, { x: 120, y: 0 }, { x: 120, y: 40 }, { x: 40, y: 40 }, { x: 40, y: 110 }, { x: 0, y: 110 }];
const parts: Part[] = [
  testPart('plate', rectOutline(260, 140), 6),
  testPart('ell', lShape, 10),
  testPart('bar', rectOutline(300, 35), 8, [0, 90]),
  testPart('tab', rectOutline(45, 30), 30),
];
const requested = parts.reduce((sum, p) => sum + p.quantity, 0);
const sheet: SheetConfig = { width: 600, height: 800, spacing: 3, borderGap: 5, sheetCount: 50, bendClearance: 0 };

describe('nestBLF onFirstPassProgress', () => {
  it('reports the first pass as it grows: placed counts what it draws, earlier placements stay put, nothing in a hole', () => {
    const snapshots: NestResult[] = [];
    const result = nestBLF(parts, sheet, { onFirstPassProgress: (r) => snapshots.push(r), firstPassProgressIntervalMs: 0 });

    expect(result.sheets.length).toBeGreaterThan(1);
    // Every placement but the first (the interval starts with the pass) and the last (that one isn't the result) is reported.
    expect(snapshots.length).toBeGreaterThanOrEqual(requested - 2);
    expect(snapshots[snapshots.length - 1].placed).toBe(requested - 1);
    let previous: NestResult | null = null;
    for (const s of snapshots) {
      expect(s.requested).toBe(requested);
      expect(s.failureReason).toBeNull();
      expect(s.squeezeAxis).toBe('height');
      const placements = s.sheets.flatMap((sh) => sh.placements);
      expect(placements).toHaveLength(s.placed);
      expect(placements.every((p) => !p.nestedInHoleOfPartId)).toBe(true);
      if (previous) {
        expect(s.placed).toBe(previous.placed + 1);
        previous.sheets.forEach((sh, i) => {
          for (const p of sh.placements) expect(s.sheets[i].placements).toContainEqual(p);
        });
      }
      previous = s;
    }
  }, 60_000);

  it('maps a width-packed pass back onto the real sheet', () => {
    // Equal blocks in rows leave nothing for compaction or the hole passes to move, so the pass's last report is the result less its last block.
    const blocks = [testPart('block', rectOutline(110, 70), 40)];
    const snapshots: NestResult[] = [];
    const result = nestBLFAlong('width', blocks, sheet, { onFirstPassProgress: (r) => snapshots.push(r), firstPassProgressIntervalMs: 0 });
    const last = snapshots[snapshots.length - 1];
    expect(last.placed).toBe(39);
    expect(last.squeezeAxis).toBe('width');
    expect(result.placed).toBe(40);
    const shown = last.sheets.flatMap((s) => s.placements);
    const final = result.sheets.flatMap((s) => s.placements);
    for (const p of shown) expect(final).toContainEqual(p);
  }, 60_000);

  it('leaves the result unchanged: the same layout with or without a listener', () => {
    for (const job of [parts, parts.map((p) => ({ ...p, quantity: p.quantity * 6 }))]) {
      const without = nestBLF(job, sheet);
      let calls = 0;
      const withListener = nestBLF(job, sheet, { onFirstPassProgress: () => calls++, firstPassProgressIntervalMs: 0 });
      expect(calls).toBeGreaterThan(0);
      expect(JSON.stringify(withListener)).toBe(JSON.stringify(without));
    }
  }, 60_000);

  it('stays quiet when the first pass ends within the interval', () => {
    let calls = 0;
    nestBLF(parts, sheet, { onFirstPassProgress: () => calls++, firstPassProgressIntervalMs: 60_000 });
    expect(calls).toBe(0);
  });
});

const POLYGON = '../../packages/nest-core/src/geometry/polygon';

/** `nestBLF` with every `rotate` call counted. */
async function nestCounted(job: Part[]) {
  vi.resetModules();
  let rotations = 0;
  vi.doMock(POLYGON, async (importActual) => {
    const actual = await importActual<typeof import('../../packages/nest-core/src/geometry/polygon')>();
    return { ...actual, rotate: (...args: Parameters<typeof actual.rotate>) => (rotations++, actual.rotate(...args)) };
  });
  const { nestBLF: counted } = await import('../../packages/nest-core/src/algorithms/nestBLF');
  return { result: counted(job, sheet), rotations };
}

// The main pass skips a sheet for a part that already found no room there while the sheet held as many parts. Giving every copy its own id turns the skip off; the layout must be the same, only reached with more work.
describe('no-room skip', () => {
  afterEach(() => {
    vi.doUnmock(POLYGON);
    vi.resetModules();
  });

  it('gives the same multi-sheet layout as trying every sheet', async () => {
    // No holes, and room for every part: the hole passes, which pool copies by id, have nothing to do.
    const job = parts.map((p) => ({ ...p, quantity: p.quantity * 12 }));
    const copies = job.flatMap((p) => Array.from({ length: p.quantity }, (_, i) => ({ ...p, id: `${p.id}~${i}`, quantity: 1 })));
    const withSkip = await nestCounted(job);
    const without = await nestCounted(copies);
    expect(withSkip.result.sheets.length).toBeGreaterThan(5);
    expect(withSkip.result.placed).toBe(withSkip.result.requested);
    const baseIds = (r: NestResult) => ({ ...r, sheets: r.sheets.map((s) => ({ placements: s.placements.map((p) => ({ ...p, partId: p.partId.split('~')[0] })) })) });
    expect(JSON.stringify(baseIds(without.result))).toBe(JSON.stringify(withSkip.result));
    expect(withSkip.rotations).toBeLessThan(without.rotations / 2);
  }, 120_000);
});
