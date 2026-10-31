import { describe, it, expect } from 'vitest';
import { decomposePolygonOuterSegments, type CommonCutSegment, type Polygon } from '@rapidtool/nest-core';

// 10x10 square, CCW from bottom-left.
const square: Polygon = [
  { x: 0, y: 0 },
  { x: 10, y: 0 },
  { x: 10, y: 10 },
  { x: 0, y: 10 },
];

let nextId = 0;
function commonCutSegment(start: { x: number; y: number }, end: { x: number; y: number }): CommonCutSegment {
  return {
    id: `cs-${nextId++}`,
    start,
    end,
    length: Math.hypot(end.x - start.x, end.y - start.y),
    placementAIndex: 0,
    placementBIndex: 1,
    partAId: 'part-a',
    partBId: 'part-b',
  };
}

describe('decomposePolygonOuterSegments', () => {
  it('stitches the three untouched sides into one open polyline when one full edge is shared', () => {
    const commonSegments = [commonCutSegment({ x: 0, y: 0 }, { x: 10, y: 0 })];
    const polylines = decomposePolygonOuterSegments(square, commonSegments);

    expect(polylines).toHaveLength(1);
    expect(polylines[0]).toEqual([
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
      { x: 0, y: 0 },
    ]);
  });

  it('stitches all the way around (through the wraparound seam) into one polyline for a single mid-edge gap', () => {
    // Only the middle third of the bottom edge is shared — a single real gap.
    // The two remaining stubs of that edge must still end up in ONE polyline,
    // joined through the rest of the perimeter, not left as separate fragments.
    const commonSegments = [commonCutSegment({ x: 3, y: 0 }, { x: 7, y: 0 })];
    const polylines = decomposePolygonOuterSegments(square, commonSegments);

    expect(polylines).toHaveLength(1);
    expect(polylines[0]).toEqual([
      { x: 7, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
      { x: 0, y: 0 },
      { x: 3, y: 0 },
    ]);
  });

  it('yields exactly one polyline per real gap, never one per polygon edge', () => {
    // Two separate shared chunks, on two different edges -> two real gaps -> two polylines.
    const commonSegments = [
      commonCutSegment({ x: 3, y: 0 }, { x: 7, y: 0 }),
      commonCutSegment({ x: 7, y: 10 }, { x: 3, y: 10 }),
    ];
    const polylines = decomposePolygonOuterSegments(square, commonSegments);

    expect(polylines).toHaveLength(2);
    for (const polyline of polylines) {
      expect(polyline.length).toBeGreaterThanOrEqual(2);
    }
  });

  it('returns a single full-perimeter polyline when no common segments touch this polygon', () => {
    const polylines = decomposePolygonOuterSegments(square, []);
    expect(polylines).toHaveLength(1);
    expect(polylines[0]).toHaveLength(5); // closes back to the start vertex
  });
});
