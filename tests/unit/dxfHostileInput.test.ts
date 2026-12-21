import { Helper, toPolylines } from 'dxf';
import { describe, expect, it } from 'vitest';
import { readEntityPolylines } from '../../packages/nest-core/src/dxf/entities';
import { parseDXF } from '../../packages/nest-core/src/dxf/parser';

const pair = (code: number, value: string | number) => `${code}\n${value}\n`;
const circle = (x: number | string, y: number | string, r: number | string) => pair(0, 'CIRCLE') + pair(8, '0') + pair(10, x) + pair(20, y) + pair(30, 0) + pair(40, r);
const point = pair(0, 'POINT') + pair(8, '0') + pair(10, 0) + pair(20, 0) + pair(30, 0);
const insert = (name: string, x = 0, extra = '') => pair(0, 'INSERT') + pair(8, '0') + pair(2, name) + pair(10, x) + pair(20, 0) + pair(30, 0) + extra;
const block = (name: string, body: string) => pair(0, 'BLOCK') + pair(8, '0') + pair(2, name) + pair(70, 0) + pair(10, 0) + pair(20, 0) + pair(30, 0) + pair(3, name) + body + pair(0, 'ENDBLK');
const dxf = (blocks: string, entities: string) =>
  pair(0, 'SECTION') + pair(2, 'BLOCKS') + blocks + pair(0, 'ENDSEC') + pair(0, 'SECTION') + pair(2, 'ENTITIES') + entities + pair(0, 'ENDSEC') + pair(0, 'EOF');

// A few KB of DXF can describe more geometry than the tab's memory holds; the import must stop with a message, quickly.
describe('hostile DXF input', () => {
  it('stops expanding blocks that insert each other ten times over', () => {
    let blocks = block('B0', point);
    for (let d = 1; d <= 12; d++) {
      let body = '';
      for (let k = 0; k < 10; k++) body += insert(`B${d - 1}`, k * 3);
      blocks += block(`B${d}`, body);
    }
    const t0 = Date.now();
    const { warnings } = parseDXF(dxf(blocks, insert('B12')), 'fanout.dxf');
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(warnings.some((w) => w.startsWith('Stopped reading part-way'))).toBe(true);
  });

  it('stops a block array with ten billion copies', () => {
    const array = insert('E', 0, pair(70, 100000) + pair(71, 100000) + pair(44, 1) + pair(45, 1));
    const t0 = Date.now();
    const { warnings } = parseDXF(dxf(block('E', ''), array), 'minsert.dxf');
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(warnings.some((w) => w.startsWith('Stopped reading part-way'))).toBe(true);
  });

  it('stops an array of a block full of references to a missing block', () => {
    let body = circle(0, 0, 1);
    for (let k = 0; k < 5000; k++) body += insert('MISSING', k);
    const array = insert('H', 0, pair(70, 100000) + pair(44, 1));
    const t0 = Date.now();
    const { warnings } = parseDXF(dxf(block('H', body), array), 'missing-refs.dxf');
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(warnings.some((w) => w.startsWith('Stopped reading part-way'))).toBe(true);
  });

  it('skips a block array of zero columns, however many rows', () => {
    const array = insert('E', 0, pair(70, 0) + pair(71, 2000000000) + pair(44, 1) + pair(45, 1));
    const t0 = Date.now();
    parseDXF(dxf(block('E', circle(0, 0, 1)), array + circle(100, 100, 5)), 'zero-columns.dxf');
    expect(Date.now() - t0).toBeLessThan(10_000);
  });

  it.each([
    ['negative', -5],
    ['fractional', 0.5],
  ])('skips a block array with a %s row count', (_, rows) => {
    const array = insert('E', 0, pair(70, 1) + pair(71, rows) + pair(44, 1) + pair(45, 1));
    const { warnings } = parseDXF(dxf(block('E', circle(0, 0, 1)), array + circle(100, 100, 5)), 'odd-rows.dxf');
    expect(warnings.some((w) => w.startsWith('Stopped reading'))).toBe(false);
  });

  it('skips a spline of absurd degree', () => {
    let spline = pair(0, 'SPLINE') + pair(8, '0') + pair(70, 8) + pair(71, 400) + pair(72, 0) + pair(73, 1200) + pair(74, 0);
    for (let i = 0; i < 1200; i++) spline += pair(10, i) + pair(20, (i * 7) % 13) + pair(30, 0);
    const t0 = Date.now();
    const { warnings } = parseDXF(dxf('', spline + circle(0, 0, 5)), 'spline.dxf');
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(warnings.some((w) => w.startsWith('Skipped 1 spline of degree over 11'))).toBe(true);
  });

  it('stops a long polyline copied thousands of times', () => {
    let poly = pair(0, 'LWPOLYLINE') + pair(8, '0') + pair(90, 30000) + pair(70, 0);
    for (let i = 0; i < 30000; i++) poly += pair(10, i * 0.01) + pair(20, (i % 2) * 0.01);
    const array = insert('P', 0, pair(70, 1) + pair(71, 33000) + pair(44, 1) + pair(45, 1));
    const t0 = Date.now();
    const { warnings } = parseDXF(dxf(block('P', poly), array), 'long-polyline.dxf');
    expect(Date.now() - t0).toBeLessThan(20_000);
    expect(warnings.some((w) => w.startsWith('Stopped reading part-way'))).toBe(true);
  }, 30_000);

  it('reads an ordinary drawing without the warning', () => {
    const { parts, warnings } = parseDXF(dxf(block('HOLE', circle(0, 0, 2)), circle(0, 0, 50) + insert('HOLE', 10) + insert('HOLE', -10)), 'plate.dxf');
    expect(parts).toHaveLength(1);
    expect(warnings.some((w) => w.startsWith('Stopped reading'))).toBe(false);
  });

  it('skips a block that inserts itself', () => {
    const { parts } = parseDXF(dxf(block('A', insert('A') + circle(0, 0, 1)), insert('A') + circle(100, 100, 5)), 'selfref.dxf');
    expect(parts.length).toBeGreaterThanOrEqual(1);
  });
});

