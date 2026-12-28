// HATCH boundaries read as outlines where nothing else draws the shape (#1510).
// The public corpus covers real hatches from AutoCAD, BricsCAD and ezdxf;
// these build the cases it can't: islands, mirrored arcs, blocks, and the
// hostile files a hatch makes possible.
import { describe, expect, it } from 'vitest';
import { parseDXF } from '../../packages/nest-core/src/dxf/parser';

const pair = (code: number, value: string | number) => `${code}\n${value}\n`;
const dxf = (entities: string, blocks = '') =>
  pair(0, 'SECTION') + pair(2, 'BLOCKS') + blocks + pair(0, 'ENDSEC') + pair(0, 'SECTION') + pair(2, 'ENTITIES') + entities + pair(0, 'ENDSEC') + pair(0, 'EOF');

type Pt = [number | string, number | string];

/** A boundary path of straight sides, written as a polyline path (group 92 flag 2). */
const polylinePath = (points: Pt[], flags = 2) =>
  pair(92, flags) + pair(72, 0) + pair(73, 1) + pair(93, points.length) + points.map(([x, y]) => pair(10, x) + pair(20, y)).join('') + pair(97, 0);

type Edge =
  | { line: [Pt, Pt] }
  | { arc: { c: Pt; r: number; start: number | string; end: number; ccw: boolean } }
  | { ellipse: { c: Pt; major: Pt; ratio: number; start: number; end: number; ccw: boolean } }
  | { spline: { degree: number; rational: boolean; knots: number[]; points: Pt[]; fit?: Pt[] } };

/** A boundary path of edges in path order (group 92 without flag 2). */
const edgePath = (edges: Edge[], flags = 1) =>
  pair(92, flags) +
  pair(93, edges.length) +
  edges
    .map((e) => {
      if ('line' in e) return pair(72, 1) + pair(10, e.line[0][0]) + pair(20, e.line[0][1]) + pair(11, e.line[1][0]) + pair(21, e.line[1][1]);
      if ('arc' in e) {
        const { c, r, start, end, ccw } = e.arc;
        return pair(72, 2) + pair(10, c[0]) + pair(20, c[1]) + pair(40, r) + pair(50, start) + pair(51, end) + pair(73, ccw ? 1 : 0);
      }
      if ('ellipse' in e) {
        const { c, major, ratio, start, end, ccw } = e.ellipse;
        return pair(72, 3) + pair(10, c[0]) + pair(20, c[1]) + pair(11, major[0]) + pair(21, major[1]) + pair(40, ratio) + pair(50, start) + pair(51, end) + pair(73, ccw ? 1 : 0);
      }
      const { degree, rational, knots, points, fit } = e.spline;
      return (
        pair(72, 4) + pair(94, degree) + pair(73, rational ? 1 : 0) + pair(74, 0) + pair(95, knots.length) + pair(96, points.length) +
        knots.map((k) => pair(40, k)).join('') +
        points.map(([x, y]) => pair(10, x) + pair(20, y)).join('') +
        (fit ? pair(97, fit.length) + fit.map(([x, y]) => pair(11, x) + pair(21, y)).join('') : '')
      );
    })
    .join('') +
  pair(97, 0);

const hatch = (paths: string[], { layer = 'FILL', extrusionZ = 1 } = {}) =>
  pair(0, 'HATCH') + pair(8, layer) + pair(100, 'AcDbHatch') + pair(10, 0) + pair(20, 0) + pair(30, 0) +
  pair(210, 0) + pair(220, 0) + pair(230, extrusionZ) + pair(2, 'SOLID') + pair(70, 1) + pair(71, 0) +
  pair(91, paths.length) + paths.join('') + pair(75, 1) + pair(76, 1) + pair(98, 0);

const square = (x: number, y: number, size: number): Pt[] => [[x, y], [x + size, y], [x + size, y + size], [x, y + size]];

const lwpolyline = (points: Pt[]) =>
  pair(0, 'LWPOLYLINE') + pair(8, 'CUT') + pair(90, points.length) + pair(70, 1) + points.map(([x, y]) => pair(10, x) + pair(20, y)).join('');

