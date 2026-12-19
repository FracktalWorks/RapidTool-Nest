import { describe, it, expect } from 'vitest';
import {
  boundingBox,
  boundingBoxMin,
  centroid,
  findSheetCommonCuts,
  getCollinearOverlap,
  rotateAbout,
  translate,
  type CommonCutSegment,
  type NestSheet,
  type Placement,
  type Polygon,
} from '@rapidtool/nest-core';

/** Every edge of every nearby pair, with `findSheetCommonCuts`' own proximity test, dedupe and ids: what it must return. */
function allEdgePairsCommonCuts(sheet: NestSheet, getOutline: (id: string) => Polygon | undefined) {
  const tolerance = 0.05;
  const placed = sheet.placements.flatMap((pl, index) => {
    const raw = getOutline(pl.partId);
    if (!raw || raw.length === 0) return [];
    const polygon = translate(rotateAbout(raw, pl.rotationDeg, centroid(raw)), pl.x, pl.y);
    const xs = polygon.map((p) => p.x);
    const ys = polygon.map((p) => p.y);
    return [{ index, partId: pl.partId, polygon, minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) }];
  });
  const segments: CommonCutSegment[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) {
      const a = placed[i];
      const b = placed[j];
      if (a.maxX + tolerance < b.minX || b.maxX + tolerance < a.minX || a.maxY + tolerance < b.minY || b.maxY + tolerance < a.minY) continue;
      for (let ea = 0; ea < a.polygon.length; ea++) {
        for (let eb = 0; eb < b.polygon.length; eb++) {
          const overlap = getCollinearOverlap(a.polygon[ea], a.polygon[(ea + 1) % a.polygon.length], b.polygon[eb], b.polygon[(eb + 1) % b.polygon.length]);
          if (!overlap) continue;
          const reversed = overlap.start.x > overlap.end.x || (Math.abs(overlap.start.x - overlap.end.x) < 0.001 && overlap.start.y > overlap.end.y);
          const [p1, p2] = reversed ? [overlap.end, overlap.start] : [overlap.start, overlap.end];
          const key = `${p1.x.toFixed(2)},${p1.y.toFixed(2)}_${p2.x.toFixed(2)},${p2.y.toFixed(2)}`;
          if (seen.has(key)) continue;
          seen.add(key);
          segments.push({ id: `clc-${i}-${j}-${ea}-${eb}`, start: p1, end: p2, length: overlap.length, placementAIndex: a.index, placementBIndex: b.index, partAId: a.partId, partBId: b.partId });
        }
      }
    }
  }
  return segments;
}

function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A w×h block whose straight sides are split into several edges and whose top is a bumpy run of short ones. */
function blockPart(random: () => number, w: number, h: number): Polygon {
  const splits = (n: number) => Array.from({ length: n }, (_, k) => (k + 1) / (n + 1));
  const bottom = splits(1 + Math.floor(random() * 4)).map((t) => ({ x: t * w, y: 0 }));
  const right = splits(1 + Math.floor(random() * 4)).map((t) => ({ x: w, y: t * h }));
  const bumps = 10 + Math.floor(random() * 30);
  const top = Array.from({ length: bumps }, (_, k) => ({ x: w - ((k + 1) * w) / (bumps + 1), y: h + random() * 5 }));
  const left = splits(1 + Math.floor(random() * 4)).map((t) => ({ x: 0, y: h - t * h }));
  return [{ x: 0, y: 0 }, ...bottom, { x: w, y: 0 }, ...right, { x: w, y: h }, ...top, { x: 0, y: h }, ...left];
}

/**
 * A row or a column of blocks, each turned a right angle and set beside the
 * last, touching or up to just under the tolerance apart, and slid along it.
 * `gapBefore[k]` is the gap between block k and the one before it.
 */
function seededLayout(seed: number): { sheet: NestSheet; outlines: Map<string, Polygon>; gapBefore: number[] } {
  const random = seeded(seed);
  const outlines = new Map<string, Polygon>();
  const placements: Placement[] = [];
  const gapBefore: number[] = [];
  const alongX = random() < 0.5;
  let reach = 0;
  const count = 2 + Math.floor(random() * 5);
  for (let k = 0; k < count; k++) {
    const id = `p${k}`;
    const outline = blockPart(random, 20 + random() * 80, 20 + random() * 80);
    outlines.set(id, outline);
    const rotationDeg = [0, 90, 180, 270][Math.floor(random() * 4)];
    const turned = rotateAbout(outline, rotationDeg, centroid(outline));
    const corner = boundingBoxMin(turned);
    const size = boundingBox(turned);
    const gap = random() < 0.3 ? 0 : random() * 0.049;
    gapBefore.push(gap);
    const slide = (random() - 0.5) * 40;
    const [x, y] = alongX ? [reach + gap, slide] : [slide, reach + gap];
    placements.push({ partId: id, x: x - corner.x, y: y - corner.y, rotationDeg });
    reach += gap + (alongX ? size.width : size.height);
  }
  return { sheet: { placements }, outlines, gapBefore };
}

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

  it('returns what pairing every edge with every edge returns, on 300 seeded layouts', () => {
    let seams = 0;
    let seamsNearTolerance = 0;
    for (let seed = 1; seed <= 300; seed++) {
      const { sheet, outlines, gapBefore } = seededLayout(seed);
      const expected = allEdgePairsCommonCuts(sheet, (id) => outlines.get(id));
      expect(findSheetCommonCuts(sheet, 0, (id) => outlines.get(id)).commonSegments, `seed ${seed}`).toEqual(expected);
      seams += expected.length;
      seamsNearTolerance += expected.filter((s) => Math.abs(s.placementAIndex - s.placementBIndex) === 1 && gapBefore[s.placementBIndex] > 0.04).length;
    }
    // The layouts must reach the cases a narrower edge zone would get wrong: seams across gaps close to the tolerance.
    expect(seams).toBeGreaterThan(300);
    expect(seamsNearTolerance).toBeGreaterThan(20);
  });
});
