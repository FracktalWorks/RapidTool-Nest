import { describe, it, expect } from 'vitest';
import { findSheetCommonCuts, type Polygon } from '@rapidtool/nest-core';

const rect = (w: number, h: number): Polygon => [
  { x: 0, y: 0 },
  { x: w, y: 0 },
  { x: w, y: h },
  { x: 0, y: h },
];

// 100×80 block with a 200-segment arch on top: many edges, only the straight sides can touch a neighbour.
const arched: Polygon = [
  { x: 0, y: 0 },
  { x: 100, y: 0 },
  { x: 100, y: 80 },
  ...Array.from({ length: 199 }, (_, i) => {
    const a = (Math.PI * (i + 1)) / 200;
    return { x: 50 + 50 * Math.cos(a), y: 80 + 30 * Math.sin(a) };
  }),
  { x: 0, y: 80 },
];

describe('findSheetCommonCuts', () => {
  it('finds a seam on an edge that runs far past the part it touches', () => {
    const outlines: Record<string, Polygon> = { long: rect(300, 100), square: rect(100, 100) };
    const result = findSheetCommonCuts(
      { placements: [{ partId: 'long', x: 0, y: 0, rotationDeg: 0 }, { partId: 'square', x: 300, y: 50, rotationDeg: 0 }] },
      0,
      (id) => outlines[id],
    );
    expect(result.commonSegments).toHaveLength(1);
    expect(result.commonSegments[0].start).toEqual({ x: 300, y: 50 });
    expect(result.commonSegments[0].end).toEqual({ x: 300, y: 100 });
  });

  it('finds every straight seam between many-edged parts in a row', () => {
    const result = findSheetCommonCuts(
      {
        placements: [
          { partId: 'arched', x: 0, y: 0, rotationDeg: 0 },
          { partId: 'arched', x: 100, y: 0, rotationDeg: 0 },
          { partId: 'arched', x: 200, y: 0, rotationDeg: 0 },
        ],
      },
      0,
      () => arched,
    );
    expect(result.commonSegments.map((s) => [s.placementAIndex, s.placementBIndex, s.length])).toEqual([
      [0, 1, 80],
      [1, 2, 80],
    ]);
  });

  it('finds the seam beside a turned part', () => {
    const outlines: Record<string, Polygon> = { square: rect(100, 100), bar: rect(100, 50) };
    // Turned a quarter about its centre (50, 25), the bar spans x 25–75, y −25–75; moved 75 right it stands against the square's right side, sharing y 0–75.
    const result = findSheetCommonCuts(
      { placements: [{ partId: 'square', x: 0, y: 0, rotationDeg: 0 }, { partId: 'bar', x: 75, y: 0, rotationDeg: 90 }] },
      0,
      (id) => outlines[id],
    );
    expect(result.commonSegments).toHaveLength(1);
    expect(result.commonSegments[0].length).toBeCloseTo(75, 9);
  });
});