const area = (poly: { x: number; y: number }[]) => Math.abs(poly.reduce((s, p, i) => s + p.x * poly[(i + 1) % poly.length].y - poly[(i + 1) % poly.length].x * p.y, 0)) / 2;

const fillWarning = (warnings: string[]) => warnings.filter((w) => /^Read \d+ outlines? from (a )?HATCH fills?:/.test(w));

describe('HATCH boundaries', () => {
  it('reads a shape drawn only as a fill, and says so', () => {
    const { parts, warnings } = parseDXF(dxf(hatch([polylinePath(square(0, 0, 10))])), 'fill.dxf');
    expect(parts).toHaveLength(1);
    expect(parts[0].bbox).toMatchObject({ width: 10, height: 10 });
    expect(fillWarning(warnings)).toEqual(['Read 1 outline from a HATCH fill: the file draws this shape only as a fill, with no outline of its own. Check it is a part to cut, not a graphic.']);
  });

  it('adds nothing for a fill over an outline the file draws', () => {
    const { parts, warnings } = parseDXF(dxf(lwpolyline(square(0, 0, 10)) + hatch([polylinePath(square(0, 0, 10))])), 'section.dxf');
    expect(parts).toHaveLength(1);
    expect(warnings).toEqual([]);
  });

  it('adds nothing for a fill whose outline is drawn as an arc edge the file draws as an ARC', () => {
    // The two are tessellated from different start angles, so their points don't line up.
    const arcEntity = pair(0, 'ARC') + pair(8, 'CUT') + pair(10, 0) + pair(20, 0) + pair(30, 0) + pair(40, 50) + pair(50, 0) + pair(51, 180);
    const chord = pair(0, 'LINE') + pair(8, 'CUT') + pair(10, -50) + pair(20, 0) + pair(30, 0) + pair(11, 50) + pair(21, 0) + pair(31, 0);
    const fill = hatch([edgePath([{ arc: { c: [0, 0], r: 50, start: 0, end: 180, ccw: true } }, { line: [[-50, 0], [50, 0]] }])]);
    const { parts, warnings } = parseDXF(dxf(arcEntity + chord + fill), 'half-disc.dxf');
    expect(parts).toHaveLength(1);
    expect(warnings).toEqual([]);
  });

  it('reads a fill with an island as a part with a hole', () => {
    const { parts } = parseDXF(dxf(hatch([polylinePath(square(0, 0, 30), 2 | 1), polylinePath(square(10, 10, 10), 2 | 16)])), 'island.dxf');
    expect(parts).toHaveLength(1);
    expect(parts[0].holes).toHaveLength(1);
  });

  it('reads a clockwise arc edge from its mirrored angles', () => {
    // A tombstone traversed clockwise: up the left side, over a half circle, down the right side.
    const path = edgePath([
      { line: [[0, 0], [0, 10]] },
      { arc: { c: [5, 10], r: 5, start: 180, end: 0, ccw: false } },
      { line: [[10, 10], [10, 0]] },
      { line: [[10, 0], [0, 0]] },
    ]);
    const { parts, warnings } = parseDXF(dxf(hatch([path])), 'tombstone.dxf');
    expect(warnings.some((w) => w.includes("couldn't be read"))).toBe(false);
    expect(parts).toHaveLength(1);
    expect(parts[0].bbox.height).toBeCloseTo(15, 3);
    expect(area(parts[0].outline)).toBeCloseTo(100 + (Math.PI * 25) / 2, 0);
  });

  it('mirrors a fill with a -Z extrusion', () => {
    const { parts } = parseDXF(dxf(hatch([polylinePath(square(10, 0, 10))], { extrusionZ: -1 })), 'mirrored.dxf');
    expect(parts[0].outline.every((p) => p.x >= -20 - 1e-9 && p.x <= -10 + 1e-9)).toBe(true);
  });

  it('places a fill in a block by its base point and the insert', () => {
    const block = pair(0, 'BLOCK') + pair(8, '0') + pair(2, 'B') + pair(70, 0) + pair(10, 5) + pair(20, 5) + pair(30, 0) + pair(3, 'B') + hatch([polylinePath(square(5, 5, 10))]) + pair(0, 'ENDBLK');
    const insert = pair(0, 'INSERT') + pair(8, '0') + pair(2, 'B') + pair(10, 100) + pair(20, 0) + pair(30, 0);
    const { parts } = parseDXF(dxf(insert, block), 'block.dxf');
    expect(parts).toHaveLength(1);
    const xs = parts[0].outline.map((p) => p.x);
    expect(Math.min(...xs)).toBeCloseTo(100, 9);
    expect(Math.max(...xs)).toBeCloseTo(110, 9);
  });

  it('gives a shape filled twice once', () => {
    const { parts } = parseDXF(dxf(hatch([polylinePath(square(0, 0, 10))]) + hatch([polylinePath(square(0, 0, 10))])), 'twice.dxf');
    expect(parts).toHaveLength(1);
  });

  it('leaves out a box drawn round text, and a hatch that has nothing else', () => {
    const { parts, warnings } = parseDXF(dxf(hatch([polylinePath(square(0, 0, 10), 2 | 8)]) + lwpolyline(square(50, 0, 10))), 'text-box.dxf');
    expect(parts).toHaveLength(1);
    expect(Math.min(...parts[0].outline.map((p) => p.x))).toBe(50);
    expect(fillWarning(warnings)).toEqual([]);
  });

  it('never reads a fill on a bend layer as a bend line', () => {
    const { parts } = parseDXF(dxf(lwpolyline(square(0, 0, 50)) + hatch([polylinePath(square(10, 10, 5))], { layer: 'BEND' })), 'bend-zone.dxf');
    expect(parts).toHaveLength(1);
    expect(parts[0].bendLines).toBeUndefined();
    expect(parts[0].holes).toBeUndefined();
  });

  it("refuses a path whose edges don't join, rather than cut a different shape", () => {
    const path = edgePath([{ line: [[0, 0], [10, 0]] }, { line: [[10, 0], [10, 10]] }, { line: [[9, 10], [0, 0]] }]);
    const { parts, warnings } = parseDXF(dxf(hatch([path])), 'gap.dxf');
    expect(parts).toHaveLength(0);
    expect(warnings).toContain("1 HATCH entity couldn't be read (malformed in the file) and was skipped.");
  });

  it('refuses the whole hatch when one of its paths is malformed, so no hole goes missing', () => {
    const broken = edgePath([{ line: [[10, 10], [20, 10]] }, { line: [[20, 11], [10, 10]] }]);
    const { parts } = parseDXF(dxf(hatch([polylinePath(square(0, 0, 30)), broken])), 'one-bad-path.dxf');
    expect(parts).toHaveLength(0);
  });

  it('skips a hatch with coordinates that are not numbers', () => {
    const { parts, warnings } = parseDXF(dxf(hatch([polylinePath([[0, 0], [10, 0], ['1e999', 10], [0, 10]])])), 'nan.dxf');
    expect(parts).toHaveLength(0);
    expect(warnings).toContain("1 HATCH entity had coordinates that aren't numbers and was skipped.");
  });

  it('refuses a rational spline edge, whose weights are lost on reading', () => {
    const spline = { spline: { degree: 2, rational: true, knots: [0, 0, 0, 1, 1, 1], points: [[10, 0], [15, 5], [10, 10]] as Pt[] } };
    const path = edgePath([{ line: [[0, 0], [10, 0]] }, spline, { line: [[10, 10], [0, 0]] }]);
    const { parts, warnings } = parseDXF(dxf(hatch([path])), 'rational.dxf');
    expect(parts).toHaveLength(0);
    expect(warnings).toContain("1 HATCH entity couldn't be read (malformed in the file) and was skipped.");
  });

  it('draws a plain spline edge', () => {
    const spline = { spline: { degree: 2, rational: false, knots: [0, 0, 0, 1, 1, 1], points: [[10, 0], [15, 5], [10, 10]] as Pt[] } };
    const path = edgePath([{ line: [[0, 0], [10, 0]] }, spline, { line: [[10, 10], [0, 10]] }, { line: [[0, 10], [0, 0]] }]);
    const { parts } = parseDXF(dxf(hatch([path])), 'spline.dxf');
    expect(parts).toHaveLength(1);
    expect(parts[0].bbox.width).toBeGreaterThan(11);
  });

  it('skips an arc edge with a huge angle without freezing', () => {
    const path = edgePath([{ arc: { c: [0, 0], r: 5, start: 0, end: 1e12, ccw: true } }, { line: [[5, 0], [5, 0]] }]);
    const t0 = Date.now();
    const { parts } = parseDXF(dxf(hatch([path]) + lwpolyline(square(50, 0, 10))), 'huge-angle.dxf');
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(parts).toHaveLength(1);
  });

  it('leaves out a fill inside a drawn part instead of cutting it out as a hole', () => {
    const { parts, warnings } = parseDXF(dxf(lwpolyline(square(0, 0, 50)) + hatch([polylinePath(square(10, 10, 10))])), 'label-zone.dxf');
    expect(parts).toHaveLength(1);
    expect(parts[0].holes).toBeUndefined();
    expect(warnings.some((w) => w.startsWith('Left out 1 HATCH fill that overlaps or surrounds a drawn outline or another fill'))).toBe(true);
  });

  it('leaves out a fill across a drawn outline', () => {
    const { parts, warnings } = parseDXF(dxf(lwpolyline(square(0, 0, 20)) + hatch([polylinePath(square(10, 10, 20))])), 'across.dxf');
    expect(parts).toHaveLength(1);
    expect(parts[0].bbox).toMatchObject({ width: 20, height: 20 });
    expect(warnings.some((w) => w.startsWith('Left out 1 HATCH fill'))).toBe(true);
  });

  it('keeps a drawn chamfered plate as it is under a square fill, not as a hole in the fill', () => {
    const chamfered: Pt[] = [[2.5, 0], [1000, 0], [1000, 1000], [0, 1000], [0, 2.5]];
    const { parts, warnings } = parseDXF(dxf(lwpolyline(chamfered) + hatch([polylinePath(square(0, 0, 1000))])), 'chamfer.dxf');
    expect(parts).toHaveLength(1);
    expect(parts[0].holes).toBeUndefined();
    expect(area(parts[0].outline)).toBeCloseTo(1000 * 1000 - (2.5 * 2.5) / 2, 3);
    expect(warnings.some((w) => w.startsWith('Left out 1 HATCH fill'))).toBe(true);
  });

  it('leaves out a fill round a drawn outline, which could be a background round the parts', () => {
    const { parts, warnings } = parseDXF(dxf(hatch([polylinePath(square(0, 0, 30))]) + lwpolyline(square(10, 10, 10))), 'background.dxf');
    expect(parts).toHaveLength(1);
    expect(parts[0].bbox).toMatchObject({ width: 10, height: 10 });
    expect(parts[0].holes).toBeUndefined();
    expect(fillWarning(warnings)).toEqual([]);
    expect(warnings.some((w) => w.startsWith('Left out 1 HATCH fill'))).toBe(true);
  });

  it('leaves out a fill inside another hatch\'s fill, and keeps the plate whole', () => {
    const { parts, warnings } = parseDXF(dxf(hatch([polylinePath(square(0, 0, 50))]) + hatch([polylinePath(square(10, 10, 10))], { layer: 'ZONE' })), 'zone-in-plate.dxf');
    expect(parts).toHaveLength(1);
    expect(parts[0].bbox).toMatchObject({ width: 50, height: 50 });
    expect(parts[0].holes).toBeUndefined();
    expect(warnings.some((w) => w.startsWith('Left out 1 HATCH fill'))).toBe(true);
  });

  it('leaves out a fill crossing a drawn outline as a plus sign, with no corner inside it', () => {
    const bar: Pt[] = [[-10, -2], [10, -2], [10, 2], [-10, 2]];
    const upright = lwpolyline([[-2, -10], [2, -10], [2, 10], [-2, 10]]);
    const { parts, warnings } = parseDXF(dxf(upright + hatch([polylinePath(bar)])), 'plus.dxf');
    expect(parts).toHaveLength(1);
    expect(warnings.some((w) => w.startsWith('Left out 1 HATCH fill'))).toBe(true);
  });

  it('reads a fill that shares an edge with a drawn part, and two fills that share one', () => {
    const fills = hatch([polylinePath(square(10, 0, 10))]) + hatch([polylinePath(square(20, 0, 10))], { layer: 'FILL2' });
    const { parts, warnings } = parseDXF(dxf(lwpolyline(square(0, 0, 10)) + fills), 'side-by-side.dxf');
    expect(parts).toHaveLength(3);
    expect(warnings.some((w) => w.startsWith('Left out'))).toBe(false);
  });

  it('leaves out a fill inside another hatch\'s island: a part nested in a hole drawn only as fills is refused, not guessed at', () => {
    const plate = hatch([polylinePath(square(0, 0, 30), 2 | 1), polylinePath(square(10, 10, 10), 2 | 16)]);
    const { parts, warnings } = parseDXF(dxf(plate + hatch([polylinePath(square(12, 12, 4))], { layer: 'INNER' })), 'part-in-hole.dxf');
    expect(parts).toHaveLength(1);
    expect(parts[0].holes).toHaveLength(1);
    expect(warnings.some((w) => w.startsWith('Left out 1 HATCH fill'))).toBe(true);
  });

  it('adds nothing for a fill of the sheet rectangle in a re-imported export', () => {
    const sheet = pair(0, 'LWPOLYLINE') + pair(8, 'RTK_SHEET_BOUNDARY') + pair(90, 4) + pair(70, 1) + square(0, 0, 100).map(([x, y]) => pair(10, x) + pair(20, y)).join('');
    const { parts } = parseDXF(dxf(sheet + hatch([polylinePath(square(0, 0, 100))]) + lwpolyline(square(10, 10, 10))), 'sheet-fill.dxf');
    expect(parts).toHaveLength(1);
    expect(parts[0].bbox).toMatchObject({ width: 10, height: 10 });
  });

  it('checks thousands of small fills in good time', () => {
    let fills = '';
    for (let i = 0; i < 5000; i++) fills += hatch([polylinePath(square((i % 100) * 3, Math.floor(i / 100) * 3, 2))]);
    const t0 = Date.now();
    const { parts } = parseDXF(dxf(fills), 'many-fills.dxf');
    expect(parts).toHaveLength(5000);
    expect(Date.now() - t0).toBeLessThan(20_000);
  });

  it('adds nothing for a fill whose outline is drawn on a layer left out of the parts', () => {
    const title = pair(0, 'LWPOLYLINE') + pair(8, 'TITLE') + pair(90, 4) + pair(70, 1) + square(0, 0, 10).map(([x, y]) => pair(10, x) + pair(20, y)).join('');
    const { parts, warnings } = parseDXF(dxf(title + hatch([polylinePath(square(0, 0, 10))]) + lwpolyline(square(50, 0, 10))), 'title-fill.dxf');
    expect(parts).toHaveLength(1);
    expect(Math.min(...parts[0].outline.map((p) => p.x))).toBe(50);
    expect(warnings.filter((w) => w.includes('HATCH'))).toEqual([]);
  });

  it('reads a boundary path of a few hundred thousand points without overflowing', () => {
    const points: Pt[] = [];
    for (let i = 0; i < 200_000; i++) {
      const a = (i / 200_000) * 2 * Math.PI;
      points.push([100 * Math.cos(a), 100 * Math.sin(a)]);
    }
    const { parts } = parseDXF(dxf(hatch([polylinePath(points)])), 'dense.dxf');
    expect(parts).toHaveLength(1);
  });

  it('reads a clockwise ellipse edge from its mirrored angles', () => {
    // The top half of a 20 × 10 ellipse, traversed clockwise from (-10, 0) to (10, 0), closed by a line back.
    const path = edgePath([{ ellipse: { c: [0, 0], major: [10, 0], ratio: 0.5, start: 180, end: 360, ccw: false } }, { line: [[10, 0], [-10, 0]] }]);
    const { parts, warnings } = parseDXF(dxf(hatch([path])), 'half-ellipse.dxf');
    expect(warnings.some((w) => w.includes("couldn't be read"))).toBe(false);
    expect(parts).toHaveLength(1);
    expect(parts[0].bbox.height).toBeCloseTo(5, 3);
    expect(area(parts[0].outline)).toBeCloseTo((Math.PI * 10 * 5) / 2, 0);
  });

  it('refuses an ellipse edge with no minor axis', () => {
    const path = edgePath([{ ellipse: { c: [0, 0], major: [10, 0], ratio: 0, start: 0, end: 180, ccw: true } }, { line: [[-10, 0], [10, 0]] }]);
    const { parts, warnings } = parseDXF(dxf(hatch([path])), 'flat-ellipse.dxf');
    expect(parts).toHaveLength(0);
    expect(warnings).toContain("1 HATCH entity couldn't be read (malformed in the file) and was skipped.");
  });

  it('gives back the starts of the lines after a spline edge with fit data, which the dxf package loses', () => {
    const spline = { spline: { degree: 2, rational: false, knots: [0, 0, 0, 1, 1, 1], points: [[10, 0], [15, 5], [10, 10]] as Pt[], fit: [[10, 0], [10, 10]] as Pt[] } };
    const path = edgePath([{ line: [[0, 0], [10, 0]] }, spline, { line: [[10, 10], [0, 10]] }, { line: [[0, 10], [0, 0]] }]);
    const { parts, warnings } = parseDXF(dxf(hatch([path])), 'spline-fit-data.dxf');
    expect(warnings.some((w) => w.includes("couldn't be read"))).toBe(false);
    expect(parts).toHaveLength(1);
    expect(parts[0].bbox.height).toBeCloseTo(10, 6);
  });

  it("never reads a fill on this app's own export layers as the sheet or as an export", () => {
    const { parts, isReimportedNestSheet, reimportedSheetSize } = parseDXF(
      dxf(hatch([polylinePath(square(0, 0, 500))], { layer: 'RTK_SHEET_BOUNDARY' }) + hatch([polylinePath(square(600, 0, 10))], { layer: 'RTK_SOURCE_OUTER' }) + lwpolyline(square(0, 0, 10))),
      'reserved-layers.dxf',
    );
    expect(isReimportedNestSheet).toBe(false);
    expect(reimportedSheetSize).toBeUndefined();
    expect(parts.length).toBeGreaterThanOrEqual(1);
  });

  it('still reads the drawing when a hatch goes past the entity limit', () => {
    const edges: Edge[] = [];
    for (let i = 0; i < 200_000; i++) edges.push({ line: [[i, 0], [i + 1, 0]] });
    const { parts, warnings } = parseDXF(dxf(hatch([edgePath(edges)]) + lwpolyline(square(0, 50, 10))), 'many-edges-and-a-part.dxf');
    expect(parts).toHaveLength(1);
    expect(warnings.some((w) => w.startsWith('Stopped reading part-way'))).toBe(true);
  });

  it('stops reading a hatch of a few hundred thousand edges', () => {
    const edges: Edge[] = [];
    for (let i = 0; i < 200_000; i++) edges.push({ line: [[i, 0], [i + 1, 0]] });
    const t0 = Date.now();
    const { warnings } = parseDXF(dxf(hatch([edgePath(edges)])), 'many-edges.dxf');
    expect(Date.now() - t0).toBeLessThan(20_000);
    expect(warnings.some((w) => w.startsWith('Stopped reading part-way'))).toBe(true);
  });
});