// "NaN", "Infinity", "1e999" or text where a number belongs: the entity is skipped and the warning says why, not that its type isn't supported.
describe("DXF entities with coordinates that aren't numbers", () => {
  const line = (x1: number | string, y1: number | string, x2: number | string, y2: number | string) =>
    pair(0, 'LINE') + pair(8, '0') + pair(10, x1) + pair(20, y1) + pair(30, 0) + pair(11, x2) + pair(21, y2) + pair(31, 0);
  const lwpolyline = (points: [number | string, number | string][]) =>
    pair(0, 'LWPOLYLINE') + pair(8, '0') + pair(90, points.length) + pair(70, 1) + points.map(([x, y]) => pair(10, x) + pair(20, y)).join('');
  const arc = (endAngle: number | string) => pair(0, 'ARC') + pair(8, '0') + pair(10, 0) + pair(20, 0) + pair(30, 0) + pair(40, 5) + pair(50, 0) + pair(51, endAngle);
  const solid3d = pair(0, '3DSOLID') + pair(8, '0');
  const plate = circle(0, 0, 50);
  const isUnsupported = (w: string) => w.includes('only lines, arcs, circles');

  it('reports one CIRCLE with a NaN centre in the singular, not as an unsupported type', () => {
    const { parts, warnings } = parseDXF(dxf('', plate + circle('NaN', 0, 5)), 'nan-circle.dxf');
    expect(parts).toHaveLength(1);
    expect(warnings).toContain("1 CIRCLE entity had coordinates that aren't numbers and was skipped.");
    expect(warnings.some(isUnsupported)).toBe(false);
  });

  it('reports several in the plural', () => {
    const { warnings } = parseDXF(dxf('', plate + circle('NaN', 0, 5) + circle(0, 'Infinity', 5) + circle(0, 0, 'abc')), 'nan-circles.dxf');
    expect(warnings).toContain("3 CIRCLE entities had coordinates that aren't numbers and were skipped.");
  });

  it('skips a LINE and a polyline with an infinite coordinate', () => {
    const square: [number | string, number | string][] = [[200, 0], [220, 0], ['1e999', 20], [200, 20]];
    const { parts, warnings } = parseDXF(dxf('', plate + line(0, 0, 'Infinity', 10) + lwpolyline(square)), 'inf.dxf');
    expect(parts).toHaveLength(1);
    expect(warnings).toContain("1 LINE entity had coordinates that aren't numbers and was skipped.");
    expect(warnings).toContain("1 LWPOLYLINE entity had coordinates that aren't numbers and was skipped.");
  });

  it('gives both warnings, each with its own count, when an unsupported type is in the file too', () => {
    const { warnings } = parseDXF(dxf('', plate + circle('NaN', 0, 5) + circle('NaN', 1, 5) + solid3d), 'mixed.dxf');
    expect(warnings).toContain("2 CIRCLE entities had coordinates that aren't numbers and were skipped.");
    expect(warnings.filter(isUnsupported)).toEqual([expect.stringMatching(/^Skipped 1 3DSOLID entity: /)]);
  });

  it('skips an ARC with an infinite end angle instead of drawing it forever', () => {
    const t0 = Date.now();
    const { warnings } = parseDXF(dxf('', plate + arc('Infinity')), 'inf-arc.dxf');
    expect(Date.now() - t0).toBeLessThan(5_000);
    expect(warnings).toContain("1 ARC entity had coordinates that aren't numbers and was skipped.");
  });

  it('skips a block reference with a non-numeric scale, not the block contents it would have drawn', () => {
    const { parts, warnings } = parseDXF(dxf(block('HOLE', circle(0, 0, 2)), plate + insert('HOLE', 10, pair(41, 'NaN'))), 'nan-insert.dxf');
    expect(parts).toHaveLength(1);
    expect(warnings).toContain("1 INSERT entity had coordinates that aren't numbers and was skipped.");
    expect(warnings.some((w) => w.includes('CIRCLE'))).toBe(false);
  });

  it('reports a CIRCLE without a radius and an ARC without an angle as missing a value, not as non-numeric or unsupported', () => {
    const noRadius = pair(0, 'CIRCLE') + pair(8, '0') + pair(10, 0) + pair(20, 0) + pair(30, 0);
    const noStart = pair(0, 'ARC') + pair(8, '0') + pair(10, 0) + pair(20, 0) + pair(30, 0) + pair(40, 5) + pair(51, 90);
    const noEnd = pair(0, 'ARC') + pair(8, '0') + pair(10, 0) + pair(20, 0) + pair(30, 0) + pair(40, 5) + pair(50, 0);
    const { parts, warnings } = parseDXF(dxf('', plate + noRadius + noStart + noEnd), 'missing.dxf');
    expect(parts).toHaveLength(1);
    expect(warnings).toEqual([
      '1 CIRCLE entity was missing a value needed to draw it and was skipped.',
      '2 ARC entities were missing values needed to draw them and were skipped.',
    ]);
  });

  it('reports a SPLINE with control points but no knots as missing a value', () => {
    const noKnots = pair(0, 'SPLINE') + pair(8, '0') + pair(70, 8) + pair(71, 1) + [[0, 0], [10, 0], [10, 10]].map(([x, y]) => pair(10, x) + pair(20, y) + pair(30, 0)).join('');
    const { warnings } = parseDXF(dxf('', plate + noKnots), 'no-knots.dxf');
    expect(warnings).toEqual(['1 SPLINE entity was missing a value needed to draw it and was skipped.']);
  });

  it('skips the whole polyline when an insert scale overflows some of its points, rather than cutting the rest', () => {
    const shape = lwpolyline([[0, 0], [1, 0], [200, 1], [0, 1]]);
    const { parts, warnings } = parseDXF(dxf(block('BIG', shape), plate + insert('BIG', 0, pair(41, '1e307'))), 'overflow.dxf');
    expect(parts).toHaveLength(1);
    expect(warnings).toEqual(['1 LWPOLYLINE entity had coordinates too large to draw and was skipped.']);
  });

  it('counts overflowing entities in the plural', () => {
    const { warnings } = parseDXF(dxf(block('BIG', circle(100, 0, 5)), plate + insert('BIG', 0, pair(41, '1e307')) + insert('BIG', 10, pair(41, '1e307'))), 'overflows.dxf');
    expect(warnings).toEqual(['2 CIRCLE entities had coordinates too large to draw and were skipped.']);
  });

  it('reports a spline whose weights are all 0, which draws only NaN, as malformed', () => {
    const points = [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]];
    const spline = pair(0, 'SPLINE') + pair(8, '0') + pair(70, 12) + pair(71, 1) + [0, 0, 1, 2, 3, 4, 4].map((k) => pair(40, k)).join('') +
      points.map(() => pair(41, 0)).join('') + points.map(([x, y]) => pair(10, x) + pair(20, y) + pair(30, 0)).join('');
    const { warnings } = parseDXF(dxf('', plate + spline), 'zero-weights.dxf');
    expect(warnings).toEqual(["1 SPLINE entity couldn't be read (malformed in the file) and was skipped."]);
  });
});

