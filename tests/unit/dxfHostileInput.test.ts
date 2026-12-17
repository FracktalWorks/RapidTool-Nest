import { describe, expect, it } from 'vitest';
import { parseDXF } from '../../packages/nest-core/src/dxf/parser';

const pair = (code: number, value: string | number) => `${code}\n${value}\n`;
const circle = (x: number, y: number, r: number) => pair(0, 'CIRCLE') + pair(8, '0') + pair(10, x) + pair(20, y) + pair(30, 0) + pair(40, r);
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