// The package steps 5° at a time from start to end: a finite but huge angle drew hundreds of millions of points (#1533).
describe('DXF arcs and ellipses with huge angles', () => {
  const arc = (start: number, end: number) => pair(0, 'ARC') + pair(8, '0') + pair(10, 0) + pair(20, 0) + pair(30, 0) + pair(40, 1) + pair(50, start) + pair(51, end);
  const ellipse = (start: number, end: number) =>
    pair(0, 'ELLIPSE') + pair(8, '0') + pair(10, 0) + pair(20, 0) + pair(30, 0) + pair(11, 10) + pair(21, 0) + pair(31, 0) + pair(40, 0.5) + pair(41, start) + pair(42, end);
  const outline = (entity: string) => {
    const text = dxf('', entity);
    const { polylines, report } = readEntityPolylines(new Helper(text), text);
    return { vertices: polylines[0]?.vertices ?? [], report };
  };
  const drawnByPackage = (entity: string) => {
    const { parsed } = new Helper(dxf('', entity));
    return toPolylines({ entities: parsed.entities, blocks: [], tables: parsed.tables, header: {} }).polylines[0]?.vertices ?? [];
  };
  const expectSameOutline = (actual: [number, number][], expected: [number, number][], tolerance = 0) => {
    expect(actual).toHaveLength(expected.length);
    actual.forEach(([x, y], i) => {
      expect(Math.abs(x - expected[i][0])).toBeLessThanOrEqual(tolerance);
      expect(Math.abs(y - expected[i][1])).toBeLessThanOrEqual(tolerance);
    });
  };
  const sameWithin = (actual: [number, number][], expected: [number, number][], tolerance: number) =>
    actual.length === expected.length && actual.every(([x, y], i) => Math.abs(x - expected[i][0]) <= tolerance && Math.abs(y - expected[i][1]) <= tolerance);
  const seeded = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const timed = <T>(read: () => T): T => {
    const t0 = Date.now();
    const result = read();
    expect(Date.now() - t0).toBeLessThan(1_000);
    return result;
  };

  // An ARC's degrees become radians on parsing, rounded to ulp(1e9 * π/180) ≈ 3.7e-9: that, not the reduction, is the difference.
  it.each([
    ['end', 0, 1e9, 0, 280],
    ['start', 1e9, 1e9 + 90, 280, 10],
    ['negative start', -1e9, 0, 80, 0],
    ['negative end', 0, -1e9, 0, 80],
  ])('draws an ARC with a huge %s like the same angle within one turn', (_, start, end, inStart, inEnd) => {
    const huge = timed(() => outline(arc(start, end)));
    expectSameOutline(huge.vertices, outline(arc(inStart, inEnd)).vertices, 1e-8);
  });

  it.each([
    ['end', 0, 1e9],
    ['start', 1e9, 1e9 + 1],
    ['negative start', -1e9, 0],
    ['negative end', 0, -1e9],
  ])('draws an ELLIPSE with a huge %s parameter like the same parameter modulo 2π', (_, start, end) => {
    const turn = 2 * Math.PI;
    const reduce = (a: number) => ((a % turn) + turn) % turn;
    const huge = timed(() => outline(ellipse(start, end)));
    expect(huge.vertices.length).toBeGreaterThan(2);
    expectSameOutline(huge.vertices, outline(ellipse(reduce(start), reduce(end))).vertices, 1e-12);
  });

  it('draws a huge sweep past whole turns as the part of a turn it ends on', () => {
    expectSameOutline(timed(() => outline(arc(30, 400 + 360e6))).vertices, outline(arc(30, 40)).vertices, 1e-8);
  });

  it('draws a huge sweep of whole turns, rounded, as one full circle', () => {
    const circleOutline = outline(circle(0, 0, 1)).vertices;
    expectSameOutline(timed(() => outline(arc(0, 360e6))).vertices, circleOutline);
    expectSameOutline(timed(() => outline(arc(0, 720e6))).vertices, circleOutline);
  });

  it('draws a huge start with a short sweep as the same pair within the bound draws it', () => {
    expect(timed(() => outline(arc(1e9, 1e9))).vertices).toEqual([]);
    expect(timed(() => outline(ellipse(1e9, 1e9))).vertices).toEqual([]);
    expect(timed(() => outline(ellipse(1e9, 1e9 + 1e-5))).vertices).toHaveLength(outline(ellipse(0, 1e-5)).vertices.length);
    const overshoot = timed(() => outline(arc(1e9, 1e9 + 360.0001))).vertices;
    expect(overshoot).toHaveLength(74);
    expectSameOutline(overshoot, drawnByPackage(arc(280, 640.0001)), 1e-8);
  });

  // Within 1e-6 of the radius (1e-5 on the ellipse's 10 mm axis): start + sweep rounds by up to half an ulp of the start, 9.5e-7 rad at 1e10.
  it('draws a huge start with any sweep under two turns like the same angles within the bound', () => {
    const random = seeded(1533);
    const differing: string[] = [];
    for (let i = 0; i < 300; i++) {
      const sign = random() < 0.5 ? -1 : 1;
      if (i % 2 === 0) {
        const start = sign * 10 ** (3 + 7 * random());
        const sweep = (random() * 3 - 1) * 2 * Math.PI;
        const from = ((start % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
        const huge = outline(ellipse(start, start + sweep)).vertices;
        const within = outline(ellipse(from, from + sweep)).vertices;
        if (!sameWithin(huge, within, 10 * 1e-6)) differing.push(`ELLIPSE ${start} ${sweep}`);
      } else {
        const start = Math.round(sign * 10 ** (3 + 5 * random()) * (180 / Math.PI) * 1e4) / 1e4;
        const sweep = Math.round((random() * 3 - 1) * 360 * 1e4) / 1e4;
        const from = ((start % 360) + 360) % 360;
        const huge = outline(arc(start, start + sweep)).vertices;
        const within = outline(arc(from, from + sweep)).vertices;
        if (!sameWithin(huge, within, 1e-6)) differing.push(`ARC ${start} ${sweep}`);
      }
    }
    expect(differing).toEqual([]);
  }, 30_000);

  // Exporters that round to 4 decimals write a full circle a little past a turn; a sweep past one turn draws both turns, overlapping.
  it.each([
    [0, 360.0001, 74],
    [-180, 180.0001, 74],
    [30, 390.0001, 74],
    [0, 720.0001, 146],
    [0, 388, 79],
    [0, 360, 73],
  ])('draws an ARC %d → %d exactly as the package does', (start, end, points) => {
    const expected = drawnByPackage(arc(start, end));
    expect(expected).toHaveLength(points);
    expect(outline(arc(start, end)).vertices).toEqual(expected);
  });

  it('leaves a full circle drawn as an ARC 0 → 360 and a full ELLIPSE 0 → 2π as the package draws them', () => {
    expectSameOutline(outline(arc(0, 360)).vertices, outline(circle(0, 0, 1)).vertices);
    const { vertices } = outline(ellipse(0, 2 * Math.PI));
    expect(vertices).toHaveLength(73);
    expectSameOutline([vertices[0], vertices[72]], [[10, 0], [10, 0]], 1e-12);
  });

  it('still draws an ARC whose start and end are equal as a single point, which is skipped', () => {
    expect(outline(arc(45, 45)).vertices).toEqual([]);
    expect(outline(arc(360, 0)).vertices).toEqual([]);
  });

  it('draws every arc and ellipse within 64 turns exactly as the package does', () => {
    const random = seeded(1533);
    const anywhere = (turn: number) => Math.round((random() * 2 - 1) * 63.9 * turn * 1e4) / 1e4;
    const nearWholeTurns = (turn: number) => Math.round((random() * 2 - 1) * 63) * turn + [0, 1e-4, -1e-4, 1e-7, -1e-7][Math.floor(random() * 5)];
    const angle = (turn: number) => (random() < 0.5 ? anywhere(turn) : nearWholeTurns(turn));
    const differing: string[] = [];
    for (let i = 0; i < 400; i++) {
      const entity = i % 2 === 0 ? arc(angle(360), angle(360)) : ellipse(angle(2 * Math.PI), angle(2 * Math.PI));
      const package_ = drawnByPackage(entity);
      const expected = package_.length < 2 ? [] : package_;
      const actual = outline(entity).vertices;
      const same = actual.length === expected.length && actual.every(([x, y], k) => Object.is(x, expected[k][0]) && Object.is(y, expected[k][1]));
      if (!same) differing.push(entity);
    }
    expect(differing).toEqual([]);
  }, 30_000);

  it('skips an angle past 1e10 rad as malformed', () => {
    const t0 = Date.now();
    const { parts, warnings } = parseDXF(dxf('', circle(0, 0, 50) + arc(0, 1e300) + ellipse(-1e300, 0)), 'huge-angle.dxf');
    expect(Date.now() - t0).toBeLessThan(1_000);
    expect(parts).toHaveLength(1);
    expect(warnings).toEqual([
      "1 ARC entity couldn't be read (malformed in the file) and was skipped.",
      "1 ELLIPSE entity couldn't be read (malformed in the file) and was skipped.",
    ]);
  });
});

// Values the package has a default for, or degenerate geometry it draws as NaN, must import as before.
describe('DXF entities that leave out optional values', () => {
  const cleanImport = (entities: string, blocks = '') => {
    const { parts, warnings } = parseDXF(dxf(blocks, entities), 'optional.dxf');
    expect(warnings).toEqual([]);
    return parts;
  };

  it('draws a polyline without bulges', () => {
    const square = pair(0, 'LWPOLYLINE') + pair(8, '0') + pair(90, 4) + pair(70, 1) + [[0, 0], [10, 0], [10, 10], [0, 10]].map(([x, y]) => pair(10, x) + pair(20, y)).join('');
    expect(cleanImport(square)).toHaveLength(1);
  });

  const spline = (weights: number[]) =>
    pair(0, 'SPLINE') + pair(8, '0') + pair(70, weights.length > 0 ? 12 : 8) + pair(71, 1) + [0, 0, 1, 2, 3, 4, 4].map((k) => pair(40, k)).join('') +
    weights.map((w) => pair(41, w)).join('') + [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]].map(([x, y]) => pair(10, x) + pair(20, y) + pair(30, 0)).join('');

  it('draws a spline without weights', () => {
    expect(cleanImport(spline([]))).toHaveLength(1);
  });

  it('still draws a spline whose zero weight leaves a point that is NaN, not infinite', () => {
    expect(cleanImport(spline([1, 1, 0, 1, 1]))).toHaveLength(1);
  });

  it('draws a block reference without scale, rotation, row count or spacing', () => {
    const parts = cleanImport(insert('PLATE', 100) + insert('PLATE', 300, pair(70, 2) + pair(44, 50)), block('PLATE', circle(0, 0, 10)));
    expect(parts).toHaveLength(3);
  });
});
